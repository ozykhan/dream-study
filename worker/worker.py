#!/usr/bin/env python3
"""W.AI-style contributor node.

Joins a coordinator with a token, then long-polls for jobs over an outbound
HTTPS/HTTP connection (no open ports, like a home contributor), runs them on
the local GPU, and posts the image back. Uses only the standard library for
networking; the diffusers backend needs torch + diffusers (see requirements.txt).

  python worker/worker.py --coordinator http://127.0.0.1:8787 --model sdxl-turbo
  python worker/worker.py --backend stub --model sdxl-turbo   # no GPU, for tests
"""
import argparse
import base64
import hashlib
import io
import json
import os
import platform
import signal
import struct
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zlib

HF_MODELS = {
    "sdxl-turbo": ("stabilityai/sdxl-turbo", "sdxl"),
    "sd-turbo": ("stabilityai/sd-turbo", "sd"),
    "sd15": ("stable-diffusion-v1-5/stable-diffusion-v1-5", "sd"),
}


# ---------------------------------------------------------------- machine info
def machine_info():
    chip, ram_gb = platform.processor() or platform.machine(), None
    try:
        if sys.platform == "darwin":
            chip = subprocess.run(["sysctl", "-n", "machdep.cpu.brand_string"], capture_output=True, text=True).stdout.strip() or chip
            ram_gb = round(int(subprocess.run(["sysctl", "-n", "hw.memsize"], capture_output=True, text=True).stdout.strip()) / 2**30)
        elif sys.platform.startswith("linux"):
            with open("/proc/meminfo") as f:
                ram_gb = round(int(f.readline().split()[1]) / 2**20)
            with open("/proc/cpuinfo") as f:
                for line in f:
                    if line.startswith("model name"):
                        chip = line.split(":", 1)[1].strip()
                        break
    except Exception:
        pass
    return chip, ram_gb


# ---------------------------------------------------------------- backends
def _png(width, height, rows):
    def chunk(tag, data):
        return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)
    raw = b"".join(b"\x00" + bytes(r) for r in rows)
    return b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)) + chunk(b"IDAT", zlib.compress(raw, 6)) + chunk(b"IEND", b"")


class StubBackend:
    """Deterministic placeholder image from (prompt, seed). For tests and dry runs."""
    device = "cpu-stub"

    def __init__(self, model, corrupt=False):
        self.model, self.corrupt = model, corrupt

    def generate(self, prompt, seed, steps, width, height):
        h = hashlib.sha256(f"{prompt}|{seed}|{self.model}".encode()).digest()
        if self.corrupt:  # a dishonest node returns something else
            h = hashlib.sha256(h + b"cheat").digest()
        w, ht = min(width, 256), min(height, 256)
        rows = []
        for y in range(ht):
            row = []
            for x in range(w):
                cell = h[((x * 4 // w) + (y * 4 // ht) * 4) % 32]
                row += [(cell + x) % 256, (cell * 3 + y) % 256, (cell * 7 + x + y) % 256]
            rows.append(row)
        time.sleep(0.05)
        return _png(w, ht, rows)


class DiffusersBackend:
    def __init__(self, model):
        import torch
        from diffusers import AutoPipelineForText2Image

        if model not in HF_MODELS:
            raise SystemExit(f"unknown model {model}; choose from {', '.join(HF_MODELS)}")
        repo, self.family = HF_MODELS[model]
        if torch.backends.mps.is_available():
            self.device, dtype = "mps", torch.float16
        elif torch.cuda.is_available():
            self.device, dtype = "cuda", torch.float16
        else:
            self.device, dtype = "cpu", torch.float32
        kwargs = {"torch_dtype": dtype}
        if dtype == torch.float16 and model in ("sdxl-turbo", "sd-turbo"):
            kwargs["variant"] = "fp16"
        print(f"loading {repo} on {self.device} (first run downloads the weights)...", flush=True)
        self.pipe = AutoPipelineForText2Image.from_pretrained(repo, **kwargs).to(self.device)
        self.pipe.set_progress_bar_config(disable=True)
        self.torch, self.model = torch, model
        self.generate("warm up", 0, 1, 512, 512)
        print("model ready", flush=True)

    def generate(self, prompt, seed, steps, width, height):
        gen = self.torch.Generator(device="cpu").manual_seed(int(seed))
        turbo = self.model.endswith("turbo")
        img = self.pipe(
            prompt=prompt,
            num_inference_steps=max(1, int(steps)),
            guidance_scale=0.0 if turbo else 7.5,
            width=width,
            height=height,
            generator=gen,
        ).images[0]
        buf = io.BytesIO()
        img.save(buf, format="PNG")
        return buf.getvalue()


# ---------------------------------------------------------------- coordinator client
class Coordinator:
    def __init__(self, base):
        self.base = base.rstrip("/")

    def call(self, method, path, token, body=None, timeout=60):
        data = json.dumps(body).encode() if body is not None else None
        req = urllib.request.Request(self.base + path, data=data, method=method)
        req.add_header("authorization", f"Bearer {token}")
        if data is not None:
            req.add_header("content-type", "application/json")
        with urllib.request.urlopen(req, timeout=timeout) as res:
            raw = res.read()
            return res.status, (json.loads(raw) if raw else None)


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--coordinator", default=os.environ.get("COORDINATOR_URL", "http://127.0.0.1:8787"))
    ap.add_argument("--join-token", default=os.environ.get("NODE_JOIN_TOKEN", ""))
    ap.add_argument("--name", default=os.environ.get("NODE_NAME", platform.node().split(".")[0] or "node"))
    ap.add_argument("--model", default="sdxl-turbo", help=f"one of {', '.join(HF_MODELS)}")
    ap.add_argument("--backend", choices=["diffusers", "stub"], default="diffusers")
    ap.add_argument("--corrupt", action="store_true", help="stub only: return wrong images, to show verification catching it")
    ap.add_argument("--max-jobs", type=int, default=0, help="exit after N jobs (0 = run forever)")
    args = ap.parse_args()

    if not args.join_token:
        sys.exit("set NODE_JOIN_TOKEN (same value as the coordinator's .env) or pass --join-token")

    backend = StubBackend(args.model, args.corrupt) if args.backend == "stub" else DiffusersBackend(args.model)
    chip, ram_gb = machine_info()
    coord = Coordinator(args.coordinator)
    stop = {"now": False}
    signal.signal(signal.SIGINT, lambda *_: stop.update(now=True))
    signal.signal(signal.SIGTERM, lambda *_: stop.update(now=True))

    node_id = token = None
    done, backoff = 0, 1
    while not stop["now"]:
        try:
            if not node_id:
                _, reg = coord.call("POST", "/api/nodes/register", args.join_token, {
                    "name": args.name, "chip": chip, "ramGb": ram_gb, "models": [args.model],
                    "backend": args.backend, "device": backend.device,
                })
                node_id, token = reg["nodeId"], reg["token"]
                print(f"joined {args.coordinator} as {args.name} ({chip}, {ram_gb} GB, {backend.device}), serving {args.model}", flush=True)
            status, job = coord.call("GET", f"/api/nodes/{node_id}/next?wait=25", token, timeout=40)
            backoff = 1
            if status == 204 or not job:
                continue
            w, h = (int(v) for v in job["size"].split("x"))
            print(f"job {job['id'][:8]} [{job['kind']}] {job['model']} {job['steps']} steps {w}x{h}: {job['prompt'][:60]}", flush=True)
            t0 = time.time()
            try:
                png = backend.generate(job["prompt"], job["seed"], job["steps"], w, h)
            except Exception as e:  # report and keep serving
                coord.call("POST", f"/api/jobs/{job['id']}/fail", token, {"nodeId": node_id, "error": str(e)[:300]})
                print(f"  failed: {e}", flush=True)
                continue
            ms = int((time.time() - t0) * 1000)
            _, res = coord.call("POST", f"/api/jobs/{job['id']}/result", token, {
                "nodeId": node_id, "pngB64": base64.b64encode(png).decode(), "ms": ms, "device": backend.device,
            })
            done += 1
            print(f"  done in {ms} ms, +{res.get('credits')} credits", flush=True)
            if args.max_jobs and done >= args.max_jobs:
                break
        except urllib.error.HTTPError as e:
            if e.code == 401 and not node_id:
                sys.exit("coordinator refused the join token; check NODE_JOIN_TOKEN")
            if e.code == 401:  # coordinator restarted or token rotated: join again
                print("coordinator forgot this node, re-joining", flush=True)
                node_id = token = None
            else:
                print(f"coordinator error {e.code}: {e.read()[:200]!r}", flush=True)
            time.sleep(backoff)
            backoff = min(backoff * 2, 30)
        except (urllib.error.URLError, TimeoutError, ConnectionError) as e:
            print(f"cannot reach coordinator ({e}); retrying in {backoff}s", flush=True)
            time.sleep(backoff)
            backoff = min(backoff * 2, 30)


if __name__ == "__main__":
    main()
