# dream-study: Dream, refreshed

One prompt, rendered side by side:

| Column | What it is | Real or simulated |
|---|---|---|
| Dream today | A screenshot from the Dream app for the same prompt | Real app, captured by hand (Dream has no public API) |
| Open model via Singular | A current open image model through Singular (`api.impossi.build/v1`) | Real API |
| Frontier model via Singular | A premium model through the same gateway and the same code | Real API |
| W.AI-style contributor node | My own machine pulling the job over an outbound connection, with a credits ledger | **Simulated.** Shows how a node network can work; it is not W.AI |

Every column shows the image, the model, wall-clock time and cost.

The real W.AI developer API (`api.w.ai/v1`) is supported by the same client but has no column: its calls cost W.AI points, a new key starts at 0, and there was no way to get points on 2026-12-04. `lanes.json` says how to add it back.

The node column is a small coordinator plus a Python worker:

- **No open ports at home.** A node joins with a token and long-polls for work, like a home contributor behind NAT.
- **Routing by capability.** A node declares the models it can run (and its chip and RAM); jobs only go to nodes that can serve them.
- **Leases.** A job leased to a node that goes quiet is put back in the queue for another node, so a dropped socket costs a retry, not a failed request.
- **Spot checks.** A share of jobs (`VERIFY_RATE`) is re-run on a second node with the same model, prompt, seed and steps. The two images are compared with a perceptual hash. A mismatch claws back the credits.
- **Credits ledger.** Credits scale with model, steps and image size. The page shows what they are worth as Singular spend (1 credit = $0.01, an illustrative rate), which is the compute-credit loop in miniature.

Known limits, on purpose: with two nodes a mismatch can't say which one cheated (a third node or a reputation history would); the same seed only reproduces closely on the same model build, so verification compares nodes of the same model; credits are an in-memory demo, not a token.

## Run it

Needs Node 20+ and Python 3.10+. No npm dependencies.

```bash
cp .env.example .env          # then put your keys in .env yourself
npm run models singular       # list Singular's image models, pick ids for lanes.json
npm start                     # http://127.0.0.1:8787
```

Start a contributor node (Apple silicon uses Metal through PyTorch; first run downloads the weights, about 7 GB for `sdxl-turbo`, 2.5 GB for `sd-turbo`):

```bash
python3 -m venv worker/.venv && source worker/.venv/bin/activate
pip install -r worker/requirements.txt
python worker/worker.py --model sdxl-turbo     # 16 GB RAM or more
python worker/worker.py --model sd-turbo       # 8 GB machines
```

Match the lane's model in `lanes.json` (`"node"` lane) to what the worker serves. To see spot checks, run a second worker on another machine pointed at the same coordinator (`--coordinator http://<host>:8787`, and set `HOST=0.0.0.0` behind a firewall or tunnel you trust).

### Can Singular take a photo in?

Every editing tool (brush and replace, background, erase, expand) needs an input image. Singular's API docs list only `/v1/images/generations`, so this checks the OpenAI-style edits route directly:

```bash
npm run probe-edits -- <edit model id> path/to/photo.png "Replace the background with a sunny beach"
```

It prints the HTTP status and, if the route works, saves the edited image under `out/`.

### Dream screenshots

Dream has no public API, so the first column is filled by hand for the preset prompts in `presets.json`. For each preset, run the prompt in the Dream app and save:

- `dream/<preset-id>.png` (the output, cropped to the image)
- `dream/<preset-id>.json`, for example `{"seconds": 14.2, "style": "Realistic", "capturedAt": "2026-12-05", "appVersion": "7.0.9", "note": "free tier"}`

### Share a static copy

```bash
npm run snapshot            # latest finished run per preset
npm run snapshot <runId>    # or pick runs
```

This writes `out/snapshot/` (HTML, images, no keys) that can be hosted anywhere.

## Tests

```bash
npm test
```

Covers the OpenAI-compatible client (base64 and URL responses, W.AI's 402 for missing points, a provider that never answers), the PNG perceptual hash, capability routing, lease expiry, spot checks catching a node that returns the wrong image, an end-to-end run with real worker processes using a stub image backend, and the edits probe.
