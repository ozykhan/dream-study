import { Effect } from 'effect';
import { clientIp } from '@/lib/access';
import { createLabRun } from '@/lib/actions';
import { json, readJson, requireAccess, visitorRoute } from '@/lib/http';
import { getLabRun, listLabRuns } from '@/lib/queries';
import { decodeBody, LabBody } from '@/lib/schemas';

export const GET = visitorRoute((_req, visitor) => listLabRuns(visitor.id).pipe(Effect.map((runs) => json({ runs }))));

export const POST = visitorRoute((req, visitor) =>
  Effect.gen(function* () {
    yield* requireAccess(req);
    const body = yield* readJson(req).pipe(Effect.flatMap(decodeBody(LabBody)));
    const id = yield* createLabRun(body, { visitorId: visitor.id, ip: clientIp(req.headers) });
    return json({ id, run: yield* getLabRun(id, visitor.id) }, 202);
  }),
);
