import { and, eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from '@/lib/db';
import { albumItems, creations, images, reimaginings } from '@/lib/db/schema';
import { refuse } from '@/lib/errors';
import { json, visitorRoute } from '@/lib/http';
import { getCreation } from '@/lib/queries';
import { sweepStaleRendersSometimes } from '@/lib/startup';
import { canSee, creationView } from '@/lib/views';

const noSuchCreation = () => refuse(404, 'not_found', 'No such creation.');

export const GET = visitorRoute<{ id: string }>((_req, visitor, { id }) =>
  Effect.gen(function* () {
    yield* sweepStaleRendersSometimes();
    const c = yield* getCreation(id);
    if (!c || !canSee(c, visitor.id)) return yield* noSuchCreation();
    return json({ creation: yield* creationView(c, visitor.id) });
  }),
);

export const DELETE = visitorRoute<{ id: string }>((_req, visitor, { id }) =>
  Effect.gen(function* () {
    const c = yield* getCreation(id);
    if (!c || c.visitorId !== visitor.id || c.featured) return yield* noSuchCreation();
    if (c.status === 'routing' || c.status === 'running') return yield* refuse(409, 'busy', 'Wait for the render to finish first.');
    yield* query((db) => db.delete(albumItems).where(eq(albumItems.creationId, id)));
    yield* query((db) => db.delete(reimaginings).where(and(eq(reimaginings.creationId, id), eq(reimaginings.visitorId, visitor.id))));
    yield* query((db) => db.delete(creations).where(eq(creations.id, id)));
    if (c.imageId) yield* query((db) => db.delete(images).where(eq(images.id, c.imageId!)));
    return json({ ok: true });
  }),
);
