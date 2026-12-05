import type { Metadata } from 'next';
import Link from 'next/link';
import { NewAlbumForm } from '@/components/AlbumForms';
import { Tiles } from '@/components/Tiles';
import { api } from '@/lib/api';

export const metadata: Metadata = { title: 'Gallery' };

const TABS = [
  { id: 'mine', label: 'Your creations' },
  { id: 'albums', label: 'Albums' },
  { id: 'showcase', label: 'Showcase' },
] as const;

export default async function GalleryPage({ searchParams }: { searchParams: Promise<{ tab?: string }> }) {
  const { tab: rawTab } = await searchParams;
  const tab = TABS.some((t) => t.id === rawTab) ? rawTab : 'mine';

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Gallery</h1>
          <p>Everything this browser has made, sorted into albums if you like. There are no accounts: your gallery lives with this browser.</p>
        </div>
      </div>
      <nav className="tabs" aria-label="Gallery sections">
        {TABS.map((t) => (
          <Link key={t.id} href={t.id === 'mine' ? '/gallery' : `/gallery?tab=${t.id}`} aria-current={tab === t.id ? 'page' : undefined}>
            {t.label}
          </Link>
        ))}
      </nav>
      {tab === 'mine' && <Mine />}
      {tab === 'albums' && <Albums />}
      {tab === 'showcase' && <Showcase />}
    </>
  );
}

async function Mine() {
  const { creations: items } = await api((c) => c.creations.mine({ query: { limit: '100' } }));
  if (items.length === 0) {
    return (
      <div className="empty card">
        <h2>Nothing here yet</h2>
        <p>Your creations show up here as soon as you make them.</p>
        <Link className="btn btn-primary" href="/">
          Create an image
        </Link>
      </div>
    );
  }
  return <Tiles items={items} />;
}

async function Albums() {
  const { albums } = await api((c) => c.albums.list({ query: {} }));
  return (
    <div style={{ display: 'grid', gap: 18 }}>
      <NewAlbumForm />
      {albums.length === 0 ? (
        <p className="hint">No albums yet. Make one here, or use “Add to album” on any image.</p>
      ) : (
        <div className="album-grid">
          {albums.map((a) => (
            <Link key={a.id} href={`/gallery/albums/${a.id}`} className="album-card">
              <div className="album-cover">
                {a.cover ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={a.cover} alt="" loading="lazy" />
                ) : (
                  <span>Empty</span>
                )}
              </div>
              <div>
                <strong>{a.name}</strong>
                <div className="hint">
                  {a.count} {a.count === 1 ? 'image' : 'images'}
                </div>
              </div>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

async function Showcase() {
  const { creations: items } = await api((c) => c.creations.featured({ query: { limit: '60' } }));
  return (
    <div style={{ display: 'grid', gap: 14 }}>
      <p className="hint">From 2026-12-04: the Dream shop sign remade with two photo edit models, and three prompts older models got wrong, on FLUX.2 [dev] and GPT Image 2.</p>
      <Tiles items={items} />
    </div>
  );
}
