// A stand-in for the mesh's coordinator (github.com/ozykhan/impossible-mesh), answering the client
// API Darkroom uses: POST /jobs, GET /jobs/:id, GET /jobs/:id/image and POST /jobs/:id/cancel, with
// the image task asked for in impossible-mesh#4. Two machines sign results with real Ed25519 keys,
// the way the mesh's workers do. Tests move jobs along by hand (lease, requeue, complete, fail);
// with `auto` set, a job leases and finishes on its own after a while, for clicking through.

import { generateKeyPairSync, randomUUID, sign, type KeyObject } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { hashOutput, resultMessage, sha256Hex } from '../../src/receipt';
import { mockImage } from './mock-image';

export const TEST_MESH_KEY = 'im_test-mesh-key';

type Node = { id: string; key: KeyObject };

function makeNode(): Node {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  return { id: publicKey.export({ format: 'jwk' }).x!, key: privateKey };
}

type Job = {
  id: string;
  input: Record<string, unknown>;
  status: 'queued' | 'leased' | 'done' | 'failed';
  attempts: number;
  createdAt: number;
  leasedBy: string | null;
  leasedAt: string | null;
  output: unknown;
  receipt: { nodeId: string; outputHash: string; signature: string; startedAt: string; completedAt: string } | null;
  error: { code: string; message: string } | null;
  image: Buffer | null;
};

export type CompleteOpts = {
  /** Which machine signs it: the usual one, or a second one (not on a trusted list). */
  node?: 'main' | 'other';
  /** Sign one output and send another. */
  tamper?: boolean;
  /** Serve bytes that don't match the signed hash. */
  wrongImage?: boolean;
};

export type MockMesh = {
  url: string;
  /** The machine that takes jobs by default, and a second one. */
  nodes: { main: string; other: string };
  jobs: Map<string, Job>;
  /** Every job input submitted, in order. */
  submits: Array<Record<string, unknown>>;
  /** Job ids that were cancelled. */
  cancels: string[];
  /** Answer every call with a 503 while set. */
  down: boolean;
  /** Fields the coordinator leaves out, as the mesh did before impossible-mesh#4. */
  plain: boolean;
  lease(jobId: string, node?: 'main' | 'other'): void;
  /** The lease ran out: back in the queue. */
  requeue(jobId: string): void;
  complete(jobId: string, opts?: CompleteOpts): Promise<void>;
  fail(jobId: string, error?: { code: string; message: string } | null): void;
  /** The job a test is working with: the last one submitted. */
  last(): Job;
  close(): Promise<void>;
};

export async function startMockMesh(opts: { auto?: { leaseAfterMs: number; doneAfterMs: number } } = {}): Promise<MockMesh> {
  const nodes = { main: makeNode(), other: makeNode() };
  const jobs = new Map<string, Job>();
  const submits: Array<Record<string, unknown>> = [];
  const cancels: string[] = [];

  const view = (j: Job) => ({
    id: j.id,
    status: j.status,
    input: j.input,
    attempts: j.attempts,
    createdAt: new Date(j.createdAt).toISOString(),
    output: j.status === 'done' ? j.output : null,
    receipt: j.status === 'done' ? j.receipt : null,
    ...(mock.plain
      ? {}
      : {
          error: j.error,
          leasedBy: j.status === 'leased' ? j.leasedBy : null,
          queuePosition: j.status === 'queued' ? [...jobs.values()].filter((o) => o.status === 'queued' && o.createdAt < j.createdAt).length : null,
        }),
  });

  const complete = async (jobId: string, o: CompleteOpts = {}) => {
    const j = jobs.get(jobId)!;
    const node = nodes[o.node ?? 'main'];
    let output: Record<string, unknown>;
    if (j.input.task === 'echo') {
      output = { task: 'echo', text: String(j.input.text ?? '') };
    } else {
      const width = Number(j.input.width ?? 1024);
      const height = Number(j.input.height ?? 1024);
      const bytes = await mockImage(width, height, 'jpeg', String(j.input.prompt ?? ''));
      j.image = o.wrongImage ? await mockImage(width, height, 'jpeg', 'something else') : bytes;
      output = {
        task: 'image',
        image: { sha256: sha256Hex(bytes), mime: 'image/jpeg', width, height, bytes: bytes.length },
        model: String(j.input.model ?? 'mock-klein'),
        seed: 1234,
        steps: 4,
        ms: 18_000,
      };
    }
    const outputHash = hashOutput(output);
    const signature = sign(null, resultMessage(j.id, outputHash), node.key).toString('base64url');
    j.status = 'done';
    j.leasedBy = node.id;
    j.output = o.tamper ? { ...output, seed: 9999 } : output;
    j.receipt = { nodeId: node.id, outputHash, signature, startedAt: j.leasedAt ?? new Date().toISOString(), completedAt: new Date().toISOString() };
  };

  const lease = (jobId: string, node: 'main' | 'other' = 'main') => {
    const j = jobs.get(jobId)!;
    j.status = 'leased';
    j.attempts += 1;
    j.leasedBy = nodes[node].id;
    j.leasedAt = new Date().toISOString();
  };

  /** With `auto`: moves a job along by its age, as a GET reads it. */
  const advance = async (j: Job) => {
    if (!opts.auto || j.status === 'done' || j.status === 'failed') return;
    const age = Date.now() - j.createdAt;
    if (j.status === 'queued' && age >= opts.auto.leaseAfterMs) lease(j.id);
    if (j.status === 'leased' && age >= opts.auto.doneAfterMs) await complete(j.id);
  };

  const send = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer(async (req, res) => {
    if (mock.down) return send(res, 503, { error: 'down' });
    if (req.headers.authorization !== `Bearer ${TEST_MESH_KEY}`) return send(res, 401, { _tag: 'Unauthorized', message: 'Missing or unknown API key' });
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const url = new URL(req.url ?? '/', 'http://mesh');
    const parts = url.pathname.split('/').filter(Boolean);

    if (req.method === 'POST' && url.pathname === '/jobs') {
      const input = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>;
      if (input.task !== 'image' && input.task !== 'echo') return send(res, 400, { _tag: 'BadRequest', message: 'unknown task' });
      submits.push(input);
      const j: Job = { id: randomUUID(), input, status: 'queued', attempts: 0, createdAt: Date.now(), leasedBy: null, leasedAt: null, output: null, receipt: null, error: null, image: null };
      jobs.set(j.id, j);
      return send(res, 200, view(j));
    }
    const j = parts[0] === 'jobs' && parts[1] ? jobs.get(parts[1]) : undefined;
    if (!j) return send(res, 404, { _tag: 'JobNotFound', id: parts[1] ?? '' });
    if (req.method === 'GET' && parts.length === 2) {
      await advance(j);
      return send(res, 200, view(j));
    }
    if (req.method === 'GET' && parts[2] === 'image') {
      if (j.status !== 'done' || !j.image) return send(res, 404, { _tag: 'NotFound' });
      res.writeHead(200, { 'content-type': 'image/jpeg' });
      return res.end(j.image);
    }
    if (req.method === 'POST' && parts[2] === 'cancel') {
      cancels.push(j.id);
      if (j.status === 'queued' || j.status === 'leased') {
        j.status = 'failed';
        j.error = { code: 'cancelled', message: 'Cancelled' };
      }
      return send(res, 200, view(j));
    }
    return send(res, 404, { _tag: 'NotFound' });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;

  const mock: MockMesh = {
    url: `http://127.0.0.1:${port}`,
    nodes: { main: nodes.main.id, other: nodes.other.id },
    jobs,
    submits,
    cancels,
    down: false,
    plain: false,
    lease,
    requeue(jobId) {
      const j = jobs.get(jobId)!;
      j.status = 'queued';
      j.leasedBy = null;
    },
    complete,
    fail(jobId, error = null) {
      const j = jobs.get(jobId)!;
      j.status = 'failed';
      j.error = error;
    },
    last() {
      return [...jobs.values()].at(-1)!;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
  return mock;
}
