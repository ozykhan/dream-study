import { isAspect } from '@dream-study/contract/aspect';
import { isStyleId } from '@dream-study/contract/styles';
import { CreateStudio } from '@/components/CreateStudio';
import { api, getSession, getSettings } from '@/lib/api';
import { styleThumbs } from '@/lib/thumbs';

export default async function CreatePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '');
  const [{ unlocked }, { photos }, { creations: recent }, { creations: featured }] = await Promise.all([
    getSession(),
    getSettings(),
    api((c) => c.creations.mine({ query: { limit: '30' } })),
    api((c) => c.creations.featured({ query: { limit: '6' } })),
  ]);
  const choice = one('model');
  return (
    <CreateStudio
      unlocked={unlocked}
      photos={photos}
      thumbs={styleThumbs()}
      initial={{
        prompt: one('prompt').slice(0, 1000),
        styleId: isStyleId(one('style')) ? one('style') : 'none',
        aspect: isAspect(one('aspect')) ? one('aspect') as never : '1:1',
        choice: choice === 'fast' || choice === 'best' ? choice : 'auto',
      }}
      recent={recent}
      featured={featured}
    />
  );
}
