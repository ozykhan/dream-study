'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BOARD_NAME_MAX, BOARD_DESCRIPTION_MAX, CAPTION_MAX, isPinSubject, NOTE_MAX, PIN_SUBJECTS, PIN_TAGS, SUBJECT_LABELS, TAG_LABELS, type PinSubject } from '@dream-study/contract/boards';
import type { BoardPinView, BoardSummary, BoardView } from '@dream-study/contract/views';
import { Icon } from './Icon';
import { shrinkPhoto } from './shrinkPhoto';
import { closeDrawer } from './ThreadRail';

const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

/** The board's tabs: everything, a subject (product, character, place), a look tag, or notes. A pin with a subject sits under its subject. */
type Filter = 'all' | PinSubject | (typeof PIN_TAGS)[number] | 'note';
const filterOf = (p: BoardPinView): Filter => (p.subject && isPinSubject(p.subject) ? p.subject : (p.tag as Filter));
type Reference = { file: File; url: string; name: string };

async function send<T>(url: string, init: RequestInit): Promise<{ ok: true; json: T } | { ok: false; message: string }> {
  try {
    const res = await fetch(url, init);
    const json = await res.json().catch(() => null);
    if (!res.ok) return { ok: false, message: json?.message ?? 'That did not work. Try again.' };
    return { ok: true, json: json as T };
  } catch {
    return { ok: false, message: 'Could not reach the server. Try again.' };
  }
}

const jsonInit = (method: string, body: unknown): RequestInit => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });

/** Marks the board just made from the empty page, so its title opens ready to rename. */
const JUST_MADE = 'dream-board-just-made';

// ---------- the rail ----------

/** The empty page's one button: makes a board and opens it, with its title ready to rename. */
function FirstBoard() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function make() {
    setBusy(true);
    setError('');
    const r = await send<{ board: BoardSummary }>('/api/boards', jsonInit('POST', { name: 'My first board' }));
    if (!r.ok) {
      setBusy(false);
      return setError(r.message);
    }
    try {
      sessionStorage.setItem(JUST_MADE, r.json.board.id);
    } catch {
      // Private modes can refuse storage; the title just won't open selected.
    }
    router.push(`/boards/${r.json.board.id}`);
    router.refresh();
  }

  return (
    <div className="board-first">
      <button type="button" className="btn btn-primary" onClick={make} disabled={busy}>
        <Icon name="plus" size={15} strokeWidth={2} />
        Create your first board
      </button>
      {error && <span className="error-text">{error}</span>}
    </div>
  );
}

function BoardRail({ boards, current, board }: { boards: ReadonlyArray<BoardSummary>; current: string | null; board: BoardView | null }) {
  const router = useRouter();
  const [naming, setNaming] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState('');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (naming) input.current?.focus();
  }, [naming]);

  async function create(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    const r = await send<{ board: BoardSummary }>('/api/boards', jsonInit('POST', { name }));
    if (!r.ok) return setError(r.message);
    setName('');
    setNaming(false);
    closeDrawer();
    router.push(`/boards/${r.json.board.id}`);
    router.refresh();
  }

  const linked = board?.threads[0] ?? null;
  return (
    <>
      <aside className="rail" id="thread-rail" aria-label="Boards">
        <button type="button" className="rail-new" aria-expanded={naming} onClick={() => setNaming((n) => !n)}>
          <span>New board</span>
          <Icon name="plus" size={14} strokeWidth={1.75} />
        </button>
        {naming && (
          <form className="rail-form" onSubmit={create}>
            <label className="sr-only" htmlFor="new-board-name">
              Board name
            </label>
            <input
              ref={input}
              id="new-board-name"
              className="input"
              placeholder="Name the board"
              maxLength={BOARD_NAME_MAX}
              value={name}
              onChange={(e) => setName(e.target.value)}
              onKeyDown={(e) => e.key === 'Escape' && setNaming(false)}
            />
            <button type="submit" className="btn btn-sm btn-primary" disabled={!name.trim()}>
              Make it
            </button>
            {error && <span className="error-text">{error}</span>}
          </form>
        )}
        {boards.length > 0 && (
          <nav className="rail-section" aria-label="Your boards">
            <div className="rail-label">Boards</div>
            <ul className="rail-list">
              {boards.map((b) => (
                <li key={b.id}>
                  <Link href={`/boards/${b.id}`} className="rail-item" aria-current={b.id === current ? 'page' : undefined} title={b.name} onClick={closeDrawer}>
                    <span className="rail-title">{b.name}</span>
                    <span className="rail-meta">
                      {b.pins} {b.pins === 1 ? 'pin' : 'pins'}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        )}
        {board && (
          <dl className="rail-foot">
            <div>
              <dt>Linked thread</dt>
              <dd>
                {linked ? (
                  <Link href={`/?thread=${linked.id}`} title={linked.title}>
                    {linked.title}
                  </Link>
                ) : (
                  'None yet'
                )}
              </dd>
            </div>
          </dl>
        )}
      </aside>
      <div className="rail-backdrop" onClick={closeDrawer} aria-hidden />
    </>
  );
}

// ---------- a pin ----------

type PinPatch = { hero?: boolean; caption?: string; subject?: PinSubject | null };

/** What new images keep of a pin, as the menu offers it: one of its subjects, or only its look. */
const SUBJECT_CHOICES: ReadonlyArray<{ subject: PinSubject | null; label: string }> = [
  ...PIN_SUBJECTS.map((s) => ({ subject: s, label: `Its ${SUBJECT_LABELS[s].toLowerCase()}` })),
  { subject: null, label: 'Only its look' },
];

function PinMenu({ pin, onHero, onEdit, onRemove, onSubject }: { pin: BoardPinView; onHero: () => void; onEdit: () => void; onRemove: () => void; onSubject: (s: PinSubject | null) => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', away);
    document.addEventListener('keydown', esc);
    return () => {
      document.removeEventListener('mousedown', away);
      document.removeEventListener('keydown', esc);
    };
  }, [open]);
  const pick = (f: () => void) => () => {
    setOpen(false);
    f();
  };
  return (
    <div className="pin-menu" ref={box}>
      <button type="button" className="pin-tool" aria-label="Pin options" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Icon name="more" size={14} strokeWidth={2.4} />
      </button>
      {open && (
        <div className="menu-pop card pin-menu-pop" role="menu">
          <button type="button" role="menuitem" className="menu-item" onClick={pick(onHero)}>
            <Icon name="star" size={14} />
            {pin.hero ? 'No longer the hero' : 'Make it the hero anchor'}
          </button>
          <button type="button" role="menuitem" className="menu-item" onClick={pick(onEdit)}>
            <Icon name="pencil" size={14} />
            {pin.kind === 'note' ? 'Edit the note' : 'Edit the caption'}
          </button>
          {pin.kind === 'image' && (
            <div className="menu-group" role="group" aria-label="New images take">
              <span className="menu-group-label">New images take</span>
              {SUBJECT_CHOICES.map((c) => {
                const on = (pin.subject ?? null) === c.subject;
                return (
                  <button key={c.label} type="button" role="menuitemradio" aria-checked={on} className={on ? 'menu-item is-on' : 'menu-item'} onClick={pick(() => !on && onSubject(c.subject))}>
                    {on ? <Icon name="check" size={14} strokeWidth={2.4} /> : <span className="menu-icon-blank" aria-hidden />}
                    {c.label}
                  </button>
                );
              })}
            </div>
          )}
          <button type="button" role="menuitem" className="menu-item menu-danger" onClick={pick(onRemove)}>
            <Icon name="trash" size={14} />
            Take it off the board
          </button>
        </div>
      )}
    </div>
  );
}

function CaptionEditor({ initial, max, onSave, onCancel }: { initial: string; max: number; onSave: (t: string) => void; onCancel: () => void }) {
  const [text, setText] = useState(initial);
  const area = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => {
    const el = area.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [text]);
  useEffect(() => {
    area.current?.focus();
    area.current?.select();
  }, []);
  return (
    <form
      className="pin-edit"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(text.trim());
      }}
    >
      <textarea
        ref={area}
        className="input"
        rows={2}
        maxLength={max}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Escape') onCancel();
          if (e.key === 'Enter' && !e.shiftKey) {
            e.preventDefault();
            onSave(text.trim());
          }
        }}
      />
      <div className="pin-edit-actions">
        <button type="button" className="btn btn-sm btn-ghost" onClick={onCancel}>
          Cancel
        </button>
        <button type="submit" className="btn btn-sm btn-primary">
          Save
        </button>
      </div>
    </form>
  );
}

function PinCard({ pin, onChange }: { pin: BoardPinView; onChange: (patch: PinPatch | 'remove') => void }) {
  const [editing, setEditing] = useState(false);
  const menu = (
    <PinMenu pin={pin} onHero={() => onChange({ hero: !pin.hero })} onEdit={() => setEditing(true)} onRemove={() => onChange('remove')} onSubject={(subject) => onChange({ subject })} />
  );

  if (pin.kind === 'note') {
    const text = [pin.title, pin.caption].filter(Boolean).join('. ').replace(/\.\./g, '.');
    return (
      <article className={pin.hero ? 'pin pin-note is-hero' : 'pin pin-note'}>
        <div className="pin-tools pin-tools-note">{menu}</div>
        <span className="pin-eyebrow">{pin.hero ? 'Hero note' : 'Direction note'}</span>
        {editing ? (
          <CaptionEditor
            initial={text}
            max={NOTE_MAX}
            onCancel={() => setEditing(false)}
            onSave={(t) => {
              setEditing(false);
              if (t && t !== text) onChange({ caption: t });
            }}
          />
        ) : (
          <>
            <h3 className="pin-title">{pin.title}</h3>
            {pin.caption && <p className="pin-text">{pin.caption}</p>}
          </>
        )}
      </article>
    );
  }

  const img = pin.image!;
  const open = pin.creationId ? `/creations/${pin.creationId}` : img.url;
  return (
    <article className={pin.hero ? 'pin is-hero' : 'pin'}>
      <div className="pin-img" style={{ aspectRatio: `${img.width} / ${img.height}` }}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={img.thumbUrl} alt={pin.caption ?? 'A reference image'} width={img.width} height={img.height} loading="lazy" />
        {(pin.hero || pin.reference) && (
          <div className="pin-badges">
            {pin.hero && <span className="pin-badge">Hero anchor</span>}
            {pin.reference && (
              <span className="pin-badge pin-badge-ref" title="Sent to the image model with each new image in a thread that uses this board">
                Sent with new images
              </span>
            )}
          </div>
        )}
        <div className="pin-tools">
          {pin.creationId ? (
            <Link href={open} className="pin-tool pin-open">
              Open
            </Link>
          ) : (
            <a href={open} target="_blank" rel="noreferrer" className="pin-tool pin-open">
              Open
            </a>
          )}
          {menu}
        </div>
      </div>
      <div className="pin-body">
        {editing ? (
          <CaptionEditor
            initial={pin.caption ?? ''}
            max={CAPTION_MAX}
            onCancel={() => setEditing(false)}
            onSave={(t) => {
              setEditing(false);
              if (t !== (pin.caption ?? '')) onChange({ caption: t });
            }}
          />
        ) : pin.reading ? (
          <p className="pin-caption pin-reading">
            <span className="spinner" aria-hidden />
            Reading the image
          </p>
        ) : (
          <p className={pin.caption ? 'pin-caption' : 'pin-caption pin-faint'}>{pin.caption ?? 'A reference. Add a caption to say what it brings.'}</p>
        )}
        <div className="pin-foot">
          <span className="pin-chips">
            {pin.subject && isPinSubject(pin.subject) && <span className="pin-tag pin-subject">{SUBJECT_LABELS[pin.subject]}</span>}
            {pin.tag === 'generated' ? (
              <span className="pin-model">{pin.model ?? 'Made here'}</span>
            ) : (
              // A product, character or place is sent for what it shows: its look tag would only confuse.
              !pin.subject && <span className="pin-tag">{TAG_LABELS[pin.tag as keyof typeof TAG_LABELS] ?? 'Reference'}</span>
            )}
          </span>
          {pin.meta && <span className="pin-meta">{pin.meta}</span>}
        </div>
      </div>
    </article>
  );
}

// ---------- the page ----------

/** The Moodboard page: the boards in the rail, one board's pins in columns, and a bar to pin notes and references. */
export function BoardStudio({ boards, board: initial }: { boards: ReadonlyArray<BoardSummary>; board: BoardView | null }) {
  const router = useRouter();
  const [board, setBoard] = useState<BoardView | null>(initial);
  const [filter, setFilter] = useState<Filter>('all');
  const [name, setName] = useState(initial?.name ?? '');
  const [description, setDescription] = useState(initial?.description ?? '');
  const [text, setText] = useState('');
  const [reference, setReference] = useState<Reference | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const desc = useRef<HTMLTextAreaElement>(null);
  const title = useRef<HTMLInputElement>(null);

  // A board just made from the empty page opens with its name selected, so typing renames it.
  useEffect(() => {
    try {
      if (!initial || sessionStorage.getItem(JUST_MADE) !== initial.id) return;
      sessionStorage.removeItem(JUST_MADE);
    } catch {
      return;
    }
    title.current?.focus();
    title.current?.select();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => () => (reference ? URL.revokeObjectURL(reference.url) : undefined), [reference]);
  useLayoutEffect(() => {
    const el = desc.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${el.scrollHeight}px`;
  }, [description]);

  // While a reference is being read, check back until its caption is in.
  const reading = board?.pins.some((p) => p.reading) ?? false;
  useEffect(() => {
    if (!reading || !board) return;
    const id = board.id;
    const tick = setInterval(async () => {
      const r = await send<{ board: BoardView }>(`/api/boards/${id}`, { cache: 'no-store' });
      if (r.ok) setBoard(r.json.board);
    }, 1500);
    return () => clearInterval(tick);
  }, [reading, board?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!board) {
    return (
      <div className="chat board-page">
        <BoardRail boards={boards} current={null} board={null} />
        <div className="chat-main">
          <div className="chat-scroll">
            <div className="board-wrap">
              <div className="chat-intro board-intro">
                <h1 className="serif-title">Moodboards</h1>
                <p>
                  Collect the look you are after: images you made, references you upload and notes. Link a board to a thread on Create, and the agent writes that thread&apos;s
                  prompts in the board&apos;s palette, light and textures.
                </p>
                <FirstBoard />
              </div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  const id = board.id;
  async function update(patch: Record<string, unknown>) {
    setError('');
    const r = await send<{ board: BoardView }>(`/api/boards/${id}`, jsonInit('PATCH', patch));
    if (!r.ok) return setError(r.message);
    setBoard(r.json.board);
    if ('name' in patch) router.refresh();
  }

  async function changePin(pin: BoardPinView, patch: PinPatch | 'remove') {
    setError('');
    const r =
      patch === 'remove'
        ? await send<{ board: BoardView }>(`/api/boards/${id}/pins/${pin.id}`, { method: 'DELETE' })
        : await send<{ board: BoardView }>(`/api/boards/${id}/pins/${pin.id}`, jsonInit('PATCH', patch));
    if (!r.ok) return setError(r.message);
    setBoard(r.json.board);
    if (patch === 'remove') router.refresh();
  }

  function pickReference(file: File | null) {
    setError('');
    if (!file) return;
    if (file.size > MAX_PHOTO_BYTES) return setError('Keep the image under 8 MB.');
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return setError('Use a JPEG, PNG or WebP image.');
    setReference({ file, url: URL.createObjectURL(file), name: file.name });
    input.current?.focus();
  }

  async function pin(e?: React.FormEvent) {
    e?.preventDefault();
    if (busy) return;
    const line = text.trim();
    if (!line && !reference) return setError('Write a note, or add a reference with +.');
    setBusy(true);
    setError('');
    let init: RequestInit;
    if (reference) {
      const form = new FormData();
      form.set('image', await shrinkPhoto(reference.file), 'reference.jpg');
      if (line) form.set('text', line);
      init = { method: 'POST', body: form };
    } else init = jsonInit('POST', { note: line });
    const r = await send<{ board: BoardView }>(`/api/boards/${id}/pins`, init);
    setBusy(false);
    if (!r.ok) return setError(r.message);
    setBoard(r.json.board);
    setText('');
    setReference(null);
    setFilter('all');
    router.refresh();
  }

  async function useInCreate() {
    setError('');
    const r = await send<{ thread: number }>(`/api/boards/${id}/use`, { method: 'POST' });
    if (!r.ok) return setError(r.message);
    router.push(`/?thread=${r.json.thread}`);
  }

  async function remove() {
    if (!confirmDelete) return setConfirmDelete(true);
    const r = await send(`/api/boards/${id}`, { method: 'DELETE' });
    if (!r.ok) return setError(r.message);
    router.push('/boards');
    router.refresh();
  }

  const counts = new Map<Filter, number>();
  for (const p of board.pins) counts.set(filterOf(p), (counts.get(filterOf(p)) ?? 0) + 1);
  const tabs: Filter[] = ['all', ...[...PIN_SUBJECTS, ...PIN_TAGS, 'note' as const].filter((t) => counts.has(t))];
  const shown = filter === 'all' ? board.pins : board.pins.filter((p) => filterOf(p) === filter);
  const linkedCount = board.threads.length;

  return (
    <div className="chat board-page">
      <BoardRail boards={boards} current={board.id} board={board} />
      <div className="chat-main">
        <div className="chat-scroll">
          <div className="board-wrap">
            <header className="board-head">
              <p className="board-eyebrow">
                <span className="board-dot" data-on={linkedCount > 0 || undefined} aria-hidden />
                Moodboard · {linkedCount === 0 ? 'not linked to a thread yet' : linkedCount === 1 ? 'linked to 1 thread' : `linked to ${linkedCount} threads`}
              </p>
              <div className="board-head-row">
                <div className="board-titles">
                  <label className="sr-only" htmlFor="board-name">
                    Board name
                  </label>
                  <input
                    ref={title}
                    id="board-name"
                    className="board-name serif-title"
                    value={name}
                    maxLength={BOARD_NAME_MAX}
                    onChange={(e) => setName(e.target.value)}
                    onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                    onBlur={() => {
                      const n = name.trim();
                      if (!n) return setName(board.name);
                      if (n !== board.name) update({ name: n });
                    }}
                  />
                  <label className="sr-only" htmlFor="board-desc">
                    What the board is for
                  </label>
                  <textarea
                    ref={desc}
                    id="board-desc"
                    className="board-desc"
                    rows={1}
                    placeholder="Add a line about the look you are after"
                    maxLength={BOARD_DESCRIPTION_MAX}
                    value={description}
                    onChange={(e) => setDescription(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        e.currentTarget.blur();
                      }
                    }}
                    onBlur={() => {
                      const d = description.trim();
                      if (d !== (board.description ?? '')) update({ description: d || null });
                    }}
                  />
                </div>
                <div className="board-actions">
                  <button type="button" className="btn board-btn" onClick={() => fileInput.current?.click()}>
                    <Icon name="plus" size={14} />
                    Add reference
                  </button>
                  <button type="button" className="btn btn-primary board-btn" onClick={useInCreate} title="Open a thread on Create that uses this board">
                    Use in Create
                    <Icon name="open" size={14} />
                  </button>
                  <button
                    type="button"
                    className={confirmDelete ? 'btn btn-sm btn-danger board-delete' : 'btn btn-sm btn-ghost board-delete'}
                    onClick={remove}
                    onBlur={() => setConfirmDelete(false)}
                    aria-label={confirmDelete ? 'Delete the board for good' : 'Delete the board'}
                    title="Delete the board"
                  >
                    <Icon name="trash" size={14} />
                    {confirmDelete && 'Delete for good'}
                  </button>
                </div>
              </div>
            </header>

            <div className="board-filters">
              <div className="board-tabs" role="tablist" aria-label="Show">
                {tabs.map((t) => (
                  <button key={t} type="button" role="tab" aria-selected={filter === t} className="board-tab" onClick={() => setFilter(t)}>
                    {t === 'all' ? 'All' : isPinSubject(t) ? SUBJECT_LABELS[t] : TAG_LABELS[t]}
                    <span>{t === 'all' ? board.pins.length : counts.get(t)}</span>
                  </button>
                ))}
              </div>
              {board.palette.length > 0 && (
                <div className="board-palette" aria-label="Palette from the board's images">
                  <span>Palette</span>
                  {board.palette.map((c) => (
                    <span key={c} className="swatch" style={{ background: c }} title={c} />
                  ))}
                </div>
              )}
            </div>

            {board.pins.length === 0 ? (
              <div className="board-empty">
                <Icon name="pin" size={18} />
                <p>
                  Nothing pinned yet. Pin images from Create or Gallery with the <b>pin</b> button, add a reference with <b>+</b>, or write a note below.
                </p>
              </div>
            ) : (
              <div className="board-grid">
                {shown.map((p) => (
                  <PinCard key={p.id} pin={p} onChange={(patch) => changePin(p, patch)} />
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="chat-dock">
          <form className="chat-bar board-bar" onSubmit={pin}>
            {reference && (
              <div className="bar-tags">
                <div className="bar-target">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img className="bar-target-img" src={reference.url} alt="" />
                  <span>
                    Reference: <b>{reference.name}</b>
                  </span>
                  <button type="button" aria-label="Remove the reference" onClick={() => setReference(null)}>
                    <Icon name="x" size={12} />
                  </button>
                </div>
              </div>
            )}
            <div className="board-bar-row">
              <button type="button" className="bar-plus" aria-label="Add a reference image" title="Add a reference image" onClick={() => fileInput.current?.click()}>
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
                  pickReference(e.target.files?.[0] ?? null);
                  e.target.value = '';
                }}
              />
              <label className="sr-only" htmlFor="board-input">
                A note for the board
              </label>
              <input
                ref={input}
                id="board-input"
                className="board-input"
                maxLength={NOTE_MAX}
                placeholder={reference ? 'What should it bring? (optional)' : `Pin a direction note or mood cue to ${board.name}…`}
                value={text}
                onChange={(e) => setText(e.target.value)}
              />
              <button type="submit" className="bar-send" aria-label="Pin it" disabled={busy || (!text.trim() && !reference)}>
                {busy ? <span className="spinner" aria-hidden /> : <Icon name="arrowUp" size={16} strokeWidth={2.2} />}
              </button>
            </div>
          </form>
          {error && (
            <p className="error-text chat-error" role="alert">
              {error}
            </p>
          )}
          <p className="chat-spend board-foot">
            <span>Threads that use this board get prompts in its look and the images marked Sent</span>
            <span>Enter to pin</span>
          </p>
        </div>
      </div>
    </div>
  );
}
