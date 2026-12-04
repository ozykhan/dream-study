import type { Metadata } from 'next';
import { CreateStudio } from '@/components/CreateStudio';
import { api, getSession, getSettings } from '@/lib/api';

export const metadata: Metadata = { title: 'Edit a photo' };

export default async function EditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const prompt = typeof sp.prompt === 'string' ? sp.prompt.slice(0, 1000) : '';
  const [{ unlocked }, { photos }, { creations: recent }] = await Promise.all([
    getSession(),
    getSettings(),
    api((c) => c.creations.mine({ query: { limit: '30' } })),
  ]);
  return (
    <CreateStudio
      mode="edit"
      unlocked={unlocked}
      photos={photos}
      thumbs={[]}
      initial={{ prompt, styleId: 'none', aspect: '1:1', choice: 'auto' }}
      recent={recent}
    />
  );
}
