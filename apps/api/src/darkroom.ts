// Darkroom: slow images made on the mesh (mesh.ts), a network of ordinary computers. An image is a
// creation of kind `darkroom` whose mesh job id is kept in its meta, so nothing lives only in memory:
//   1. POST /api/darkroom checks the limits and saves the creation (`routing`).
//   2. A job in Jobs runs the safety check, submits to the mesh and saves the job id (`running`).
//   3. One loop on the server (`darkroomLoop`, started in server.ts) polls every running job, slower
//      after the first minute, and finishes it when the mesh is done: it checks the machine's signed
//      receipt, fetches the image, checks its hash and saves it (`done`).
// A redeploy stops the loop, and the next server picks every running job up from the database. A
// job still waiting at the deadline (MESH_TIMEOUT_MS) is cancelled at the mesh and marked failed.
// The mesh costs no money, so instead of spend caps there are limits: one image per visitor at a
// time, a few per hour, and a few across the app (DARKROOM_*). Only the safety check spends (Singular).

import { randomUUID } from 'node:crypto';
import { and, asc, desc, eq, gte, inArray, or, sql } from 'drizzle-orm';
import { Cause, Effect, Schema } from 'effect';
import sharp from 'sharp';
import { aspectRatio, isAspect, planSize, type AspectId } from '@dream-study/contract/aspect';
import { DARKROOM_SIZES } from '@dream-study/contract/darkroom';
import { checkPrompt, ROUTE_ESTIMATE_USD, type Who } from './actions';
import { checkSpend } from './budget';
import { AppConfig } from './config';
import { query } from './db';
import { creations, type Creation, type MeshMeta } from './db/schema';
import { type MeshError, refuse } from './errors';
import { prepareImage, saveImage, withSharp } from './images';
import { Jobs } from './jobs';
import { Mesh, MeshImageOutput, type MeshJob, type SubmitOptions } from './mesh';
import { checkReceipt, sha256Hex } from './receipt';
import { pendingCheck, reviewCreation } from './review';
import { routePrompt } from './router';
import { blockedMessage } from './safety';
import { viewsOf } from './queries';

const ACTIVE = ['routing', 'running'] as const;

/** The server has a mesh address and key. */
export const darkroomOpen = AppConfig.pipe(
  Effect.orDie,
  Effect.map((c) => c.meshUrl !== '' && c.meshApiKey !== ''),
);

/** "15 minutes", "1 minute". */
const minutes = (ms: number) => {
  const n = Math.max(1, Math.round(ms / 60_000));
  return n === 1 ? '1 minute' : `${n} minutes`;
};

// ---------- starting an image ----------

/** The Darkroom limits: one active image per visitor, an hourly count per visitor or IP, and a cap across the app. */
export const checkDarkroomLimits = Effect.fn('checkDarkroomLimits')(function* (who: Who) {
  const c = yield* AppConfig.pipe(Effect.orDie);
  const darkroom = eq(creations.kind, 'darkroom');
  const active = inArray(creations.status, [...ACTIVE]);
  const [mine] = yield* query((db) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(creations)
      .where(and(darkroom, active, eq(creations.visitorId, who.visitorId))),
  );
  if (Number(mine?.n ?? 0) >= 1) return yield* refuse(429, 'rate_limited', 'One Darkroom image at a time. Wait for this one, or cancel it.');

  const hourAgo = new Date(Date.now() - 3_600_000);
  const whoFilter = who.ip ? or(eq(creations.visitorId, who.visitorId), eq(creations.ip, who.ip)) : eq(creations.visitorId, who.visitorId);
  const [recent] = yield* query((db) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(creations)
      .where(and(darkroom, gte(creations.createdAt, hourAgo), whoFilter)),
  );
  if (Number(recent?.n ?? 0) >= c.darkroomHourlyLimit) {
    return yield* refuse(429, 'rate_limited', `That's ${c.darkroomHourlyLimit} Darkroom images this hour, the limit here. Try again later.`);
  }

  const [all] = yield* query((db) =>
    db
      .select({ n: sql<number>`count(*)` })
      .from(creations)
      .where(and(darkroom, active)),
  );
  if (Number(all?.n ?? 0) >= c.darkroomMaxActive) {
    return yield* refuse(503, 'busy', 'The darkroom is full right now. Try again in a few minutes.');
  }
});

/** Checks, saves the creation and starts sending it to the mesh in the background. Returns its id. */
export const createDarkroomImage = Effect.fn('createDarkroomImage')(function* (input: { prompt: string; aspect: AspectId }, who: Who) {
  yield* checkPrompt(input.prompt);
  if (!(yield* darkroomOpen)) return yield* refuse(501, 'not_offered', "The darkroom is closed: this server isn't connected to the mesh.");
  yield* checkSpend({ singular: ROUTE_ESTIMATE_USD });
  yield* checkDarkroomLimits(who);

  const c = yield* AppConfig.pipe(Effect.orDie);
  const plan = planSize({ sizes: DARKROOM_SIZES }, input.aspect);
  const id = randomUUID();
  const prompt = input.prompt.trim();
  const mesh: MeshMeta = { jobId: null, task: c.meshTask, size: `${plan.width}x${plan.height}`, deadlineAt: new Date(Date.now() + c.meshTimeoutMs).toISOString() };
  yield* query((db) =>
    db.insert(creations).values({
      id,
      visitorId: who.visitorId,
      ip: who.ip,
      kind: 'darkroom',
      prompt,
      styleId: 'none',
      finalPrompt: prompt,
      aspect: input.aspect,
      requested: 'auto',
      provider: 'mesh',
      status: 'routing',
      estimateUsd: 0,
      // A print is checked against its prompt once it is in; the mesh's `echo` stand-in makes no picture to check.
      meta: { mesh, ...(mesh.task === 'echo' ? {} : { check: pendingCheck('critic') }) },
    }),
  );

  const jobs = yield* Jobs;
  yield* jobs.start(
    `darkroom ${id}`,
    sendToMesh(id).pipe(
      Effect.catchCause((cause) =>
        Effect.logError(`darkroom ${id}`, cause).pipe(
          Effect.andThen(
            query((db) =>
              db
                .update(creations)
                .set({ status: 'failed', error: 'Something went wrong on the server.', finishedAt: new Date() })
                .where(and(eq(creations.id, id), inArray(creations.status, [...ACTIVE]))),
            ),
          ),
        ),
      ),
      Effect.asVoid,
    ),
  );
  return id;
});

/** What the mesh is asked to run: an image, or the mesh's `echo` stand-in. */
export function meshInput(c: Pick<Creation, 'finalPrompt'>, mesh: MeshMeta, settings: { meshModel: string; meshEchoDelayMs: number }): Record<string, unknown> {
  if (mesh.task === 'echo') return { task: 'echo', text: c.finalPrompt, delayMs: Math.max(0, Math.min(300_000, Math.round(settings.meshEchoDelayMs))) };
  const [width, height] = mesh.size.split('x').map(Number);
  return { task: 'image', prompt: c.finalPrompt, width, height, ...(settings.meshModel ? { model: settings.meshModel } : {}) };
}

/**
 * How the mesh should handle the job: the creation's id as its reference, so a retried submit
 * can't queue it twice; only the trusted machines, when there is a list; and an expiry at
 * Darkroom's deadline, so a job nobody took by then is dropped at the mesh too.
 */
export function submitOptions(id: string, mesh: MeshMeta, settings: { meshTrustedNodes: readonly string[] }, now: number): SubmitOptions {
  return {
    clientRef: `darkroom:${id}`,
    ...(settings.meshTrustedNodes.length > 0 ? { nodes: settings.meshTrustedNodes } : {}),
    expiresInSeconds: (Date.parse(mesh.deadlineAt) - now) / 1000,
  };
}

/** What a visitor reads when the mesh turns a request down or can't be reached. */
export function meshMessage(err: MeshError): string {
  switch (err.code) {
    case 'no_key':
      return "The darkroom is closed: this server isn't connected to the mesh.";
    case 'auth':
      return "The mesh didn't accept this app's key.";
    case 'credits':
      return "This app's credits on the mesh are used up.";
    case 'bad_request':
      return "The mesh can't make this one.";
    case 'not_found':
      return 'The mesh has lost this job.';
    case 'timeout':
    case 'network':
      return "Couldn't reach the mesh. Try again in a minute.";
    default:
      return 'The mesh had a problem. Try again in a minute.';
  }
}

/** The safety check, then the submit. A creation cancelled in between is dropped at the mesh too. */
const sendToMesh = Effect.fn('sendToMesh')(function* (id: string) {
  const [c] = yield* query((db) => db.select().from(creations).where(eq(creations.id, id)));
  const mesh = c?.meta?.mesh;
  if (!c || c.status !== 'routing' || !mesh) return;

  // The machines run open models with no filter of their own, so the same check as Create runs first.
  const route = yield* routePrompt(c.prompt, 'auto', { creationId: id });
  if (route.blocked) {
    yield* query((db) =>
      db
        .update(creations)
        .set({ status: 'blocked', error: blockedMessage(route.reason), routeSource: route.source, finishedAt: new Date() })
        .where(and(eq(creations.id, id), eq(creations.status, 'routing'))),
    );
    return;
  }

  const settings = yield* AppConfig.pipe(Effect.orDie);
  const meshClient = yield* Mesh;
  const submitted = yield* meshClient.submit(meshInput(c, mesh, settings), submitOptions(id, mesh, settings, Date.now())).pipe(Effect.result);
  if (submitted._tag === 'Failure') {
    yield* Effect.logWarning(`darkroom ${id}: submit failed`, submitted.failure);
    yield* failActive(id, meshMessage(submitted.failure), { ...mesh, status: 'failed' });
    return;
  }
  const job = submitted.success;
  const updated = yield* query((db) =>
    db
      .update(creations)
      .set({ status: 'running', startedAt: new Date(), meta: { ...c.meta, mesh: { ...mesh, ...progressOf(job) } } })
      .where(and(eq(creations.id, id), eq(creations.status, 'routing')))
      .returning({ id: creations.id }),
  );
  // Cancelled while it was being sent: tell the mesh too.
  if (updated.length === 0) yield* meshClient.cancel(job.id).pipe(Effect.ignore);
});

/** The parts of a mesh job Darkroom shows while it waits. */
function progressOf(job: MeshJob): Partial<MeshMeta> {
  return { jobId: job.id, status: job.status, attempts: job.attempts, nodeId: job.leasedBy ?? null, queuePosition: job.queuePosition ?? null };
}

/** Marks a creation that is still waiting or running as failed. */
const failActive = (id: string, error: string, mesh: MeshMeta) =>
  query((db) =>
    db
      .update(creations)
      .set({ status: 'failed', error, finishedAt: new Date(), meta: sql`coalesce(${creations.meta}, '{}'::jsonb) || ${JSON.stringify({ mesh })}::jsonb` })
      .where(and(eq(creations.id, id), inArray(creations.status, [...ACTIVE]))),
  ).pipe(Effect.asVoid);

// ---------- polling ----------

/** When each running job is next due, per server. A new server polls everything at once. */
const nextPoll = new Map<string, number>();

/** Polls every 4 s in the first minute of a job, then every 10 s. */
export function pollDelayMs(sinceStartMs: number): number {
  return sinceStartMs < 60_000 ? 4_000 : 10_000;
}

/**
 * One pass over the running Darkroom images: each one that is due is read back from the mesh and
 * moved on. `force` polls them all (tests). Never fails: a job that can't be read now is tried again.
 */
export const pollDarkroom = Effect.fn('pollDarkroom')(function* (opts: { force?: boolean } = {}) {
  const rows = yield* query((db) =>
    db
      .select()
      .from(creations)
      .where(and(eq(creations.kind, 'darkroom'), eq(creations.status, 'running')))
      .orderBy(asc(creations.createdAt))
      .limit(50),
  );
  const now = Date.now();
  for (const id of nextPoll.keys()) if (!rows.some((r) => r.id === id)) nextPoll.delete(id);
  const due = rows.filter((r) => opts.force || (nextPoll.get(r.id) ?? 0) <= now);
  yield* Effect.forEach(
    due,
    (c) =>
      pollOne(c).pipe(
        // The loop itself is untraced (darkroomLoop); each image it reads back is a trace of its own.
        Effect.withTracerEnabled(true),
        Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.logError(`darkroom poll ${c.id}`, cause))),
        Effect.ensuring(Effect.sync(() => nextPoll.set(c.id, Date.now() + pollDelayMs(Date.now() - (c.startedAt ?? c.createdAt).getTime())))),
      ),
    { concurrency: 4, discard: true },
  );
});

/**
 * Polls the mesh every couple of seconds for as long as the server runs (server.ts). An empty pass
 * makes no span, or there would be a trace every two seconds; only the images it reads are traced.
 */
export const darkroomLoop = Effect.gen(function* () {
  yield* pollDarkroom().pipe(Effect.withTracerEnabled(false), Effect.catchCause((cause) => (Cause.hasInterruptsOnly(cause) ? Effect.failCause(cause) : Effect.logError('darkroom loop', cause))));
  yield* Effect.sleep('2 seconds');
}).pipe(Effect.forever);

/** Errors worth another try on the next poll, rather than failing the image. */
const passing = (err: MeshError) => err.code === 'network' || err.code === 'timeout' || err.code === 'upstream';

const pollOne = Effect.fn('pollOne')(function* (c: Creation) {
  const mesh = c.meta?.mesh;
  if (!mesh?.jobId) return yield* failActive(c.id, 'This image never reached the mesh.', { ...(mesh ?? { jobId: null, task: 'image', size: '', deadlineAt: '' }) });
  const meshClient = yield* Mesh;
  const jobId = mesh.jobId;

  if (Date.now() > Date.parse(mesh.deadlineAt)) {
    yield* meshClient.cancel(jobId).pipe(Effect.ignore);
    const { meshTimeoutMs } = yield* AppConfig.pipe(Effect.orDie);
    const waited = mesh.status === 'leased' ? 'finished it' : 'took it';
    return yield* failActive(c.id, `No machine ${waited} in ${minutes(meshTimeoutMs)}, so Darkroom gave up on it.`, mesh);
  }

  const read = yield* meshClient.get(jobId).pipe(Effect.result);
  if (read._tag === 'Failure') {
    if (passing(read.failure)) return yield* Effect.logWarning(`darkroom ${c.id}: poll failed, trying again`, read.failure.detail);
    return yield* failActive(c.id, meshMessage(read.failure), mesh);
  }
  const job = read.success;

  if (job.status === 'queued' || job.status === 'leased') {
    const next = { ...mesh, ...progressOf(job) };
    if (JSON.stringify(next) === JSON.stringify(mesh)) return;
    yield* query((db) =>
      db
        .update(creations)
        .set({ meta: { ...c.meta, mesh: next } })
        .where(and(eq(creations.id, c.id), eq(creations.status, 'running'))),
    );
    return;
  }

  if (job.status === 'failed') {
    const why = job.error?.message?.trim();
    const message = why
      ? `The mesh couldn't make it: ${why}`
      : job.attempts >= 3
        ? `The machines kept dropping it (${job.attempts} tries).`
        : "The mesh couldn't make it.";
    return yield* failActive(c.id, message, { ...mesh, ...progressOf(job), status: 'failed' });
  }

  yield* finish(c, mesh, job);
});

/** A done job: check the receipt, get the image, check it matches what the machine signed, save it. */
const finish = Effect.fn('finishDarkroom')(function* (c: Creation, mesh: MeshMeta, job: MeshJob) {
  const settings = yield* AppConfig.pipe(Effect.orDie);
  const receipt = job.receipt;
  const progress = { ...mesh, ...progressOf(job), status: 'done' as const };
  if (!receipt) return yield* failActive(c.id, 'The mesh sent no receipt, so the image was not kept.', progress);
  const check = checkReceipt(job.id, job.output, receipt, settings.meshTrustedNodes);
  const withReceipt: MeshMeta = { ...progress, nodeId: receipt.nodeId, receipt: { ...receipt, ...check } };
  if (!check.verified) return yield* failActive(c.id, "The machine's signature didn't check out, so the image was not kept.", withReceipt);
  if (!check.trusted) return yield* failActive(c.id, "A machine this app doesn't trust made it, so the image was not kept.", withReceipt);

  const aspect: AspectId = isAspect(c.aspect) ? c.aspect : '1:1';
  let bytes: Buffer;
  let output: MeshMeta['output'] = { model: null, seed: null, steps: null, ms: null };
  if (mesh.task === 'echo') {
    const [width, height] = mesh.size.split('x').map(Number);
    bytes = yield* placeholder(width || 1024, height || 1024, `${c.prompt} ${receipt.nodeId}`);
    output = { model: 'echo', seed: null, steps: null, ms: null };
  } else {
    const decoded = yield* Schema.decodeUnknownEffect(MeshImageOutput)(job.output).pipe(Effect.result);
    if (decoded._tag === 'Failure') return yield* failActive(c.id, 'The mesh answered without an image.', withReceipt);
    const out = decoded.success;
    const fetched = yield* Mesh.use((m) => m.image(job.id)).pipe(Effect.result);
    if (fetched._tag === 'Failure') {
      if (passing(fetched.failure)) return yield* Effect.logWarning(`darkroom ${c.id}: image fetch failed, trying again`, fetched.failure.detail);
      return yield* failActive(c.id, 'Could not get the image from the mesh.', withReceipt);
    }
    bytes = fetched.success;
    if (sha256Hex(bytes) !== out.image.sha256) return yield* failActive(c.id, "The image doesn't match what the machine signed, so it was not kept.", withReceipt);
    output = { model: out.model ?? null, seed: out.seed ?? null, steps: out.steps ?? null, ms: out.ms ?? null };
  }

  const prepared = yield* prepareImage(bytes, aspectRatio(aspect));
  // Saved under the creation's id, so a second server finishing the same job (during a deploy) saves nothing new.
  const imageId = yield* saveImage(prepared, c.id);
  const finishedAt = new Date();
  yield* query((db) =>
    db
      .update(creations)
      .set({
        status: 'done',
        imageId,
        width: prepared.width,
        height: prepared.height,
        renderMs: finishedAt.getTime() - (c.startedAt ?? c.createdAt).getTime(),
        costUsd: 0,
        finishedAt,
        meta: { ...c.meta, ...(prepared.croppedFrom ? { croppedFrom: prepared.croppedFrom } : {}), mesh: { ...withReceipt, output } },
      })
      .where(and(eq(creations.id, c.id), eq(creations.status, 'running'))),
  );
  // Checked against its prompt in a job of its own, in this trace, so the loop moves on (review.ts).
  if (c.meta?.check?.state === 'pending') {
    const jobs = yield* Jobs;
    yield* jobs.start(`check ${c.id}`, reviewCreation(c.id));
  }
});

/** What an `echo` job shows: a soft gradient whose colours follow the prompt and the machine, so two tell apart. */
const placeholder = (width: number, height: number, seed: string) => {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const hue = h % 360;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><defs><radialGradient id="g" cx="0.3" cy="0.3" r="1"><stop offset="0" stop-color="hsl(${hue},45%,70%)"/><stop offset="1" stop-color="hsl(${(hue + 40) % 360},50%,14%)"/></radialGradient></defs><rect width="100%" height="100%" fill="url(#g)"/></svg>`;
  return withSharp('could not draw the placeholder', () => sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer());
};

// ---------- cancelling and listing ----------

/** The visitor's own Darkroom image, stopped here and at the mesh. */
export const cancelDarkroomImage = Effect.fn('cancelDarkroomImage')(function* (id: string, visitorId: string) {
  const [c] = yield* query((db) => db.select().from(creations).where(eq(creations.id, id)));
  if (!c || c.kind !== 'darkroom' || c.visitorId !== visitorId) return yield* refuse(404, 'not_found', 'No such image.');
  const mesh = c.meta?.mesh;
  if (!(ACTIVE as readonly string[]).includes(c.status) || !mesh) return yield* refuse(409, 'finished', 'This one has already finished.');
  yield* failActive(id, 'Cancelled.', { ...mesh, cancelled: true });
  if (mesh.jobId) {
    const jobs = yield* Jobs;
    yield* jobs.start(`darkroom cancel ${id}`, Mesh.use((m) => m.cancel(mesh.jobId!)).pipe(Effect.ignore));
  }
  const [after] = yield* query((db) => db.select().from(creations).where(eq(creations.id, id)));
  return after!;
});

/** The visitor's Darkroom images, newest first. */
export const listDarkroom = Effect.fn('listDarkroom')(function* (visitorId: string | null, limit = 30) {
  if (!visitorId) return [];
  const rows = yield* query((db) =>
    db
      .select()
      .from(creations)
      .where(and(eq(creations.kind, 'darkroom'), eq(creations.visitorId, visitorId)))
      .orderBy(desc(creations.createdAt))
      .limit(limit),
  );
  return yield* viewsOf(rows, visitorId);
});
