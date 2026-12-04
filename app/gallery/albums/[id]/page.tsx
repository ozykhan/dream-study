import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { AlbumControls, RemoveFromAlbum } from '@/components/AlbumForms';
import { getAlbum } from '@/lib/queries';
import { getSession } from '@/lib/session';
import { runApp } from '@/lib/runtime';

export const metadata: Metadata = { title: 'Album' };

export default async function AlbumPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { visitorId } = await getSession();
  const album = visitorId ? await runApp(getAlbum(id, visitorId)) : null;
  if (!album) notFound();
  return (
    <>
      <div className="page-head">
        <div>
          <Link href="/gallery?tab=albums" className="hint">
            ← Albums
          </Link>
          <h1 style={{ marginTop: 6 }}>{album.name}</h1>
          <p>
            {album.items.length} {album.items.length === 1 ? 'image' : 'images'}
          </p>
        </div>
        <AlbumControls id={album.id} name={album.name} />
      </div>
      {album.items.length === 0 ? (
        <div className="empty card">
          <p>This album is empty. Open any image and use “Add to album”.</p>
          <Link className="btn" href="/gallery">
            Go to your creations
          </Link>
        </div>
      ) : (
        <div className="masonry">
          {album.items.map((c) => (
            <div key={c.id} style={{ display: 'grid', gap: 6 }}>
              <Link href={`/creations/${c.id}`} className="tile" title={c.prompt}>
                {/* eslint-disable-next-line @next/next/no-img-element */}
                {c.image && <img src={c.image.thumbUrl} alt={c.prompt} width={c.image.width} height={c.image.height} loading="lazy" />}
                {c.model && <span className="tile-badge">{c.model.label}</span>}
              </Link>
              <RemoveFromAlbum albumId={album.id} creationId={c.id} />
            </div>
          ))}
        </div>
      )}
    </>
  );
}
