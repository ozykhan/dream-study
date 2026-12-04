import { eq } from 'drizzle-orm';
import { Effect } from 'effect';
import { query } from '@/lib/db';
import { images } from '@/lib/db/schema';
import { route } from '@/lib/http';

// Image ids are random UUIDs (or fixed seed ids), and images never change once saved.
export const GET = route<{ id: string }>((req, { id }) =>
  Effect.gen(function* () {
    const thumb = req.nextUrl.searchParams.get('v') === 'thumb';
    const [row] = yield* query((db) =>
      db
        .select(thumb ? { mime: images.thumbMime, bytes: images.thumbBytes } : { mime: images.mime, bytes: images.bytes })
        .from(images)
        .where(eq(images.id, id)),
    );
    if (!row) return new Response('Not found', { status: 404 });
    const download = req.nextUrl.searchParams.get('download') === '1';
    const ext = row.mime === 'image/png' ? 'png' : row.mime === 'image/webp' ? 'webp' : 'jpg';
    return new Response(new Uint8Array(row.bytes), {
      headers: {
        'content-type': row.mime,
        'content-length': String(row.bytes.length),
        'cache-control': 'public, max-age=31536000, immutable',
        // Lets Vercel's CDN keep a copy too, so repeat views don't reach the database.
        'cdn-cache-control': 'public, max-age=31536000, immutable',
        'x-content-type-options': 'nosniff',
        ...(download ? { 'content-disposition': `attachment; filename="dream-study-${id.slice(0, 8)}.${ext}"` } : {}),
      },
    });
  }),
);
