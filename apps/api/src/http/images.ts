import { eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { HttpServerResponse } from 'effect/http';
import { HttpApiBuilder } from 'effect/http-api';
import { appHandlers } from './answer';
import { Api } from '@dream-study/contract/api';
import { query } from '../db';
import { images } from '../db/schema';

// Image ids are random UUIDs (or fixed seed ids), and images never change once saved, so a CDN
// in front (Vercel's, when the frontend forwards /api/images) can keep them for a year.
export const ImagesHandlers = HttpApiBuilder.group(Api, 'images', (handlers) =>
  Effect.map(appHandlers, ({ answer, orDie }) =>
    handlers.handle('get', ({ params: { id }, query: q }) =>
      Effect.gen(function* () {
        const thumb = q.v === 'thumb';
        const [row] = yield* query((db) =>
          db
            .select(thumb ? { mime: images.thumbMime, bytes: images.thumbBytes } : { mime: images.mime, bytes: images.bytes })
            .from(images)
            .where(eq(images.id, id)),
        );
        if (!row) return HttpServerResponse.text('Not found', { status: 404 });
        const ext = row.mime === 'image/png' ? 'png' : row.mime === 'image/webp' ? 'webp' : 'jpg';
        return HttpServerResponse.uint8Array(new Uint8Array(row.bytes), {
          contentType: row.mime,
          headers: {
            'cache-control': 'public, max-age=31536000, immutable',
            'cdn-cache-control': 'public, max-age=31536000, immutable',
            'x-content-type-options': 'nosniff',
            ...(q.download === '1' ? { 'content-disposition': `attachment; filename="dream-study-${id.slice(0, 8)}.${ext}"` } : {}),
          },
        });
      }).pipe(orDie),
    ),
  ),
);
