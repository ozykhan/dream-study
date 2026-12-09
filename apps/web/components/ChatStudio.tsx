'use client';

import Link from 'next/link';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { namedNote } from '@dream-study/contract/format';
import { formatSeconds, type ImageTool } from '@dream-study/contract/models';
import { IDEAS } from '@dream-study/contract/presets';
import { settingsChanges } from '@dream-study/contract/settings-reply';
import type { Mark } from '@dream-study/contract/marks';
import type {
  BoardSummary,
  ChatAlternative,
  ChatBoard,
  ChatDirection,
  ChatMarked,
  ChatMessageView,
  ChatResearch,
  ChatSent,
  ChatThread,
  ChatView,
  CreationView,
} from '@dream-study/contract/views';
import { refreshBudget, useBudget } from './BudgetPill';
import { References } from './References';
import { ChatBar, type Chips, type Photo } from './ChatBar';
import { CheckNote } from './CheckNote';
import { ModelPill } from './CreationCard';
import { Icon, type IconName } from './Icon';
import { isCutout, TOOL_LABEL, ToolButtons } from './ImageTools';
import { MarkEditor, MarksOverlay, type MarkImage } from './Marks';
import { PinToBoard } from './PinToBoard';
import { shapeOf } from './shape';
import { dragsFiles, imageIn, shrinkPhoto } from './shrinkPhoto';
import { ThreadRail } from './ThreadRail';
import { elapsedMs, isPending, usePolledCreation, useTicker } from './useCreation';

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

/** An idea that shows what a set of directions is: an open brief, which the agent answers with three routes on its own. */
const FIRST_BRIEF = 'A poster for a small tea brand, calm and premium';
/** How often the chat asks how a live turn is going, and when it stops asking (the server ends a lost turn by then). */
const TURN_POLL_MS = 800;
const TURN_GIVE_UP_MS = 6 * 60_000;

/** The visitor's message whose reply was still working when the thread loaded, to go on polling it. */
function workingTurn(messages: ReadonlyArray<ChatMessageView>): string | null {
  const last = messages[messages.length - 1];
  if (last?.role !== 'agent' || !last.working) return null;
  return [...messages].reverse().find((m) => m.role === 'user')?.id ?? null;
}

type Target = { id: string; subject: string; thumbUrl: string | null; image: MarkImage | null };

/** "6 s of about 16 s" while an image renders; "Choosing a model" before. */
function progressText(c: CreationView, elapsed: number): string {
  if (c.status === 'routing') return c.tool ? 'Starting' : c.source ? 'Checking the photo and choosing a model' : 'Choosing a model';
  const about = c.expectedSeconds ? Math.round((c.expectedSeconds[0] + c.expectedSeconds[1]) / 2) : null;
  // No-break spaces keep "16 s" on one line in the small placeholder.
  const so = `${Math.round(elapsed / 1000)}\u00a0s`;
  // fal can keep a render in its queue while the model starts (94 s once, against about 6 s of drawing).
  if (c.waiting) return `Waiting for the model to start, ${so}`;
  return about ? `${so} of about ${about}\u00a0s` : `${so} so far`;
}

/** The image of a turn, in its own shape: click to see it full size. Marks waiting to be sent show over it. */
function TurnImage({
  c,
  selected,
  hero,
  marks,
  onOpen,
}: {
  c: CreationView;
  selected: boolean;
  hero: boolean;
  marks: ChatMarked | null;
  onOpen: (c: CreationView) => void;
}) {
  const pending = isPending(c);
  const now = useTicker(pending);
  if (c.status === 'done' && c.image) {
    return (
      <button type="button" className="turn-img" style={shapeOf(c)} data-selected={selected || undefined} data-cutout={isCutout(c) || undefined} aria-label="Show full size" onClick={() => onOpen(c)}>
        {/* The latest image is shown large, so it gets the full file rather than the thumbnail. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={hero ? c.image.url : c.image.thumbUrl} alt={c.prompt} loading="lazy" />
        {marks && <MarksOverlay marks={marks.marks} width={marks.width} height={marks.height} />}
        {hero && (
          <span className="turn-img-hint" aria-hidden>
            <Icon name="expand" size={13} />
            Full size
          </span>
        )}
      </button>
    );
  }
  if (pending) {
    const elapsed = elapsedMs(c, now, 0);
    const hi = (c.expectedSeconds?.[1] ?? 30) * 1000;
    const progress = c.status === 'running' && !c.waiting ? Math.min(0.95, elapsed / hi) : 0.04;
    return (
      <div className="turn-img turn-waiting" style={shapeOf(c)} aria-live="polite">
        <span className="spinner" aria-hidden />
        <span>{progressText(c, elapsed)}</span>
        <span className="ccard-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(progress * 100)}>
          <span style={{ width: `${Math.round(progress * 100)}%` }} />
        </span>
      </div>
    );
  }
  return (
    <div className="turn-img turn-waiting turn-failed" style={shapeOf(c)}>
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

/** What the agent did before it answered, such as looking at an image: one small line each. */
function StepsNote({ steps }: { steps: ReadonlyArray<string> }) {
  return (
    <>
      {steps.map((s) => (
        <p key={s} className="turn-research">
          <Icon name="image" size={12} />
          <span>{s}</span>
        </p>
      ))}
    </>
  );
}

/** What a turn still working does now ("Checking the fox image"), with the thinking dots. */
function WorkingLine({ text }: { text: string }) {
  return (
    <p className="turn-thinking" aria-live="polite">
      {text}
      <span className="dots" aria-hidden>
        <span>.</span>
        <span>.</span>
        <span>.</span>
      </span>
    </p>
  );
}

/** A question from the agent, with its answers to tap while it is the latest message. */
function AskTurn({ m, busy, onAnswer }: { m: ChatMessageView; busy: boolean; onAnswer: (text: string) => void }) {
  return (
    <div className="turn turn-text turn-ask">
      <p>{m.text}</p>
      {m.options && m.options.length > 0 && (
        <div className="ask-options" aria-label="Answers">
          {m.options.map((o) => (
            <button key={o} type="button" disabled={busy} onClick={() => onAnswer(o)}>
              {o}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

/** An image turn: the image, the model and time, why routing picked it, and the prompt it sent. */
function ImageTurn(props: {
  m: ChatMessageView;
  initial: CreationView;
  /** The latest image of the thread, shown large. */
  hero: boolean;
  selected: boolean;
  /** The marks drawn on this image for the next message, if any. */
  marks: ChatMarked | null;
  onSelect?: (t: Target) => void;
  onMark?: (t: Target) => void;
  onOpen: (v: Viewing) => void;
  alternative: ChatAlternative | null;
  onAlternative?: (a: ChatAlternative) => void;
  /** Sends the fix of what the check found as the next message. */
  onFix?: (c: CreationView) => void;
  /** Runs Upscale 2x or Cut out on the image, as the next message. */
  onTool?: (c: CreationView, tool: ImageTool) => void;
  busy?: boolean;
}) {
  const onSettled = useCallback(() => refreshBudget(), []);
  const { creation } = usePolledCreation(props.initial, onSettled);
  const c = creation ?? props.initial;
  const subject = props.m.subject ?? 'image';
  const done = c.status === 'done' && !!c.image;
  const target: Target = { id: c.id, subject, thumbUrl: c.image?.thumbUrl ?? null, image: c.image ? { url: c.image.url, width: c.image.width, height: c.image.height } : null };
  const pick = done && c.mine && props.onSelect ? () => props.onSelect!(target) : undefined;
  const mark = done && c.mine && props.onMark ? () => props.onMark!(target) : undefined;
  return (
    <div className={props.hero ? 'turn turn-agent turn-hero' : 'turn turn-agent'}>
      <div className="turn-row">
        <TurnImage c={c} selected={props.selected} hero={props.hero} marks={props.marks} onOpen={(full) => props.onOpen({ c: full, target: pick ? target : null })} />
        <div className="turn-info">
          {props.m.research && <ResearchNote r={props.m.research} />}
          {props.m.steps && <StepsNote steps={props.m.steps} />}
          {props.m.working && <WorkingLine text={props.m.working} />}
          {props.m.text && <p className="turn-say">{props.m.text}</p>}
          {/* The agent's own check is in its reply; one by the critic (the agent couldn't look) shows here. */}
          {c.check?.by === 'critic' && <CheckNote c={c} busy={props.busy} onFix={props.onFix && c.mine ? () => props.onFix!(c) : undefined} />}
          <div className="turn-facts">
            <ModelPill c={c} />
            {done && c.renderMs != null && <span className="turn-numbers">{formatSeconds(c.renderMs)}</span>}
            {/* An upscale says its new size; a cut-out that it is a PNG. */}
            {done && c.tool && c.image && (
              <span className="turn-numbers">
                {c.tool.kind === 'upscale' ? `${c.tool.fromWidth}×${c.tool.fromHeight} → ${c.image.width}×${c.image.height}` : `PNG, ${c.image.width}×${c.image.height}`}
              </span>
            )}
            {pick && (
              <button type="button" className="turn-open turn-edit" aria-pressed={props.selected} title="Make your next message a change to this image" onClick={pick}>
                <Icon name="pencil" size={12} />
                {props.selected ? 'Editing' : 'Edit'}
              </button>
            )}
            {mark && (
              <button type="button" className="turn-open turn-edit" title="Mark the part of this image to change" onClick={mark}>
                <Icon name="brush" size={12} />
                Mark
              </button>
            )}
            {done && props.onTool && <ToolButtons c={c} variant="turn" busy={props.busy} onRun={(t) => props.onTool!(c, t)} />}
            {done && (
              <Link href={`/creations/${c.id}`} className="turn-open" title="Open the creation page">
                Open
                <Icon name="open" size={12} />
              </Link>
            )}
          </div>
          <References refs={c.references} />
          {c.routeReason && <span className="turn-why">{c.routeReason}.</span>}
          {namedNote(c.named) && <span className="turn-why turn-named">{namedNote(c.named)}</span>}
          {(c.status === 'failed' || c.status === 'blocked') && c.error && <span className="turn-why turn-error">{c.error}</span>}
          {c.finalPrompt && (
            <details className="turn-prompt">
              <summary>
                <Icon name="chevronRight" size={11} strokeWidth={2} />
                Prompt sent
              </summary>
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

/**
 * One image of a set: its image in its own shape, its name and idea, and the button to go with it.
 * A route of a brief is followed by the thread from then on; a take of a change becomes the image
 * later changes apply to.
 */
function RouteCard(props: {
  d: ChatDirection;
  n: number;
  /** The set is takes of one change, not routes of a brief. */
  take: boolean;
  selected: boolean;
  marks: ChatMarked | null;
  busy: boolean;
  onOpen: (v: Viewing) => void;
  onGo: (d: ChatDirection) => void;
  onFix: (d: ChatDirection, c: CreationView) => void;
}) {
  const { d } = props;
  const onSettled = useCallback(() => refreshBudget(), []);
  const { creation } = usePolledCreation(d.creation, onSettled);
  const c = creation ?? d.creation;
  const done = c.status === 'done' && !!c.image;
  const target: Target = { id: c.id, subject: d.name, thumbUrl: c.image?.thumbUrl ?? null, image: c.image ? { url: c.image.url, width: c.image.width, height: c.image.height } : null };
  return (
    <article className="route" data-picked={d.picked || undefined}>
      <TurnImage c={c} selected={props.selected} hero={false} marks={props.marks} onOpen={(full) => props.onOpen({ c: full, target: done && c.mine ? target : null })} />
      <div className="route-body">
        <span className="route-n">
          {props.take ? 'Take' : 'Route'} {props.n}
          {d.recommended && <span className="route-rec">Recommended</span>}
        </span>
        <h3 className="route-name">{d.name}</h3>
        {d.idea && <p className="route-idea">{d.idea}</p>}
        {d.recommended && d.why && <p className="route-rec-why">{d.why}</p>}
        {d.spec && (
          <dl className="route-spec">
            {d.spec.palette.length > 0 && (
              <div className="route-spec-row">
                <dt>Palette</dt>
                <dd className="route-swatches">
                  {d.spec.palette.map((hex) => (
                    <span key={hex} className="route-swatch" style={{ background: hex }} title={hex} aria-label={hex} role="img" />
                  ))}
                </dd>
              </div>
            )}
            {(
              [
                ['Light', d.spec.light],
                ['Layout', d.spec.composition],
                ['Type', d.spec.type],
              ] as const
            ).map(([label, value]) =>
              value ? (
                <div key={label} className="route-spec-row">
                  <dt>{label}</dt>
                  <dd>{value}</dd>
                </div>
              ) : null,
            )}
          </dl>
        )}
        <div className="turn-facts">
          <ModelPill c={c} />
          {done && c.renderMs != null && <span className="turn-numbers">{formatSeconds(c.renderMs)}</span>}
        </div>
        <CheckNote c={c} set busy={props.busy} onFix={c.mine ? () => props.onFix(d, c) : undefined} />
        {namedNote(c.named) && <span className="turn-why turn-named">{namedNote(c.named)}</span>}
        {(c.status === 'failed' || c.status === 'blocked') && c.error && <span className="turn-why turn-error">{c.error}</span>}
        {c.finalPrompt && (
          <details className="turn-prompt">
            <summary>
              <Icon name="chevronRight" size={11} strokeWidth={2} />
              Prompt sent
            </summary>
            <p>
              {c.finalPrompt}
              {c.routeReason && <span className="route-why">{c.routeReason}.</span>}
            </p>
          </details>
        )}
        {done &&
          c.mine &&
          (d.picked ? (
            <span className="route-chosen">
              <Icon name="check" size={13} strokeWidth={2.4} />
              {props.take ? 'Using this take' : 'Following this route'}
            </span>
          ) : (
            <button
              type="button"
              className="route-go"
              disabled={props.busy}
              title={props.take ? 'Later changes in this thread will apply to this take' : 'New images in this thread will follow this route'}
              onClick={() => props.onGo(d)}
            >
              Go with this
            </button>
          ))}
      </div>
    </article>
  );
}

/** A set of directions: what the agent said about them, then the routes side by side. */
function RoutesTurn(props: {
  m: ChatMessageView;
  routes: ReadonlyArray<ChatDirection>;
  targetId: string | null;
  marks: ChatMarked | null;
  busy: boolean;
  onOpen: (v: Viewing) => void;
  onGo: (d: ChatDirection) => void;
  onFix: (d: ChatDirection, c: CreationView) => void;
}) {
  return (
    <div className="turn turn-agent turn-set">
      {props.m.research && <ResearchNote r={props.m.research} />}
      {props.m.steps && <StepsNote steps={props.m.steps} />}
      {props.m.text && <p className="turn-say">{props.m.text}</p>}
      <div className="route-grid" style={{ '--n': props.routes.length } as React.CSSProperties} data-chosen={props.routes.some((d) => d.picked) || undefined}>
        {props.routes.map((d, i) => (
          <RouteCard
            key={d.creation.id}
            d={d}
            n={i + 1}
            take={!!props.m.takes}
            selected={props.targetId === d.creation.id}
            marks={props.targetId === d.creation.id ? props.marks : null}
            busy={props.busy}
            onOpen={props.onOpen}
            onGo={props.onGo}
            onFix={props.onFix}
          />
        ))}
      </div>
      {/* Every route of a set is drawn from the same references: shown once. */}
      {!props.m.takes && <References refs={props.routes[0]?.creation.references} label={props.routes.length > 1 ? 'Each drawn from' : 'Drawn from'} />}
    </div>
  );
}

/** The image a message marked, small and in its own shape, with the marks over it. */
function MarkedThumb({ m }: { m: ChatMarked }) {
  return (
    <span className="bubble-marked" style={{ '--r': (m.width / m.height).toFixed(4) } as React.CSSProperties}>
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={m.image.thumbUrl} alt="The image with the marked area" />
      <MarksOverlay marks={m.marks} width={m.width} height={m.height} />
    </span>
  );
}

function UserTurn({ text, photo, note, marked }: { text: string; photo: string | null; note: string | null; marked: ChatMarked | null }) {
  return (
    <div className="turn turn-user">
      <div className={text.length <= 40 && !photo && !marked ? 'bubble bubble-compact' : 'bubble'}>
        {marked ? (
          <MarkedThumb m={marked} />
        ) : (
          photo && (
            // eslint-disable-next-line @next/next/no-img-element
            <img className="bubble-photo" src={photo} alt="The photo sent with this message" />
          )
        )}
        {text}
      </div>
      {note && <span className="bubble-note">{note}</span>}
    </div>
  );
}

/** A reply that only changed the chips, as pills: "Style [Realistic]  Aspect [16:9]". */
function SettingsTurn({ text }: { text: string }) {
  const changes = settingsChanges(text);
  if (!changes) return <p className="turn turn-text">{text}</p>;
  return (
    <div className="turn turn-settings" aria-label={text}>
      {changes.map((ch) => (
        <span key={ch.label} className="state-pill">
          {ch.label}
          <span className="state-chip">{ch.value}</span>
        </span>
      ))}
    </div>
  );
}

/** A small icon that says what a follow-up does. */
function ideaIcon(idea: string): IconName {
  if (/\b\d{1,2}:\d{1,2}\b|square|portrait|landscape|wide/i.test(idea)) return 'square';
  if (/night|day|dusk|dawn|sunset|sunrise|evening|morning|dark|light/i.test(idea)) return 'contrast';
  return 'wand';
}

type Viewing = { c: CreationView; target: Target | null };

/** An image full size over the page, with Edit (when it can be changed) and the creation page. */
function Lightbox({
  v,
  editing,
  busy,
  onEdit,
  onMark,
  onTool,
  onClose,
}: {
  v: Viewing;
  editing: boolean;
  busy: boolean;
  onEdit: (t: Target) => void;
  onMark: (t: Target) => void;
  onTool: (c: CreationView, tool: ImageTool) => void;
  onClose: () => void;
}) {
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
      <figure className="lightbox-figure" style={shapeOf(c)} data-cutout={isCutout(c) || undefined} onClick={(e) => e.stopPropagation()}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={c.image.url} alt={c.prompt} width={c.image.width} height={c.image.height} />
        <figcaption className="lightbox-bar">
          <span className="lightbox-facts">
            <ModelPill c={c} />
            <span className="turn-numbers">
              {c.image.width} × {c.image.height}
              {c.renderMs != null && ` · ${formatSeconds(c.renderMs)}`}
            </span>
          </span>
          <span className="lightbox-actions">
            {v.target && (
              <button type="button" className="btn btn-sm btn-primary" onClick={() => onEdit(v.target!)}>
                <Icon name="pencil" size={14} />
                {editing ? 'Editing this image' : 'Edit this image'}
              </button>
            )}
            {v.target?.image && (
              <button type="button" className="btn btn-sm" onClick={() => onMark(v.target!)}>
                <Icon name="brush" size={14} />
                Mark an area
              </button>
            )}
            <ToolButtons c={c} variant="btn" busy={busy} onRun={(t) => onTool(c, t)} />
            {c.mine && <PinToBoard creationId={c.id} />}
            <a className="btn btn-sm" href={`${c.image.url}?download=1`} title={isCutout(c) ? 'Download the PNG, with its transparent background' : 'Download the image'}>
              <Icon name="download" size={14} />
              {isCutout(c) ? 'PNG' : 'Download'}
            </a>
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
  /** Photo input is on (the server has a fal key). */
  photos: boolean;
  thumbs: string[];
  chat: ChatView;
  /** The visitor's threads for the list beside the chat. */
  threads: ReadonlyArray<ChatThread>;
  /** The visitor's moodboards, for the board chip. */
  boards: ReadonlyArray<BoardSummary>;
  initial: { text: string; chips: Chips };
}) {
  const thread = props.chat.thread ?? null;
  const [board, setBoard] = useState<ChatBoard | null>(props.chat.board ?? null);
  const [threads, setThreads] = useState<ReadonlyArray<ChatThread>>(props.threads);
  const [messages, setMessages] = useState<ReadonlyArray<ChatMessageView>>(props.chat.messages);
  const [suggestions, setSuggestions] = useState<ReadonlyArray<string>>(props.chat.suggestions);
  const [chips, setChips] = useState<Chips>(props.initial.chips);
  const [text, setText] = useState(props.initial.text);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [target, setTarget] = useState<Target | null>(null);
  // Marks on the picked image or the photo, and whether the editor is open.
  const [marks, setMarks] = useState<Mark[] | null>(null);
  const [marking, setMarking] = useState(false);
  const [sending, setSending] = useState<{ text: string; photo: string | null; marked: ChatMarked | null } | null>(null);
  // The visitor's message whose reply is still working (a live send), polled until it ends.
  const [turn, setTurn] = useState<string | null>(() => workingTurn(props.chat.messages));
  const busy = !!sending || turn !== null;
  const [error, setError] = useState('');
  const [viewing, setViewing] = useState<Viewing | null>(null);
  const closeViewer = useCallback(() => setViewing(null), []);
  const thumbs = useMemo(() => new Set(props.thumbs), [props.thumbs]);
  const scroller = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const budget = useBudget();
  // The image the marks go on: the attached photo, else the picked image.
  const markable: MarkImage | null = photo ? { url: photo.url, width: photo.width, height: photo.height } : (target?.image ?? null);
  const markedNow: ChatMarked | null =
    marks && markable ? { image: { url: markable.url, thumbUrl: photo ? photo.url : (target?.thumbUrl ?? markable.url) }, width: markable.width, height: markable.height, marks } : null;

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
  // A live turn: polled until it stops working, its messages put in place each time (the image as
  // it renders, each step, then the reply, and a fix as its own message).
  useEffect(() => {
    if (!turn) return;
    let stopped = false;
    const giveUpAt = Date.now() + TURN_GIVE_UP_MS;
    const lost = () => {
      setError('Lost track of the reply. Reload the page to see it.');
      setTurn(null);
    };
    const poll = async () => {
      let misses = 0;
      while (!stopped) {
        await new Promise((r) => setTimeout(r, TURN_POLL_MS));
        if (stopped) return;
        const j = await fetch(`/api/chat/turn?id=${encodeURIComponent(turn)}`)
          .then((res) => (res.ok ? (res.json() as Promise<ChatSent>) : null))
          .catch(() => null);
        if (stopped) return;
        if (!j) {
          misses += 1;
          if (misses >= 5 || Date.now() > giveUpAt) return lost();
          continue;
        }
        misses = 0;
        setMessages((list) => {
          const at = list.findIndex((m) => m.id === j.user.id);
          return at < 0 ? list : [...list.slice(0, at), j.user, ...(j.earlier ?? []), j.agent];
        });
        if (!j.working) {
          setSuggestions(j.suggestions);
          setChips({ styleId: j.chips.styleId, aspect: j.chips.aspect as Chips['aspect'], model: j.chips.model });
          refreshBudget();
          setTurn(null);
          return;
        }
        if (Date.now() > giveUpAt) return lost();
      }
    };
    void poll();
    return () => {
      stopped = true;
    };
  }, [turn]);

  async function pickPhoto(picked: File | null) {
    setError('');
    if (!picked) return;
    // A pasted image is often a big PNG (a photo copied from Photos comes as tens of MB) or a type
    // the server can't read (TIFF, HEIC): it becomes a JPEG it takes, like a big photo does on send.
    const file = await shrinkPhoto(picked);
    if (file.size > MAX_PHOTO_BYTES) return setError('Keep the photo under 8 MB.');
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      // The edit keeps the photo's shape unless the message names a ratio, so the aspect chip stays as it is for the next new image.
      setPhoto({ file, url, width: img.naturalWidth, height: img.naturalHeight });
      setMarks(null);
      input.current?.focus();
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setError("That file couldn't be read as an image. Use a JPEG, PNG or WebP.");
    };
    img.src = url;
  }

  // A photo pasted anywhere on Create (not into another field) or dropped on it is attached like
  // one picked with +. Without this, a dropped file would open in the tab and leave the page.
  const onPaste = useEffectEvent((e: ClipboardEvent) => {
    const at = e.target instanceof HTMLElement ? e.target : null;
    const field = at?.closest('input, textarea, select, [contenteditable]');
    if (marking || (field && field !== input.current)) return;
    const file = imageIn(e.clipboardData, 'paste');
    if (!file) return;
    e.preventDefault();
    if (!props.photos) return setError('Photo edits are off on this server.');
    void pickPhoto(file);
  });
  const onDragOver = useEffectEvent((e: DragEvent) => {
    if (!dragsFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = marking ? 'none' : 'copy';
  });
  const onDrop = useEffectEvent((e: DragEvent) => {
    if (!dragsFiles(e.dataTransfer)) return;
    e.preventDefault();
    if (marking) return;
    if (!props.photos) return setError('Photo edits are off on this server.');
    const file = imageIn(e.dataTransfer, 'drop');
    if (!file) return setError('Drop a photo: a JPEG, PNG or WebP.');
    void pickPhoto(file);
  });
  useEffect(() => {
    const paste = (e: ClipboardEvent) => onPaste(e);
    const over = (e: DragEvent) => onDragOver(e);
    const drop = (e: DragEvent) => onDrop(e);
    document.addEventListener('paste', paste);
    document.addEventListener('dragover', over);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('paste', paste);
      document.removeEventListener('dragover', over);
      document.removeEventListener('drop', drop);
    };
  }, []);

  async function send(raw: string, opts: { action?: 'create' | 'edit'; targetId?: string | null; pick?: string; tool?: ImageTool } = {}) {
    const message = raw.trim();
    if (busy) return;
    if (!message) return setError('Write a message first.');
    setError('');
    // A tool runs on the image it was tapped on, and leaves what is in the bar as it is.
    const aside = !!opts.tool;
    // Going with a route is about that route alone: no photo, picked image or marks go with it.
    const usedPhoto = opts.pick || aside ? null : photo;
    const targetId = opts.pick ? null : opts.targetId !== undefined ? opts.targetId : (target?.id ?? null);
    // Marks go with the image they were drawn on: the photo, or the picked image when the message is about it.
    const withMarks = opts.targetId === undefined && !opts.pick ? markedNow : null;
    setSending({ text: message, photo: usedPhoto?.url ?? null, marked: withMarks });
    if (!aside) setText('');
    try {
      const fields: Record<string, string> = { text: message, styleId: chips.styleId, aspect: chips.aspect, model: chips.model };
      if (targetId && !usedPhoto) fields.targetId = targetId;
      if (opts.action) fields.action = opts.action;
      if (opts.pick) fields.pick = opts.pick;
      if (opts.tool) fields.tool = opts.tool;
      if (thread != null) fields.thread = String(thread);
      let init: RequestInit;
      if (usedPhoto) {
        const form = new FormData();
        form.set('image', await shrinkPhoto(usedPhoto.file), 'photo.jpg');
        for (const [k, v] of Object.entries(fields)) form.set(k, v);
        if (withMarks) form.set('marks', JSON.stringify(withMarks.marks));
        // The reply comes back working, and the chat shows each step as the turn takes it.
        form.set('live', '1');
        init = { method: 'POST', body: form };
      } else {
        const body = { ...fields, live: true, ...(withMarks ? { marks: withMarks.marks } : {}) };
        init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
      }
      const res = await fetch('/api/chat', init);
      const j = (await res.json().catch(() => null)) as (ChatSent & { message?: string }) | null;
      if (!res.ok || !j) {
        setError(j?.message ?? 'Something went wrong. Try again.');
        if (!opts.action && !opts.pick && !aside) setText(message);
        return;
      }
      // After a pick, the route it names is the one the thread follows; a take replaces only the take picked before it.
      setMessages((list) => {
        const take = !!list.find((m) => m.directions?.some((d) => d.creation.id === opts.pick))?.takes;
        return [
          ...(opts.pick
            ? list.map((m) => (m.directions && !!m.takes === take ? { ...m, directions: m.directions.map((d) => ({ ...d, picked: d.creation.id === opts.pick })) } : m))
            : list),
          j.user,
          // The agent's earlier messages of this turn, such as the image it fixed, then its last one.
          ...(j.earlier ?? []),
          j.agent,
        ];
      });
      // This thread moves to the top of the list, or joins it with its first message as the title.
      const sentTo = j.thread ?? thread;
      if (sentTo != null) {
        setThreads((list) => [
          { id: sentTo, title: list.find((t) => t.id === sentTo)?.title ?? message.slice(0, 80), updatedAt: new Date().toISOString() },
          ...list.filter((t) => t.id !== sentTo),
        ]);
      }
      setSuggestions(j.suggestions);
      setChips({ styleId: j.chips.styleId, aspect: j.chips.aspect as Chips['aspect'], model: j.chips.model });
      if (j.working) setTurn(j.user.id);
      if (!aside) {
        setPhoto(null);
        setTarget(null);
        setMarks(null);
      }
      refreshBudget();
    } catch {
      setError('Could not reach the server. Try again.');
      if (!opts.action && !opts.pick && !aside) setText(message);
    } finally {
      setSending(null);
    }
  }

  /** Links a moodboard to this thread, or none. */
  async function pickBoard(boardId: string | null) {
    setError('');
    try {
      const res = await fetch('/api/chat/board', {
        method: 'PUT',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ boardId, thread: thread != null ? String(thread) : null }),
      });
      const j = (await res.json().catch(() => null)) as { board?: ChatBoard | null; message?: string } | null;
      if (!res.ok || !j) return setError(j?.message ?? 'Could not change the board.');
      setBoard(j.board ?? null);
    } catch {
      setError('Could not reach the server. Try again.');
    }
  }

  const selectTarget = (t: Target) => {
    setTarget((cur) => (cur?.id === t.id ? null : t));
    setMarks(null);
    input.current?.focus();
  };

  /** Opens the mark editor on an image of the thread, which becomes the one the next message changes. */
  const markTarget = (t: Target) => {
    if (target?.id !== t.id || photo) setMarks(null);
    setPhoto(null);
    setTarget(t);
    setMarking(true);
  };


  /** Upscale 2x or Cut out on an image of the thread: the image it makes is the reply, with no agent call. */
  const runTool = (c: CreationView, tool: ImageTool) => {
    setViewing(null);
    void send(TOOL_LABEL[tool], { tool, targetId: c.id });
  };

  const lastAgent = [...messages].reverse().find((m) => m.role === 'agent');
  // Before the first message, one of the ideas is an open brief, which comes back as routes.
  const ideas = suggestions.length > 0 ? suggestions : [FIRST_BRIEF, ...IDEAS.slice(0, 2)];
  // The route the thread follows, if the visitor went with one.
  const route = messages.flatMap((m) => (m.takes ? [] : (m.directions ?? []))).find((d) => d.picked) ?? null;
  // A question from the agent waits for its answer: its own taps take the place of the idea chips.
  const lastMessage = messages[messages.length - 1];
  const asking = lastMessage?.role === 'agent' && !!lastMessage.options && lastMessage.options.length > 0;
  const edit = !!photo || !!target;
  const left = edit && photo ? budget?.photos?.leftUsd : budget?.leftUsd;
  const heroId = [...messages].reverse().find((m) => m.role === 'agent' && m.creation)?.id;
  // What is left today, in the bar's options panel on phones. The top bar's chip says it on wide
  // screens; narrow ones have no room for it there.
  const spend =
    left != null ? (
      <>
        <span className="cost">${left.toFixed(2)}</span> left today{edit && photo ? ' for photo edits' : ''}
      </>
    ) : null;
  const ideasRow = (
    <div className="chat-ideas" aria-label={suggestions.length > 0 ? 'Follow-ups' : 'Ideas'}>
      {ideas.map((idea) => (
        <button key={idea} type="button" title={idea} disabled={busy} onClick={() => send(idea)}>
          <Icon name={ideaIcon(idea)} size={14} />
          <span>{idea}</span>
        </button>
      ))}
    </div>
  );

  return (
    <div className="chat">
      <ThreadRail threads={threads} current={thread} />
      <div className="chat-main">
        <div className="chat-scroll" ref={scroller}>
          <div className="chat-thread">
            {messages.length === 0 && !sending && (
              <div className="chat-intro">
                <h1 className="serif-title">What should we make?</h1>
                <p>
                  Describe an image, or give a brief: when it could go several ways, you get three routes side by side to go with one. Ask for a change to any image, or
                  attach a photo with + (or paste one), and ask for a few takes to compare. Each image goes to the model that suits it, and shows why and how long it took.
                </p>
              </div>
            )}
            {messages.map((m) =>
              m.role === 'user' ? (
                <UserTurn key={m.id} text={m.text} photo={m.photo?.thumbUrl ?? null} note={m.note} marked={m.marked ?? null} />
              ) : m.directions && m.directions.length > 0 ? (
                <RoutesTurn
                  key={m.id}
                  m={m}
                  routes={m.directions}
                  targetId={target?.id ?? null}
                  marks={!photo ? markedNow : null}
                  busy={busy}
                  onOpen={setViewing}
                  onGo={(d) => send(`Go with "${d.name}"`, { pick: d.creation.id })}
                  onFix={(d, c) => send(`Fix "${d.name}": ${c.check?.flaw ?? 'what is wrong'}`, { action: 'edit', targetId: c.id })}
                />
              ) : m.creation ? (
                <ImageTurn
                  key={m.id}
                  m={m}
                  initial={m.creation}
                  hero={m.id === heroId}
                  selected={target?.id === m.creation.id}
                  marks={!photo && target?.id === m.creation.id ? markedNow : null}
                  onSelect={selectTarget}
                  onMark={markTarget}
                  onOpen={setViewing}
                  alternative={m.id === lastAgent?.id ? m.alternative : null}
                  onAlternative={(a) => send(a.text, { action: a.action, targetId: a.targetId })}
                  onFix={(c) => send(`Fix it: ${c.check?.flaw ?? 'what is wrong'}`, { action: 'edit', targetId: c.id })}
                  onTool={runTool}
                  busy={busy}
                />
              ) : m.action === 'settings' ? (
                <SettingsTurn key={m.id} text={m.text} />
              ) : m.options && m.options.length > 0 ? (
                <AskTurn key={m.id} m={m.id === lastMessage?.id ? m : { ...m, options: null }} busy={busy} onAnswer={(o) => send(o)} />
              ) : m.research || m.steps || m.working ? (
                <div key={m.id} className="turn turn-text">
                  {m.research && <ResearchNote r={m.research} />}
                  {m.steps && <StepsNote steps={m.steps} />}
                  {m.working ? <WorkingLine text={m.working} /> : <p>{m.text}</p>}
                </div>
              ) : (
                <p key={m.id} className="turn turn-text">
                  {m.text}
                </p>
              ),
            )}
            {sending ? (
              <>
                <UserTurn text={sending.text} photo={sending.photo} note={null} marked={sending.marked} />
                <p className="turn turn-text turn-thinking" aria-live="polite">
                  Thinking
                  <span className="dots" aria-hidden>
                    <span>.</span>
                    <span>.</span>
                    <span>.</span>
                  </span>
                </p>
              </>
            ) : asking || turn ? null : (
              ideasRow
            )}
          </div>
        </div>

        <div className="chat-dock">
          <ChatBar
            photos={props.photos}
            text={text}
            setText={setText}
            chips={chips}
            setChips={setChips}
            photo={photo}
            onPickPhoto={pickPhoto}
            onClearPhoto={() => {
              setPhoto(null);
              setMarks(null);
            }}
            target={target}
            onClearTarget={() => {
              setTarget(null);
              setMarks(null);
            }}
            marked={markedNow}
            onMark={markable ? () => setMarking(true) : undefined}
            onClearMarks={() => setMarks(null)}
            thumbs={thumbs}
            busy={busy}
            onSend={() => send(text)}
            inputRef={input}
            spend={spend}
            board={board}
            boards={props.boards}
            onBoard={pickBoard}
            route={route?.name ?? null}
          />
          {error && (
            <p className="error-text chat-error" role="alert">
              {error}
            </p>
          )}
          <p className="chat-spend">Enter to send</p>
        </div>
      </div>
      {viewing && (
        <Lightbox
          v={viewing}
          editing={target?.id === viewing.c.id}
          busy={busy}
          onTool={runTool}
          onEdit={(t) => {
            setViewing(null);
            selectTarget(t);
          }}
          onMark={(t) => {
            setViewing(null);
            markTarget(t);
          }}
          onClose={closeViewer}
        />
      )}
      {marking && markable && (
        <MarkEditor
          image={markable}
          subject={photo ? 'photo' : (target?.subject ?? 'image')}
          initial={marks}
          onDone={(m) => {
            setMarks(m);
            setMarking(false);
            input.current?.focus();
          }}
          onCancel={() => {
            setMarking(false);
            input.current?.focus();
          }}
        />
      )}
    </div>
  );
}
