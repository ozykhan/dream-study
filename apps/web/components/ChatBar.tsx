'use client';

import Link from 'next/link';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { ASPECTS, type AspectId } from '@dream-study/contract/aspect';
import { formatUsd, IMAGE_MODELS } from '@dream-study/contract/models';
import { STYLES } from '@dream-study/contract/styles';
import type { BoardSummary, ChatBoard, ChatMarked } from '@dream-study/contract/views';
import { Icon } from './Icon';
import { MarksOverlay } from './Marks';

export type Choice = 'auto' | 'fast' | 'best';
export type Chips = { styleId: string; aspect: AspectId; model: Choice };
export type Photo = { file: File; url: string; width: number; height: number };

const fast = IMAGE_MODELS['flux-2-dev'];
const best = IMAGE_MODELS['gpt-image-2'];

/** The styles shown before "more styles". */
const FIRST_STYLES = 8;

export const MODEL_OPTIONS: Array<{ id: Choice; label: string; chip: string; hint: string }> = [
  { id: 'auto', label: 'Auto', chip: 'Auto model', hint: `Routing picks: ${fast.label} for most images, ${best.label} for fiddly objects or groups` },
  { id: 'fast', label: 'Fast', chip: 'Fast', hint: `Always ${fast.label}, about ${fast.measuredSeconds[0]} to ${fast.measuredSeconds[1]} s, ${formatUsd(fast.pricePerImageUsd)}` },
  { id: 'best', label: 'Best', chip: 'Best', hint: `Always ${best.label}, about ${best.measuredSeconds[0]} to ${best.measuredSeconds[1]} s, ${formatUsd(best.pricePerImageUsd)}` },
];

function RatioIcon({ w, h, size = 14 }: { w: number; h: number; size?: number }) {
  const scale = size / Math.max(w, h);
  return <span className="ratio-shape" style={{ width: Math.round(w * scale), height: Math.round(h * scale) }} aria-hidden />;
}

function StyleThumb({ id, thumbs, className }: { id: string; thumbs: Set<string>; className?: string }) {
  const style = STYLES.find((s) => s.id === id) ?? STYLES[0];
  return thumbs.has(style.id) ? (
    // eslint-disable-next-line @next/next/no-img-element
    <img className={className} src={`/styles/${style.id}.webp`} alt="" loading="lazy" />
  ) : (
    <span className={className} style={{ background: style.swatch }} aria-hidden />
  );
}

type Menu = 'style' | 'aspect' | 'model' | 'board' | null;

/**
 * The chat bar: the text input on top, and under it + (attach a photo), the Style, Aspect and
 * Model chips and Send. On phones the three chips fold into one "Style · ratio" chip that opens
 * them in a panel inside the bar, with what is left today under them.
 */
export function ChatBar(props: {
  photos: boolean;
  text: string;
  setText: (t: string) => void;
  chips: Chips;
  setChips: (c: Chips) => void;
  photo: Photo | null;
  onPickPhoto: (file: File | null) => void;
  onClearPhoto: () => void;
  target: { id: string; subject: string; thumbUrl: string | null } | null;
  onClearTarget: () => void;
  /** Marks drawn on the photo or the picked image: the next message changes only there. */
  marked?: ChatMarked | null;
  /** Opens the mark editor; missing when there is nothing to mark. */
  onMark?: () => void;
  onClearMarks?: () => void;
  thumbs: Set<string>;
  busy: boolean;
  onSend: () => void;
  inputRef: React.RefObject<HTMLTextAreaElement | null>;
  /** What is left today, shown inside the options panel on phones. */
  spend?: ReactNode;
  /** The moodboard this thread uses, the visitor's boards to pick from, and how to change it. */
  board?: ChatBoard | null;
  boards?: ReadonlyArray<BoardSummary>;
  onBoard?: (boardId: string | null) => void;
  /** The Directions switch: the next message is explored as three routes, or with a photo or a picked image, made as three takes. No `onRoutes` while an area is marked. */
  routes?: boolean;
  onRoutes?: (on: boolean) => void;
  /** A photo or a picked image goes with the message, so the switch means takes of the change. */
  takes?: boolean;
  /** The route the thread follows, by name. */
  route?: string | null;
}) {
  const [menu, setMenu] = useState<Menu>(null);
  const [options, setOptions] = useState(false);
  const [anchor, setAnchor] = useState(0);
  const [moreStyles, setMoreStyles] = useState(() => STYLES.findIndex((s) => s.id === props.chips.styleId) >= FIRST_STYLES);
  const box = useRef<HTMLFormElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  // Close menus on a click outside or Escape.
  useEffect(() => {
    if (!menu) return;
    const away = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setMenu(null);
    };
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setMenu(null);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [menu]);

  const toggle = (which: Exclude<Menu, null>) => (e: React.MouseEvent<HTMLButtonElement>) => {
    if (menu === which) return setMenu(null);
    const b = e.currentTarget.getBoundingClientRect();
    const f = box.current!.getBoundingClientRect();
    setAnchor(Math.max(0, b.left - f.left));
    setMenu(which);
  };

  const style = STYLES.find((s) => s.id === props.chips.styleId) ?? STYLES[0];
  const aspect = ASPECTS.find((a) => a.id === props.chips.aspect) ?? ASPECTS[0];
  const model = MODEL_OPTIONS.find((m) => m.id === props.chips.model) ?? MODEL_OPTIONS[0];
  const set = (patch: Partial<Chips>) => props.setChips({ ...props.chips, ...patch });
  const placeholder = props.marked
    ? 'Say what to do in the marked area'
    : props.photo
    ? props.routes
      ? 'Say what to change in the photo: you get three takes'
      : 'Say what to change in the photo'
    : props.target
      ? props.routes
        ? `Say what to change in the ${props.target.subject}: you get three takes`
        : `Say what to change in the ${props.target.subject}`
      : props.routes
        ? props.route
          ? `Say what to show: you get three frames of ${props.route}`
          : 'Give the brief: you get three routes to choose from'
        : 'Describe an image, or ask for a change to the last one';
  // The input grows with its text (or a longer placeholder), up to about six lines.
  useLayoutEffect(() => {
    const el = props.inputRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 160)}px`;
  }, [props.text, placeholder, props.inputRef]);

  const shown = moreStyles ? STYLES : STYLES.slice(0, FIRST_STYLES);
  // The image the next message changes, small in the control row: the attached photo, or the picked image.
  const ref = props.photo
    ? { url: props.photo.url, title: 'Your photo: the next message changes it' }
    : props.target?.thumbUrl
      ? { url: props.target.thumbUrl, title: `The ${props.target.subject}: the next message changes it` }
      : null;
  const menuLeft = (width: number) => ({ left: Math.max(0, Math.min(anchor, (box.current?.clientWidth ?? width) - width)) });

  const chip = (which: Exclude<Menu, null>, label: string, content: ReactNode, extra = '') => (
    <button type="button" className={`bar-chip ${extra}`} aria-expanded={menu === which} aria-haspopup="dialog" aria-label={label} onClick={toggle(which)}>
      {content}
      <Icon name="chevron" size={12} strokeWidth={2.2} />
    </button>
  );

  return (
    <form
      ref={box}
      className="chat-bar"
      onSubmit={(e) => {
        e.preventDefault();
        setMenu(null);
        setOptions(false);
        props.onSend();
      }}
    >
      {/* A photo has no turn in the thread to show its marks on, so they show here; a picked image shows them on its turn. */}
      {props.photo && props.marked && (
        <button
          type="button"
          className="bar-preview"
          style={{ '--r': (props.marked.width / props.marked.height).toFixed(4) } as React.CSSProperties}
          aria-label="Your photo with the marked area. Change the marks"
          title="Change the marks"
          onClick={props.onMark}
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={props.photo.url} alt="" />
          <MarksOverlay marks={props.marked.marks} width={props.marked.width} height={props.marked.height} />
        </button>
      )}
      {(props.photo || props.target || props.route) && (
        <div className="bar-tags">
          {props.route && !props.photo && !props.target && (
            <div className="bar-target bar-route" title="New images in this thread follow this route. Go with another route to change it.">
              <span>
                Following: <b>{props.route}</b>
              </span>
            </div>
          )}
          {props.photo ? (
            <div className="bar-target">
              <span>
                Changing: <b>your photo</b>
              </span>
              <button type="button" aria-label="Remove the photo" onClick={props.onClearPhoto}>
                <Icon name="x" size={12} />
              </button>
            </div>
          ) : (
            props.target && (
              <div className="bar-target">
                <span>
                  Changing: <b>{props.target.subject}</b>
                </span>
                <button type="button" aria-label="Stop changing this image" onClick={props.onClearTarget}>
                  <Icon name="x" size={12} />
                </button>
              </div>
            )
          )}
          {props.marked ? (
            <div className="bar-target bar-marked">
              <button type="button" className="bar-mark-edit" title="Change the marks" onClick={props.onMark}>
                <Icon name="brush" size={12} />
                Marked area
              </button>
              <button type="button" aria-label="Remove the marks" onClick={props.onClearMarks}>
                <Icon name="x" size={12} />
              </button>
            </div>
          ) : (
            props.onMark && (
              <button type="button" className="bar-mark" title="Mark the part to change: brush, box or point" onClick={props.onMark}>
                <Icon name="brush" size={12} />
                Mark an area
              </button>
            )
          )}
        </div>
      )}

      <label htmlFor="chat-input" className="sr-only">
        Message
      </label>
      <textarea
        id="chat-input"
        ref={props.inputRef}
        className="bar-input"
        rows={1}
        maxLength={1000}
        placeholder={placeholder}
        value={props.text}
        onChange={(e) => props.setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            setMenu(null);
            setOptions(false);
            props.onSend();
          }
        }}
      />

      <div className="bar-controls">
        <div className="bar-lead">
          <button
            type="button"
            className="bar-plus"
            aria-label={props.photos ? 'Attach a photo to edit' : 'Photo edits are off on this server'}
            title={props.photos ? 'Attach a photo to edit' : 'Photo edits are off on this server'}
            disabled={!props.photos}
            onClick={() => fileInput.current?.click()}
          >
            <Icon name="plus" size={16} />
          </button>
          <input
            ref={fileInput}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              props.onPickPhoto(e.target.files?.[0] ?? null);
              e.target.value = '';
            }}
          />
          {ref && (
            <span className="bar-ref" title={ref.title}>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={ref.url} alt="" />
              {props.marked && <MarksOverlay marks={props.marked.marks} width={props.marked.width} height={props.marked.height} />}
            </span>
          )}
          <button
            type="button"
            className="bar-chip bar-summary"
            aria-expanded={options}
            aria-controls="bar-options"
            aria-label={`Options: ${style.name}, ${aspect.id}, ${model.chip}${props.board ? `, moodboard ${props.board.name}` : ''}`}
            onClick={() => {
              setMenu(null);
              setOptions((o) => !o);
            }}
          >
            <Icon name="sliders" size={14} />
            {style.name} · {aspect.id}
            {props.routes && <Icon name="columns" size={13} />}
            {props.board && <Icon name="board" size={13} />}
          </button>
        </div>
        <div className="bar-settings" id="bar-options" data-open={options || undefined}>
          <div className="bar-settings-row">
            <span className="bar-settings-label" aria-hidden>
              Options
            </span>
            <div className="bar-chips">
              {chip('style', `Style: ${style.name}`, <>{style.name}</>, style.id !== 'none' ? 'is-set' : '')}
              {chip(
                'aspect',
                `Aspect ratio: ${aspect.id}`,
                <>
                  <RatioIcon w={aspect.w} h={aspect.h} />
                  {aspect.id}
                </>,
                aspect.id !== '1:1' ? 'is-set' : '',
              )}
              {chip('model', `Model: ${model.chip}`, <>{model.chip}</>, model.id !== 'auto' ? 'is-set' : '')}
              <button
                type="button"
                className="bar-chip bar-toggle"
                aria-pressed={!!props.routes}
                disabled={!props.onRoutes}
                title={
                  !props.onRoutes
                    ? 'A marked area is changed once, not as a set'
                    : props.takes
                      ? 'Make the change as three takes side by side'
                      : 'Explore the next message as three routes side by side'
                }
                onClick={() => props.onRoutes?.(!props.routes)}
              >
                <Icon name="columns" size={13} />
                {props.takes ? 'Takes' : 'Directions'}
              </button>
            </div>
          </div>
          {props.onBoard && (
            <div className="bar-settings-row bar-board-row">
              <span className="bar-settings-label" aria-hidden>
                Moodboard
              </span>
              <div className="bar-chips">
                {chip(
                  'board',
                  `Moodboard: ${props.board?.name ?? 'none'}`,
                  <>
                    <Icon name="board" size={13} />
                    <span className="bar-board-name">{props.board ? props.board.name : 'Board'}</span>
                  </>,
                  props.board ? 'is-set bar-board' : 'bar-board',
                )}
              </div>
            </div>
          )}
          {props.spend && <p className="bar-est">{props.spend}</p>}
        </div>
        <button type="submit" className="bar-send" aria-label="Send" disabled={props.busy || !props.text.trim()}>
          <Icon name="arrowUp" size={16} strokeWidth={2.2} />
        </button>
      </div>

      {menu && <div className="sheet-backdrop" onClick={() => setMenu(null)} aria-hidden />}
      {menu === 'style' && (
        <>
          <div className="bar-pop style-pop" role="dialog" aria-label="Choose a style" style={{ left: 44 }}>
            <div className="style-pop-head">
              <span>Style</span>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const pool = STYLES.filter((s) => s.id !== 'none' && s.id !== props.chips.styleId);
                  set({
                    styleId: pool[Math.floor(Math.random() * pool.length)].id,
                  });
                  setMenu(null);
                }}
              >
                <Icon name="shuffle" size={12} />
                Surprise me
              </button>
            </div>
            <div className="style-pop-grid" role="group" aria-label="Styles">
              {shown.map((s) => (
                <button
                  key={s.id}
                  type="button"
                  className="style-pop-tile"
                  aria-pressed={s.id === props.chips.styleId}
                  title={s.suffix || 'Your words as written'}
                  onClick={() => {
                    set({ styleId: s.id });
                    setMenu(null);
                  }}
                >
                  <StyleThumb id={s.id} thumbs={props.thumbs} className="style-pop-img" />
                  <span>{s.name}</span>
                </button>
              ))}
            </div>
            {!moreStyles && (
              <button type="button" className="style-pop-more" onClick={() => setMoreStyles(true)}>
                + {STYLES.length - FIRST_STYLES} more styles
              </button>
            )}
          </div>
        </>
      )}

      {menu === 'aspect' && (
        <div className="bar-pop bar-menu" role="dialog" aria-label="Choose an aspect ratio" style={menuLeft(200)}>
          {ASPECTS.map((a) => (
            <button
              key={a.id}
              type="button"
              className="bar-menu-item"
              aria-pressed={a.id === props.chips.aspect}
              onClick={() => {
                set({ aspect: a.id });
                setMenu(null);
              }}
            >
              <span className="bar-menu-icon">
                <RatioIcon w={a.w} h={a.h} size={16} />
              </span>
              <span className="bar-menu-label">{a.id}</span>
              <span className="bar-menu-hint">{a.label}</span>
            </button>
          ))}
        </div>
      )}

      {menu === 'model' && (
        <div className="bar-pop bar-menu bar-menu-wide" role="dialog" aria-label="Choose a model" style={menuLeft(300)}>
          {MODEL_OPTIONS.map((m) => (
            <button
              key={m.id}
              type="button"
              className="bar-menu-item"
              aria-pressed={m.id === props.chips.model}
              onClick={() => {
                set({ model: m.id });
                setMenu(null);
              }}
            >
              <span className="bar-menu-label">{m.label}</span>
              <span className="bar-menu-hint">{m.hint}</span>
            </button>
          ))}
        </div>
      )}
          {menu === 'board' && props.onBoard && (
        <div className="bar-pop bar-menu bar-menu-wide" role="dialog" aria-label="Choose a moodboard" style={menuLeft(300)}>
          <p className="bar-menu-note">The agent writes this thread&apos;s new images in the board&apos;s look.</p>
          {(props.boards ?? []).map((b) => (
            <button
              key={b.id}
              type="button"
              className="bar-menu-item"
              aria-pressed={b.id === props.board?.id}
              onClick={() => {
                props.onBoard!(b.id);
                setMenu(null);
              }}
            >
              <span className="bar-menu-label">{b.name}</span>
              <span className="bar-menu-hint">
                {b.pins} {b.pins === 1 ? 'pin' : 'pins'}
              </span>
            </button>
          ))}
          {props.board && (
            <button
              type="button"
              className="bar-menu-item"
              onClick={() => {
                props.onBoard!(null);
                setMenu(null);
              }}
            >
              <span className="bar-menu-label">No board</span>
              <span className="bar-menu-hint">Prompts from your words alone</span>
            </button>
          )}
          <Link href={props.board ? `/boards/${props.board.id}` : '/boards'} className="bar-menu-link">
            {props.board ? 'Open the board' : (props.boards ?? []).length === 0 ? 'Make a moodboard' : 'All boards'}
            <Icon name="open" size={12} />
          </Link>
        </div>
      )}
    </form>
  );
}
