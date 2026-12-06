// A stand-in for the mesh's coordinator (github.com/ozykhan/impossible-mesh), answering the client
// API Darkroom uses: POST /jobs, GET /jobs/:id, GET /jobs/:id/image and POST /jobs/:id/cancel, with
// the image task asked for in impossible-mesh#4. Like the real one, POST /jobs takes
// `{ input, clientRef?, nodes?, expiresInSeconds? }` and refuses a bare input, a repeated clientRef
// returns the first job, and the image is a redirect to a link on another host (the mesh's bucket),
// which refuses a request that still carries the key. Two machines sign results with real Ed25519
// keys, the way the mesh's workers do. Tests move jobs along by hand (lease, requeue, complete,
// fail); with `auto` set, a job leases and finishes on its own after a while, for clicking through.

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

/** What a client sent to POST /jobs, beside the task. */
export type SubmitRequest = {
  input: Record<string, unknown>;
  clientRef?: string;
  nodes?: string[];
  expiresInSeconds?: number;
};

type Job = {
  id: string;
  input: Record<string, unknown>;
  clientRef: string | null;
  nodes: string[] | null;
  expiresInSeconds: number | null;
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
  /** Every POST /jobs body, in order. */
  requests: SubmitRequest[];
  /** Job ids that were cancelled. */
  cancels: string[];
  /** Answer every call with a 503 while set. */
  down: boolean;
  /** Fields the coordinator leaves out, as the mesh did before impossible-mesh#4. */
  plain: boolean;
  /** Serve images straight from GET /jobs/:id/image, as a mesh without a bucket does, instead of redirecting. */
  direct: boolean;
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
  const requests: SubmitRequest[] = [];
  const cancels: string[] = [];

  const view = (j: Job) => ({
    id: j.id,
    status: j.status,
    input: j.input,
    attempts: j.attempts,
    createdAt: new Date(j.createdAt).toISOString(),
    clientRef: j.clientRef,
    nodes: j.nodes,
    price: 50,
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
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as SubmitRequest;
      const input = body.input;
      // The real coordinator decodes the body against its schema, so a bare input is a 400.
      if (typeof input !== 'object' || input === null) return send(res, 400, { _tag: 'HttpApiDecodeError', message: 'Missing key at ["input"]' });
      if (input.task !== 'image' && input.task !== 'echo') return send(res, 400, { _tag: 'HttpApiDecodeError', message: 'unknown task' });
      if (body.expiresInSeconds !== undefined && !(Number.isInteger(body.expiresInSeconds) && body.expiresInSeconds >= 1 && body.expiresInSeconds <= 86_400)) {
        return send(res, 400, { _tag: 'HttpApiDecodeError', message: 'expiresInSeconds must be a whole number of seconds up to a day' });
      }
      if (body.nodes !== undefined && (!Array.isArray(body.nodes) || body.nodes.length === 0)) return send(res, 400, { _tag: 'HttpApiDecodeError', message: 'nodes must list at least one node' });
      requests.push(body);
      const again = body.clientRef ? [...jobs.values()].find((o) => o.clientRef === body.clientRef) : undefined;
      if (again) return send(res, 200, view(again));
      submits.push(input);
      const j: Job = {
        id: randomUUID(),
        input,
        clientRef: body.clientRef ?? null,
        nodes: body.nodes ?? null,
        expiresInSeconds: body.expiresInSeconds ?? null,
        status: 'queued',
        attempts: 0,
        createdAt: Date.now(),
        leasedBy: null,
        leasedAt: null,
        output: null,
        receipt: null,
        error: null,
        image: null,
      };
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
      if (j.status !== 'done' || !j.image) return send(res, 404, { _tag: 'ImageNotFound', id: j.id, message: `The job is ${j.status}, so it has no image yet` });
      if (mock.direct) {
        res.writeHead(200, { 'content-type': 'image/jpeg' });
        return res.end(j.image);
      }
      res.writeHead(302, { location: `${bucketUrl}/images/${j.id}?signature=mock`, 'cache-control': 'private, no-store' });
      return res.end();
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
  // The bucket: another host, reached through a signed link. Like S3, it refuses a request that
  // also carries an Authorization header.
  const bucket = http.createServer((req, res) => {
    if (req.headers.authorization) return send(res, 400, { error: 'Only one auth mechanism allowed' });
    const id = new URL(req.url ?? '/', 'http://bucket').pathname.split('/').at(-1) ?? '';
    const image = jobs.get(id)?.image;
    if (!image) return send(res, 404, { error: 'NoSuchKey' });
    res.writeHead(200, { 'content-type': 'image/jpeg' });
    res.end(image);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  await new Promise<void>((resolve) => bucket.listen(0, '127.0.0.1', resolve));
  // Another port is another origin, so fetch drops the key on the way, as it does to the real bucket.
  const bucketUrl = `http://127.0.0.1:${(bucket.address() as AddressInfo).port}`;

  const mock: MockMesh = {
    url: `http://127.0.0.1:${port}`,
    nodes: { main: nodes.main.id, other: nodes.other.id },
    jobs,
    submits,
    requests,
    cancels,
    down: false,
    plain: false,
    direct: false,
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
    close: async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await new Promise<void>((resolve) => bucket.close(() => resolve()));
    },
  };
  return mock;
}
