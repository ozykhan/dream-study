import { CreateStudio } from '@/components/CreateStudio';
import { photosEnabled } from '@/lib/actions';
import { isAspect } from '@/lib/aspect';
import { listFeatured, listMine } from '@/lib/queries';
import { getSession } from '@/lib/session';
import { isStyleId } from '@/lib/styles';
import { styleThumbs } from '@/lib/thumbs';

export default async function CreatePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '');
  const { visitorId, unlocked } = await getSession();
  const [recent, featured] = await Promise.all([visitorId ? listMine(visitorId, 30) : [], listFeatured(visitorId, 6)]);
  const choice = one('model');
  return (
    <CreateStudio
      unlocked={unlocked}
      photos={photosEnabled()}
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
