// Client for the mesh's coordinator (github.com/ozykhan/impossible-mesh), which runs Darkroom's
// images on ordinary computers. A job is submitted with POST /jobs, waits in the mesh's queue until
// a machine leases it, and is read back with GET /jobs/:id; the image itself comes from
// GET /jobs/:id/image, which answers with the bytes or redirects to a short-lived link into the
// mesh's bucket (fetch drops the key on that hop, since it goes to another host). All calls carry
// the app's API key (MESH_API_KEY), which opens Darkroom's client account on the mesh. The mesh
// never calls back: Darkroom polls (darkroom.ts), so a restart on either side loses nothing.
// Fields an older mesh didn't send (who holds the lease, queue position, why it failed) are optional.

import { Context, Duration, Effect, Layer, Schema } from 'effect';
import { FetchHttpClient, HttpClient, HttpClientRequest } from 'effect/http';
import { AppConfig } from './config';
import { MeshError, type MeshErrorCode } from './errors';

const NullOrOptional = <S extends Schema.Top>(schema: S) => Schema.optional(Schema.NullOr(schema));

export const MeshReceipt = Schema.Struct({
  nodeId: Schema.String,
  outputHash: Schema.String,
  signature: Schema.String,
  startedAt: Schema.String,
  completedAt: Schema.String,
});

/** A job as the coordinator answers it. */
export const MeshJob = Schema.Struct({
  id: Schema.String,
  status: Schema.Literals(['queued', 'leased', 'done', 'failed']),
  attempts: Schema.Number,
  output: Schema.optional(Schema.Unknown),
  receipt: NullOrOptional(MeshReceipt),
  /** Why it failed (asked for in impossible-mesh#4). */
  error: NullOrOptional(Schema.Struct({ code: Schema.String, message: Schema.String })),
  /** The machine holding the lease now (asked for in impossible-mesh#4). */
  leasedBy: NullOrOptional(Schema.String),
  /** Jobs ahead of it while queued (asked for in impossible-mesh#4). */
  queuePosition: NullOrOptional(Schema.Number),
});
export type MeshJob = typeof MeshJob.Type;

/** An image job's output. The bytes come separately; the signed output carries their hash. */
export const MeshImageOutput = Schema.Struct({
  task: Schema.Literal('image'),
  image: Schema.Struct({ sha256: Schema.String, mime: Schema.String, width: Schema.Number, height: Schema.Number }),
  model: Schema.optional(Schema.String),
  seed: Schema.optional(Schema.Number),
  steps: Schema.optional(Schema.Number),
  ms: Schema.optional(Schema.Number),
});
export type MeshImageOutput = typeof MeshImageOutput.Type;

export const MeshEchoOutput = Schema.Struct({ task: Schema.Literal('echo'), text: Schema.String });

/** How the mesh should handle a job, beside the task itself (POST /jobs). */
export type SubmitOptions = {
  /** Darkroom's own id for the job. Submitting again with it returns the first job and charges nothing. */
  clientRef?: string;
  /** Only these machines may take the job, so the prompt never reaches one Darkroom doesn't trust. */
  nodes?: readonly string[];
  /** A job no machine has taken by then fails as `expired` at the mesh and is refunded. */
  expiresInSeconds?: number;
};

/** The body of POST /jobs: the task, and how to handle it. */
export function submitBody(input: Record<string, unknown>, options: SubmitOptions = {}): Record<string, unknown> {
  return {
    input,
    ...(options.clientRef ? { clientRef: options.clientRef } : {}),
    ...(options.nodes && options.nodes.length > 0 ? { nodes: [...options.nodes] } : {}),
    ...(options.expiresInSeconds !== undefined && Number.isFinite(options.expiresInSeconds) ? { expiresInSeconds: Math.max(1, Math.min(86_400, Math.ceil(options.expiresInSeconds))) } : {}),
  };
}

export const meshError = (code: MeshErrorCode, status = 0, detail = '') => new MeshError({ code, status, detail: detail.slice(0, 400) });

/** Maps a coordinator answer that isn't 2xx to an error code. */
export function classifyMesh(status: number): MeshErrorCode {
  if (status === 401 || status === 403) return 'auth';
  if (status === 402) return 'credits';
  if (status === 404 || status === 405) return 'not_found';
  if (status === 400 || status === 422) return 'bad_request';
  return 'upstream';
}

const decodeJob = Schema.decodeUnknownEffect(MeshJob);

export class Mesh extends Context.Service<
  Mesh,
  {
    /** Queues one job. */
    submit(input: Record<string, unknown>, options?: SubmitOptions): Effect.Effect<MeshJob, MeshError>;
    /** Reads a job back. */
    get(jobId: string): Effect.Effect<MeshJob, MeshError>;
    /** A finished image job's bytes. */
    image(jobId: string): Effect.Effect<Buffer, MeshError>;
    /** Asks the mesh to drop a job. A mesh without cancel answers not_found. */
    cancel(jobId: string): Effect.Effect<void, MeshError>;
  }
>()('dream-study/Mesh') {
  static readonly layer = Layer.effect(
    Mesh,
    Effect.gen(function* () {
      const client = yield* HttpClient.HttpClient;

      /** One call to the coordinator with the app's key, answering the body as text or bytes. */
      const call = <A>(build: (base: string) => HttpClientRequest.HttpClientRequest, read: 'text' | 'bytes', timeout: Duration.Input) =>
        Effect.gen(function* () {
          const { meshUrl, meshApiKey } = yield* AppConfig.pipe(Effect.orDie);
          if (!meshUrl || !meshApiKey) return yield* meshError('no_key');
          const request = build(meshUrl).pipe(HttpClientRequest.setHeader('authorization', `Bearer ${meshApiKey}`));
          const res = yield* client.execute(request).pipe(
            Effect.timeout(timeout),
            Effect.catchTags({
              TimeoutError: (err) => Effect.fail(meshError('timeout', 0, err.message)),
              HttpClientError: (err) => Effect.fail(meshError('network', 0, err.message)),
            }),
          );
          if (res.status < 200 || res.status >= 300) {
            const text = yield* res.text.pipe(Effect.orElseSucceed(() => ''));
            return yield* meshError(classifyMesh(res.status), res.status, text);
          }
          const body =
            read === 'text'
              ? yield* res.text.pipe(Effect.mapError((err) => meshError('network', res.status, err.message)))
              : Buffer.from(yield* res.arrayBuffer.pipe(Effect.mapError((err) => meshError('network', res.status, err.message))));
          return body as A;
        });

      const job = (text: string, status: number) =>
        Effect.try({ try: () => JSON.parse(text) as unknown, catch: () => meshError('bad_response', status, text) }).pipe(
          Effect.flatMap((json) => decodeJob(json).pipe(Effect.mapError((err) => meshError('bad_response', status, `${err.message}: ${text}`)))),
        );

      const submit = Effect.fn('Mesh.submit')(function* (input: Record<string, unknown>, options: SubmitOptions = {}) {
        const body = submitBody(input, options);
        const text = yield* call<string>((base) => HttpClientRequest.post(`${base}/jobs`).pipe(HttpClientRequest.bodyJsonUnsafe(body)), 'text', '30 seconds');
        return yield* job(text, 200);
      });

      const get = Effect.fn('Mesh.get')(function* (jobId: string) {
        const text = yield* call<string>((base) => HttpClientRequest.get(`${base}/jobs/${encodeURIComponent(jobId)}`), 'text', '20 seconds');
        return yield* job(text, 200);
      });

      const image = Effect.fn('Mesh.image')(function* (jobId: string) {
        return yield* call<Buffer>((base) => HttpClientRequest.get(`${base}/jobs/${encodeURIComponent(jobId)}/image`), 'bytes', '60 seconds');
      });

      const cancel = Effect.fn('Mesh.cancel')(function* (jobId: string) {
        yield* call<string>((base) => HttpClientRequest.post(`${base}/jobs/${encodeURIComponent(jobId)}/cancel`), 'text', '15 seconds');
      });

      return Mesh.of({ submit, get, image, cancel });
    }),
  ).pipe(Layer.provide(FetchHttpClient.layer));
}
