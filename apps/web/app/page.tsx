import { isAspect, type AspectId } from '@dream-study/contract/aspect';
import { isStyleId } from '@dream-study/contract/styles';
import type { ChatView } from '@dream-study/contract/views';
import { ChatStudio } from '@/components/ChatStudio';
import { api, getSession, getSettings } from '@/lib/api';
import { styleThumbs } from '@/lib/thumbs';

/** The conversation, or an empty one if the backend can't give it (it may still be deploying the chat). */
async function loadChat(): Promise<ChatView> {
  try {
    return await api((c) => c.chat.get());
  } catch {
    return { messages: [], suggestions: [], chips: null };
  }
}

export default async function CreatePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const one = (k: string) => (typeof sp[k] === 'string' ? (sp[k] as string) : '');
  const [{ unlocked }, { photos }, chat] = await Promise.all([getSession(), getSettings(), loadChat()]);
  const featured = !unlocked && chat.messages.length === 0 ? (await api((c) => c.creations.featured({ query: { limit: '6' } }))).creations : [];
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
      unlocked={unlocked}
      photos={photos}
      thumbs={styleThumbs()}
      chat={chat}
      featured={featured}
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
