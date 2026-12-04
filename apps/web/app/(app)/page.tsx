import { isAspect, type AspectId } from '@dream-study/contract/aspect';
import { isStyleId } from '@dream-study/contract/styles';
import { ChatStudio } from '@/components/ChatStudio';
import { api, getSettings } from '@/lib/api';
import { styleThumbs } from '@/lib/thumbs';

export default async function CreatePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '');
  const [{ photos }, chat] = await Promise.all([getSettings(), api((c) => c.chat.get())]);
  // "Remix" on a creation page links here with its prompt and settings; otherwise the chips are where the last message left them.
  const last = chat.chips ?? null;
  const pick = (k: string, fallback: string | undefined) => one(k) || fallback || '';
  const styleId = pick('style', last?.styleId);
  const aspect = pick('aspect', last?.aspect);
  const choice = pick('model', last?.model);
  return (
    <ChatStudio
      // A new conversation (from "New chat") starts the component afresh.
      key={chat.messages[0]?.id ?? 'new'}
      photos={photos}
      thumbs={styleThumbs()}
      chat={chat}
      initial={{
        text: one('prompt').slice(0, 1000),
        chips: {
          styleId: isStyleId(styleId) ? styleId : 'none',
          aspect: isAspect(aspect) ? (aspect as AspectId) : '1:1',
          model: choice === 'fast' || choice === 'best' ? choice : 'auto',
        },
      }}
    />
  );
}
