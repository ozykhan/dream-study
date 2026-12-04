'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { aspectRatio, isAspect } from '@dream-study/contract/aspect';
import { formatSeconds, formatUsd } from '@dream-study/contract/models';
import { IDEAS } from '@dream-study/contract/presets';
import type { ChatAlternative, ChatMessageView, ChatResearch, ChatSent, ChatView, CreationView } from '@dream-study/contract/views';
import { refreshBudget, useBudget } from './BudgetPill';
import { ChatBar, priceLine, type Chips, type Photo } from './ChatBar';
import { ModelPill } from './CreationCard';
import { Icon } from './Icon';
import { shrinkPhoto } from './shrinkPhoto';
import { elapsedMs, isPending, usePolledCreation, useTicker } from './useCreation';

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

type Target = { id: string; subject: string };

/** "6 s of about 16 s" while an image renders; "Choosing a model" before. */
function progressText(c: CreationView, elapsed: number): string {
  if (c.status === 'routing') return c.source ? 'Checking the photo and choosing a model' : 'Choosing a model';
  const about = c.expectedSeconds ? Math.round((c.expectedSeconds[0] + c.expectedSeconds[1]) / 2) : null;
  // No-break spaces keep "16 s" on one line in the small placeholder.
  const so = `${Math.round(elapsed / 1000)}\u00a0s`;
  return about ? `${so} of about ${about}\u00a0s` : `${so} so far`;
}

/** Width over height: the image's own, else the ratio it was asked for. */
function ratioOf(c: CreationView): number {
  if (c.image && c.image.width > 0 && c.image.height > 0) return c.image.width / c.image.height;
  return isAspect(c.aspect) ? aspectRatio(c.aspect) : 1;
}

/** The ratio as a CSS variable, so the box keeps the image's shape before and after it loads. */
const shape = (c: CreationView) => ({ '--r': ratioOf(c).toFixed(4) }) as React.CSSProperties;

/** The image of a turn, in its own shape: click to see it full size. */
function TurnImage({ c, selected, onOpen }: { c: CreationView; selected: boolean; onOpen: (c: CreationView) => void }) {
  const pending = isPending(c);
  const now = useTicker(pending);
  if (c.status === 'done' && c.image) {
    return (
      <button type="button" className="turn-img" style={shape(c)} data-selected={selected || undefined} aria-label="Show full size" onClick={() => onOpen(c)}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={c.image.thumbUrl} alt={c.prompt} loading="lazy" />
      </button>
    );
  }
  if (pending) {
    const elapsed = elapsedMs(c, now, 0);
    const hi = (c.expectedSeconds?.[1] ?? 30) * 1000;
    const progress = c.status === 'running' ? Math.min(0.95, elapsed / hi) : 0.04;
    return (
      <div className="turn-img turn-waiting" style={shape(c)} aria-live="polite">
        <span className="spinner" aria-hidden />
        <span>{progressText(c, elapsed)}</span>
        <span className="ccard-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          <span style={{ width: `${Math.round(progress * 100)}%` }} />
        </span>
      </div>
    );
  }
  return (
    <div className="turn-img turn-waiting turn-failed" style={shape(c)}>
      <strong>{c.status === 'blocked' ? 'Not made' : 'This render failed'}</strong>
    </div>
  );
}

/** "en.wikipedia.org" as "wikipedia.org", for a source link. */
function siteName(url: string): string {
  try {
    return new URL(url).hostname.replace(/^(?:www|en|m)\./, '');
  } catch {
    return url;
  }
}

/** The web search behind a prompt: what the agent looked up, and the pages it read. */
function ResearchNote({ r }: { r: ChatResearch }) {
  return (
    <p className="turn-research">
      <Icon name="search" size={12} />
      <span>
        Searched the web for <q>{r.query}</q>
        {r.sources.map((s, i) => (
          <span key={s.url}>
            {i === 0 ? ': ' : ', '}
            <a href={s.url} target="_blank" rel="noopener noreferrer nofollow" title={s.title}>
              {siteName(s.url)}
            </a>
          </span>
        ))}
      </span>
    </p>
  );
}

/** An image turn: the image, the model, time and cost, why routing picked it, and the prompt it sent. */
function ImageTurn(props: {
  m: ChatMessageView;
  initial: CreationView;
  selected: boolean;
  onSelect?: (t: Target) => void;
  onOpen: (v: Viewing) => void;
  alternative: ChatAlternative | null;
  onAlternative?: (a: ChatAlternative) => void;
}) {
  const onSettled = useCallback(() => refreshBudget(), []);
  const { creation } = usePolledCreation(props.initial, onSettled);
  const c = creation ?? props.initial;
  const subject = props.m.subject ?? 'image';
  const done = c.status === 'done' && !!c.image;
  const pick = done && c.mine && props.onSelect ? () => props.onSelect!({ id: c.id, subject }) : undefined;
  return (
    <div className="turn turn-agent">
      <div className="turn-row">
        <TurnImage c={c} selected={props.selected} onOpen={(full) => props.onOpen({ c: full, target: pick ? { id: c.id, subject } : null })} />
        <div className="turn-info">
          {props.m.research && <ResearchNote r={props.m.research} />}
          {props.m.text && <p className="turn-say">{props.m.text}</p>}
          <div className="turn-facts">
            <ModelPill c={c} />
            {done && (
              <span className="turn-numbers">
                {c.renderMs != null && `${formatSeconds(c.renderMs)} · `}
                {formatUsd(c.costUsd)}
              </span>
            )}
            {pick && (
              <button type="button" className="turn-open turn-edit" aria-pressed={props.selected} title="Make your next message a change to this image" onClick={pick}>
                <Icon name="pencil" size={12} />
                {props.selected ? 'Editing' : 'Edit'}
              </button>
            )}
            {done && (
              <Link href={`/creations/${c.id}`} className="turn-open" title="Open the creation page">
                Open
                <Icon name="open" size={12} />
              </Link>
            )}
          </div>
          {c.routeReason && <span className="turn-why">{c.routeReason}.</span>}
          {(c.status === 'failed' || c.status === 'blocked') && c.error && <span className="turn-why turn-error">{c.error}</span>}
          {c.finalPrompt && (
            <details className="turn-prompt">
              <summary>Prompt sent</summary>
              <p>{c.finalPrompt}</p>
            </details>
          )}
          {props.alternative && props.onAlternative && (
            <button type="button" className="turn-alt" onClick={() => props.onAlternative!(props.alternative!)}>
              {props.alternative.label}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

function UserTurn({ text, photo, note }: { text: string; photo: string | null; note: string | null }) {
  return (
    <div className="turn turn-user">
      <div className="bubble">
        {photo && (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="bubble-photo" src={photo} alt="The photo sent with this message" />
        )}
        {text}
      </div>
      {note && <span className="bubble-note">{note}</span>}
    </div>
  );
}

/** A featured image, for visitors without the code. */
function FeaturedTurn({ c, onOpen }: { c: CreationView; onOpen: (v: Viewing) => void }) {
  return (
    <div className="turn turn-agent">
      <div className="turn-row">
        <TurnImage c={c} selected={false} onOpen={(full) => onOpen({ c: full, target: null })} />
        <div className="turn-info">
          <p className="turn-say turn-featured-prompt">{c.prompt}</p>
          <div className="turn-facts">
            <ModelPill c={c} />
            <span className="turn-numbers">
              {c.renderMs != null && `${formatSeconds(c.renderMs)} · `}
              {formatUsd(c.costUsd)}
            </span>
          </div>
          {c.routeReason && <span className="turn-why">{c.routeReason}.</span>}
        </div>
      </div>
    </div>
  );
}

type Viewing = { c: CreationView; target: Target | null };

/** An image full size over the page, with Edit (when it can be changed) and the creation page. */
function Lightbox({ v, editing, onEdit, onClose }: { v: Viewing; editing: boolean; onEdit: (t: Target) => void; onClose: () => void }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    close.current?.focus();
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    document.addEventListener('keydown', esc);
    return () => document.removeEventListener('keydown', esc);
  }, [onClose]);
  const { c } = v;
  if (!c.image) return null;
  return (
    <div className="lightbox" role="dialog" aria-modal="true" aria-label="The image full size" onClick={onClose}>
      <figure className="lightbox-figure" style={shape(c)} onClick={(e) => e.stopPropagation()}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={c.image.url} alt={c.prompt} width={c.image.width} height={c.image.height} />
        <figcaption className="lightbox-bar">
          <span className="lightbox-facts">
            <ModelPill c={c} />
            <span className="turn-numbers">
              {c.image.width} × {c.image.height}
              {c.renderMs != null && ` · ${formatSeconds(c.renderMs)}`} · {formatUsd(c.costUsd)}
            </span>
          </span>
          <span className="lightbox-actions">
            {v.target && (
              <button type="button" className="btn btn-sm btn-primary" onClick={() => onEdit(v.target!)}>
                <Icon name="pencil" size={14} />
                {editing ? 'Editing this image' : 'Edit this image'}
              </button>
            )}
            <Link href={`/creations/${c.id}`} className="btn btn-sm">
              Open page
              <Icon name="open" size={14} />
            </Link>
            <button ref={close} type="button" className="btn btn-sm btn-ghost lightbox-close" aria-label="Close" onClick={onClose}>
              <Icon name="x" size={16} />
            </button>
          </span>
        </figcaption>
      </figure>
    </div>
  );
}

/**
 * The Create screen as one conversation with the image agent: the thread above, idea chips and
 * the chat bar pinned to the bottom, and the spend line under it.
 */
export function ChatStudio(props: {
  unlocked: boolean;
  /** Photo input is on (the server has a fal key). */
  photos: boolean;
  thumbs: string[];
  chat: ChatView;
  featured: ReadonlyArray<CreationView>;
  initial: { text: string; chips: Chips };
}) {
  const router = useRouter();
  const [messages, setMessages] = useState<ReadonlyArray<ChatMessageView>>(props.chat.messages);
  const [suggestions, setSuggestions] = useState<ReadonlyArray<string>>(props.chat.suggestions);
  const [chips, setChips] = useState<Chips>(props.initial.chips);
  const [text, setText] = useState(props.initial.text);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  const [sending, setSending] = useState<{ text: string; photo: string | null } | null>(null);
  const [error, setError] = useState('');
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const closeViewer = useCallback(() => setViewing(null), []);
  const thumbs = useMemo(() => new Set(props.thumbs), [props.thumbs]);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const budget = useBudget();

  useEffect(() => () => (photo ? URL.revokeObjectURL(photo.url) : undefined), [photo]);
  // The thread stays at the bottom while it grows (a reply arrives, an image finishes) or the bar
  // grows (a target or photo tag), unless the visitor has scrolled up to read.
  const pinned = useRef(true);
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const onScroll = () => {
      pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    };
    const keep = () => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    };
    const watch = new ResizeObserver(keep);
    watch.observe(el);
    if (el.firstElementChild) watch.observe(el.firstElementChild);
    el.addEventListener('scroll', onScroll, { passive: true });
    keep();
    return () => {
      watch.disconnect();
      el.removeEventListener('scroll', onScroll);
    };
  }, []);
  // A message the visitor sends always brings the thread to the bottom.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    pinned.current = true;
    el.scrollTop = el.scrollHeight;
  }, [messages.length, sending]);

  function pickPhoto(file: File | null) {
    setError('');
    if (!file) return;
    if (file.size > MAX_PHOTO_BYTES) return setError('Keep the photo under 8 MB.');
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      // The edit keeps the photo's shape unless the message names a ratio, so the aspect chip stays as it is for the next new image.
      setPhoto({ file, url });
      input.current?.focus();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setError("That file couldn't be read as an image. Use a JPEG, PNG or WebP.");
    };
    img.src = url;
  }

  async function send(raw: string, opts: { action?: 'create' | 'edit'; targetId?: string | null } = {}) {
    const message = raw.trim();
    if (!props.unlocked || sending) return;
    if (!message) return setError('Write a message first.');
    setError('');
    const usedPhoto = photo;
    const targetId = opts.targetId !== undefined ? opts.targetId : (target?.id ?? null);
    setSending({ text: message, photo: usedPhoto?.url ?? null });
    setText('');
    try {
      const fields: Record<string, string> = { text: message, styleId: chips.styleId, aspect: chips.aspect, model: chips.model };
      if (targetId && !usedPhoto) fields.targetId = targetId;
      if (opts.action) fields.action = opts.action;
      let init: RequestInit;
      if (usedPhoto) {
        const form = new FormData();
        form.set('image', await shrinkPhoto(usedPhoto.file), 'photo.jpg');
        for (const [k, v] of Object.entries(fields)) form.set(k, v);
        init = { method: 'POST', body: form };
      } else {
        init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(fields) };
      }
      const res = await fetch('/api/chat', init);
      const j = (await res.json().catch(() => null)) as (ChatSent & { message?: string }) | null;
      if (!res.ok || !j) {
        setError(j?.message ?? 'Something went wrong. Try again.');
        if (!opts.action) setText(message);
        return;
      }
      setMessages((list) => [...list, j.user, j.agent]);
      setSuggestions(j.suggestions);
      setChips({ styleId: j.chips.styleId, aspect: j.chips.aspect as Chips['aspect'], model: j.chips.model });
      setPhoto(null);
      setTarget(null);
      refreshBudget();
    } catch {
      setError('Could not reach the server. Try again.');
      if (!opts.action) setText(message);
    } finally {
      setSending(null);
    }
  }

  async function unlock(code: string) {
    setError('');
    const res = await fetch('/api/unlock', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) });
    if (!res.ok) return setError((await res.json().catch(() => null))?.message ?? "That code didn't work.");
    router.refresh();
  }

  const selectTarget = (t: Target) => {
    setTarget((cur) => (cur?.id === t.id ? null : t));
    input.current?.focus();
  };

  const lastAgent = [...messages].reverse().find((m) => m.role === 'agent');
  const ideas = suggestions.length > 0 ? suggestions : IDEAS.slice(0, 3);
  const edit = !!photo || !!target;
  const left = edit && photo ? budget?.photos?.leftUsd : budget?.leftUsd;
  const spend = props.unlocked
    ? `${priceLine(chips.model, edit)}${left != null ? ` · $${left.toFixed(2)} left today${edit && photo ? ' for photo edits' : ''}` : ''}`
    : 'Browsing is open to everyone. Making images needs an access code.';

  return (
    <div className="chat">
      <div className="chat-scroll" ref={scroller}>
        <div className="chat-thread">
          {messages.length === 0 && !sending && props.unlocked && (
            <div className="chat-intro">
              <h1 className="serif-title">What should we make?</h1>
              <p>
                Describe an image, ask for a change to the last one, or attach a photo with +. Each image goes to the model that suits it, and shows why, how long it took and
                what it cost.
              </p>
            </div>
          )}
          {messages.length === 0 && !props.unlocked && (
            <>
              <div className="chat-intro">
                <h1 className="serif-title">Made with Dream Study</h1>
                <p>Each image shows the model that made it, why routing picked it, how long it took and what it cost. Enter the access code below to make your own.</p>
              </div>
              {props.featured.map((c) => (
                <FeaturedTurn key={c.id} c={c} onOpen={setViewing} />
              ))}
            </>
          )}
          {messages.map((m) =>
            m.role === 'user' ? (
              <UserTurn key={m.id} text={m.text} photo={m.photo?.thumbUrl ?? null} note={m.note} />
            ) : m.creation ? (
              <ImageTurn
                key={m.id}
                m={m}
                initial={m.creation}
                selected={target?.id === m.creation.id}
                onSelect={props.unlocked ? selectTarget : undefined}
                onOpen={setViewing}
                alternative={m.id === lastAgent?.id ? m.alternative : null}
                onAlternative={(a) => send(a.text, { action: a.action, targetId: a.targetId })}
              />
            ) : m.research ? (
              <div key={m.id} className="turn turn-text">
                <ResearchNote r={m.research} />
                <p>{m.text}</p>
              </div>
            ) : (
              <p key={m.id} className="turn turn-text">
                {m.text}
              </p>
            ),
          )}
          {sending && (
            <>
              <UserTurn text={sending.text} photo={sending.photo} note={null} />
              <p className="turn turn-text turn-thinking" aria-live="polite">
                Thinking
                <span className="dots" aria-hidden>
                  <span>.</span>
                  <span>.</span>
                  <span>.</span>
                </span>
              </p>
            </>
          )}
        </div>
      </div>

      <div className="chat-dock">
        <div className="chat-ideas" aria-label={suggestions.length > 0 ? 'Follow-ups' : 'Ideas'}>
          {ideas.map((idea) => (
            <button
              key={idea}
              type="button"
              title={idea}
              disabled={!!sending}
              onClick={() => (props.unlocked ? send(idea) : setError('Enter the access code first.'))}
            >
              {idea}
            </button>
          ))}
        </div>
        <ChatBar
          unlocked={props.unlocked}
          photos={props.photos}
          text={text}
          setText={setText}
          chips={chips}
          setChips={setChips}
          photo={photo}
          onPickPhoto={pickPhoto}
          onClearPhoto={() => setPhoto(null)}
          target={target}
          onClearTarget={() => setTarget(null)}
          thumbs={thumbs}
          busy={!!sending}
          onSend={() => send(text)}
          onUnlock={unlock}
          inputRef={input}
        />
        {error && (
          <p className="error-text chat-error" role="alert">
            {error}
          </p>
        )}
        <p className="chat-spend">{spend}</p>
      </div>
      {viewing && (
        <Lightbox
          v={viewing}
          editing={target?.id === viewing.c.id}
          onEdit={(t) => {
            setViewing(null);
            selectTarget(t);
          }}
          onClose={closeViewer}
        />
      )}
    </div>
  );
}
