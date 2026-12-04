'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ASPECTS, closestAspect, type AspectId } from '@dream-study/contract/aspect';
import { EDIT_MODELS, formatUsd, IMAGE_MODELS } from '@dream-study/contract/models';
import { IDEAS, PHOTO_IDEAS } from '@dream-study/contract/presets';
import { STYLES } from '@dream-study/contract/styles';
import type { CreationView } from '@dream-study/contract/views';
import { refreshBudget } from './BudgetPill';
import { CreationCard } from './CreationCard';
import { Icon } from './Icon';
import { shrinkPhoto } from './shrinkPhoto';
import { isPending, usePolledCreation } from './useCreation';

type Choice = 'auto' | 'fast' | 'best';
type Mode = 'create' | 'edit';

const fast = IMAGE_MODELS['flux-2-dev'];
const best = IMAGE_MODELS['gpt-image-2'];
const fastEdit = EDIT_MODELS['flux-2-edit'];
const bestEdit = EDIT_MODELS['nano-banana-2-edit'];
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;
const MAX_PROMPT = 1000;

type Pair = { fast: { label: string; measuredSeconds: [number, number]; pricePerImageUsd: number }; best: Pair['fast'] };

function choicesFor(m: Pair, what: 'image' | 'edit'): Array<{ id: Choice; label: string; hint: string }> {
  const range = (x: Pair['fast']) => `about ${x.measuredSeconds[0]}-${x.measuredSeconds[1]} s and ${formatUsd(x.pricePerImageUsd)} an ${what === 'edit' ? 'edit' : 'image'}`;
  return [
    {
      id: 'auto',
      label: 'Auto model',
      hint:
        what === 'edit'
          ? `Picks per edit: ${m.fast.label} for most edits, ${m.best.label} when the edit needs readable text, a fiddly object such as an instrument, or three or more people.`
          : `Picks per prompt: ${m.fast.label} for most images, text included, and ${m.best.label} when the image needs a fiddly object such as an instrument, or three or more people.`,
    },
    // On fal the two edit models take about as long, so the cheaper one is not called fast.
    { id: 'fast', label: `${m.fast.label}, ${what === 'edit' ? 'cheaper' : 'fast'}`, hint: `${m.fast.label}: ${range(m.fast)}.` },
    { id: 'best', label: `${m.best.label}, best`, hint: `${m.best.label}: ${range(m.best)}.` },
  ];
}

const CHOICES = choicesFor({ fast, best }, 'image');
const EDIT_CHOICES = choicesFor({ fast: fastEdit, best: bestEdit }, 'edit');

function estimateText(choice: Choice, m: Pair, what: 'image' | 'edit'): string {
  if (choice === 'fast') return `About ${m.fast.measuredSeconds[1]} s and ${formatUsd(m.fast.pricePerImageUsd)} on ${m.fast.label}`;
  if (choice === 'best') return `Up to ${m.best.measuredSeconds[1]} s and ${formatUsd(m.best.pricePerImageUsd)} on ${m.best.label}`;
  // Text in an edit still goes to the better model; text in a new image no longer does.
  const harder = what === 'edit' ? 'text, fiddly objects or groups' : 'fiddly objects or groups';
  return `${formatUsd(m.fast.pricePerImageUsd)} on ${m.fast.label}, or ${formatUsd(m.best.pricePerImageUsd)} on ${m.best.label} for ${harder}`;
}

type Photo = { file: File; url: string };

function RatioIcon({ w, h }: { w: number; h: number }) {
  const scale = 20 / Math.max(w, h);
  return <span className="ratio-shape" style={{ width: Math.round(w * scale), height: Math.round(h * scale) }} aria-hidden />;
}

export function CreateStudio(props: {
  mode: Mode;
  unlocked: boolean;
  /** Photo input is on (the server has a fal key). */
  photos: boolean;
  thumbs: string[];
  initial: { prompt: string; styleId: string; aspect: AspectId; choice: Choice };
  recent: ReadonlyArray<CreationView>;
}) {
  const editing = props.mode === 'edit';
  const [prompt, setPrompt] = useState(props.initial.prompt);
  const [styleId, setStyleId] = useState(editing ? 'none' : props.initial.styleId);
  const [aspect, setAspect] = useState<AspectId>(props.initial.aspect);
  const [choice, setChoice] = useState<Choice>(props.initial.choice);
  const [search, setSearch] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [enhancing, setEnhancing] = useState(false);
  const [beforeEnhance, setBeforeEnhance] = useState<string | null>(null);
  const [started, setStarted] = useState<CreationView | null>(null);
  const [recent, setRecent] = useState(props.recent);
  const [photo, setPhoto] = useState<Photo | null>(null);
  const [picking, setPicking] = useState(false);
  const thumbs = useMemo(() => new Set(props.thumbs), [props.thumbs]);
  useEffect(() => () => (photo ? URL.revokeObjectURL(photo.url) : undefined), [photo]);

  function pickPhoto(file: File | null) {
    setError('');
    if (!file) return;
    if (file.size > MAX_PHOTO_BYTES) return setError('Keep the photo under 8 MB.');
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      setPhoto({ file, url });
      setAspect(closestAspect(img.naturalWidth, img.naturalHeight));
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      setError("That file couldn't be read as an image. Use a JPEG, PNG or WebP.");
    };
    img.src = url;
  }

  async function pickFromGallery(c: CreationView) {
    if (!c.image) return;
    setPicking(false);
    setError('');
    try {
      const res = await fetch(c.image.url);
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      pickPhoto(new File([blob], 'gallery-image', { type: blob.type || 'image/jpeg' }));
    } catch {
      setError("That image couldn't be loaded. Try another one.");
    }
  }

  const onSettled = useCallback((c: CreationView) => {
    setRecent((list) => [c, ...list.filter((x) => x.id !== c.id)].slice(0, 30));
    refreshBudget();
  }, []);
  const { creation, serverOffset } = usePolledCreation(started, onSettled);

  async function submit(override?: Partial<{ prompt: string; choice: Choice }>) {
    setError('');
    const body = { prompt: override?.prompt ?? prompt, styleId, aspect, model: override?.choice ?? choice };
    if (editing && !photo) return setError('Add a photo first.');
    if (body.prompt.trim().length < 3) return setError(photo ? 'Say what to change first.' : 'Write a few words first.');
    setBusy(true);
    try {
      let init: RequestInit;
      if (photo) {
        const form = new FormData();
        form.set('image', await shrinkPhoto(photo.file), 'photo.jpg');
        for (const [k, v] of Object.entries(body)) form.set(k, v);
        init = { method: 'POST', body: form };
      } else {
        init = { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) };
      }
      const res = await fetch('/api/creations', init);
      const j = await res.json().catch(() => null);
      if (!res.ok) {
        setError(j?.message ?? 'Something went wrong.');
        return;
      }
      setStarted(j.creation);
      setRecent((list) => [j.creation, ...list].slice(0, 30));
      refreshBudget();
    } finally {
      setBusy(false);
    }
  }

  async function enhance() {
    setError('');
    setEnhancing(true);
    try {
      const res = await fetch('/api/enhance', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt }) });
      const j = await res.json().catch(() => null);
      if (!res.ok) return setError(j?.message ?? 'Enhance did not work.');
      setBeforeEnhance(prompt);
      setPrompt(j.prompt);
      refreshBudget();
    } finally {
      setEnhancing(false);
    }
  }

  const usePrompt = (text: string) => {
    setPrompt(text.slice(0, MAX_PROMPT));
    setBeforeEnhance(null);
  };

  const running = isPending(creation);
  const choices = photo ? EDIT_CHOICES : CHOICES;
  const hint = choices.find((c) => c.id === choice)!.hint;
  const estimate = photo ? estimateText(choice, { fast: fastEdit, best: bestEdit }, 'edit') : estimateText(choice, { fast, best }, 'image');

  const recentPrompts = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const r of recent) {
      if (r.source || seen.has(r.prompt)) continue;
      seen.add(r.prompt);
      out.push(r.prompt);
      if (out.length === 3) break;
    }
    return out;
  }, [recent]);
  const styles = STYLES.filter((s) => s.name.toLowerCase().includes(search.trim().toLowerCase()));
  const shown = recent
    .filter((r) => (editing ? !!r.source : true))
    .map((r) => (creation && r.id === creation.id ? creation : r));
  const doneCount = shown.filter((r) => r.status === 'done').length;
  const spent = shown.reduce((sum, r) => sum + (r.status === 'done' ? r.costUsd : 0), 0);
  const galleryImages = props.recent.filter((r) => r.image).slice(0, 12);

  const photoBox = (required: boolean) =>
    props.photos ? (
      <div className="field">
        <span className="field-label">
          {required ? `Photo (${photo ? 1 : 0}/1)` : 'Photo to edit'}
          {!required && <span> (optional)</span>}
        </span>
        {photo ? (
          <div className="dropzone dropzone-filled">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={photo.url} alt="Your photo" />
            <button type="button" className="dropzone-remove" aria-label="Remove the photo" onClick={() => setPhoto(null)}>
              <Icon name="x" size={14} />
            </button>
          </div>
        ) : (
          <label
            className="dropzone"
            aria-disabled={!props.unlocked}
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              if (props.unlocked) pickPhoto(e.dataTransfer.files?.[0] ?? null);
            }}
          >
            <Icon name="imagePlus" size={22} strokeWidth={1.8} />
            <span>{props.unlocked ? 'Drop a photo here or click to pick one' : 'Unlock to edit a photo'}</span>
            <span className="dropzone-sub">JPEG, PNG or WebP, up to 8 MB</span>
            <input
              type="file"
              accept="image/jpeg,image/png,image/webp"
              className="sr-only"
              disabled={!props.unlocked}
              aria-label="Pick a photo to edit"
              onChange={(e) => {
                pickPhoto(e.target.files?.[0] ?? null);
                e.target.value = '';
              }}
            />
          </label>
        )}
        {photo && !editing && <p className="panel-hint">Your prompt now says what to change. The shape follows the photo.</p>}
      </div>
    ) : (
      <div className="field">
        <span className="field-label">{required ? 'Photo' : 'Photo to edit'}</span>
        <div className="dropzone" aria-disabled>
          <span>Photo edits are off here: fal is not set up on this server.</span>
        </div>
      </div>
    );

  return (
    <div className="studio">
      <form
        className="studio-panel"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        {editing && (
          <div>
            <h1 className="serif-title">Edit a photo</h1>
            <p className="panel-sub">Add a photo and say what to change. Edits run on fal.</p>
          </div>
        )}

        {editing && photoBox(true)}
        {editing && props.photos && galleryImages.length > 0 && (
          <div className="gallery-pick">
            <button type="button" className="wide-btn" aria-expanded={picking} disabled={!props.unlocked} onClick={() => setPicking((p) => !p)}>
              <Icon name="image" size={14} />
              Pick from your gallery
            </button>
            {picking && (
              <div className="gallery-pick-grid">
                {galleryImages.map((g) => (
                  <button key={g.id} type="button" title={g.prompt} onClick={() => pickFromGallery(g)}>
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img src={g.image!.thumbUrl} alt={g.prompt} loading="lazy" />
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="field">
          <label className="field-label" htmlFor="prompt">
            Prompt
          </label>
          <div className="prompt-box">
            <textarea
              id="prompt"
              className="prompt-input"
              rows={4}
              maxLength={MAX_PROMPT}
              placeholder={photo || editing ? 'Say what to change, for example: make it a watercolor painting' : 'Describe the image you want'}
              value={prompt}
              onChange={(e) => {
                setPrompt(e.target.value);
                setBeforeEnhance(null);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
                  e.preventDefault();
                  submit();
                }
              }}
            />
            <div className="prompt-tools">
              <span className="counter">
                {prompt.length} / {MAX_PROMPT}
              </span>
              {beforeEnhance !== null && (
                <button type="button" className="mini-btn" title="Put your own prompt back" onClick={() => usePrompt(beforeEnhance)}>
                  <Icon name="undo" size={12} />
                  Undo
                </button>
              )}
              <button
                type="button"
                className="mini-btn"
                disabled={!props.unlocked || enhancing || prompt.trim().length < 3}
                title={props.unlocked ? 'Rewrite the prompt with more visual detail' : 'Unlock to use Enhance'}
                onClick={enhance}
              >
                <Icon name="wand" size={12} />
                {enhancing ? 'Enhancing…' : 'Enhance'}
              </button>
            </div>
          </div>
          {editing && (
            <div className="idea-chips" aria-label="Ideas">
              {PHOTO_IDEAS.map((idea) => (
                <button key={idea} type="button" onClick={() => usePrompt(idea)}>
                  {idea}
                </button>
              ))}
            </div>
          )}
        </div>

        {!editing && (
          <div className="field">
            <span className="field-label field-label-icon">
              <Icon name={recentPrompts.length > 0 ? 'history' : 'sparkles'} size={12} strokeWidth={2.2} />
              {recentPrompts.length > 0 ? 'Recent' : 'Ideas'}
            </span>
            {(recentPrompts.length > 0 ? recentPrompts : IDEAS.slice(0, 3)).map((p) => (
              <button key={p} type="button" className="recent-row" title={p} onClick={() => usePrompt(p)}>
                {p}
              </button>
            ))}
          </div>
        )}

        {!editing && (
          <div className="field field-roomy">
            <div className="field-row">
              <span className="field-label">Style</span>
              <button
                type="button"
                className="mini-btn"
                onClick={() => {
                  const pool = STYLES.filter((s) => s.id !== 'none' && s.id !== styleId);
                  setStyleId(pool[Math.floor(Math.random() * pool.length)].id);
                }}
              >
                <Icon name="shuffle" size={12} />
                Surprise me
              </button>
            </div>
            <div className="search-box">
              <Icon name="search" size={14} />
              <input type="search" aria-label="Search styles" placeholder="Search styles" value={search} onChange={(e) => setSearch(e.target.value)} />
            </div>
            <div className="model-select" title={hint}>
              <select aria-label="Model" value={choice} onChange={(e) => setChoice(e.target.value as Choice)}>
                {choices.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
              <span className="model-select-side" aria-hidden>
                {styles.length} {styles.length === 1 ? 'style' : 'styles'}
                <Icon name="chevron" size={14} />
              </span>
            </div>
            <div className="style-scroll">
              <div className="style-grid" role="group" aria-label="Style">
                {styles.map((s) => (
                  <button key={s.id} type="button" className="style-tile" aria-pressed={styleId === s.id} onClick={() => setStyleId(s.id)} title={s.suffix || 'Your prompt as written'}>
                    {thumbs.has(s.id) ? (
                      // eslint-disable-next-line @next/next/no-img-element
                      <img src={`/styles/${s.id}.webp`} alt="" loading="lazy" />
                    ) : (
                      <span className="style-swatch" style={{ background: s.swatch }} />
                    )}
                    <span>{s.name}</span>
                  </button>
                ))}
                {styles.length === 0 && <p className="panel-hint">No style matches “{search}”.</p>}
              </div>
            </div>
          </div>
        )}

        {!editing && !photo && (
          <div className="field">
            <span className="field-label">Aspect ratio</span>
            <div className="aspect-row" role="group" aria-label="Aspect ratio">
              {ASPECTS.map((a) => (
                <button key={a.id} type="button" className="aspect-btn" aria-pressed={aspect === a.id} onClick={() => setAspect(a.id)} title={a.label}>
                  <span className="aspect-box">
                    <RatioIcon w={a.w} h={a.h} />
                  </span>
                  {a.id}
                </button>
              ))}
            </div>
          </div>
        )}

        {!editing && photoBox(false)}

        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        <div className="field">
          {props.unlocked ? (
            <button type="submit" className="go-btn" disabled={busy}>
              <Icon name={photo ? 'pencil' : 'sparkles'} size={16} />
              {busy ? (photo ? 'Uploading…' : 'Starting…') : photo ? 'Edit photo' : 'Create'}
            </button>
          ) : (
            <Link className="go-btn" href="/unlock">
              {editing ? 'Unlock to edit' : 'Unlock to create'}
            </Link>
          )}
          <p className="go-note">{props.unlocked ? estimate : 'Browsing is open to everyone. Creating needs an access code.'}</p>
        </div>
        <p className="panel-fine">An independent study of the Dream app, not an official Dream product.</p>
      </form>

      <section className="studio-main" aria-label={editing ? 'Your edits' : 'Your creations'}>
        <div className="studio-head">
          <div>
            {editing ? <h2 className="serif-title">Your Edits</h2> : <h1 className="serif-title">Your Creations</h1>}
            <p>
              {doneCount > 0
                ? `${doneCount} ${doneCount === 1 ? (editing ? 'edit' : 'image') : editing ? 'edits' : 'images'}, ${formatUsd(spent)} in all`
                : editing
                  ? 'Your edits will show up here'
                  : 'Your images will show up here'}
            </p>
          </div>
          {shown.length > 0 && <Link href="/gallery">Open the gallery</Link>}
        </div>
        {shown.length > 0 ? (
          <div className="ccard-grid">
            {shown.map((r) => {
              const live = creation && r.id === creation.id;
              return (
                <CreationCard
                  key={r.id}
                  c={r}
                  serverOffset={live ? serverOffset.current : 0}
                  onRetry={live ? () => submit({ prompt: r.prompt }) : undefined}
                  onSwitchFast={live && running && r.model?.tier === 'best' && !r.source ? () => submit({ prompt: r.prompt, choice: 'fast' }) : undefined}
                />
              );
            })}
          </div>
        ) : (
          <div className="empty-box">
            <span className="empty-icon">
              <Icon name={editing ? 'pencil' : 'sparkles'} size={28} strokeWidth={1.6} />
            </span>
            <h2>{editing ? 'No edits yet' : 'No images yet'}</h2>
            <p>
              {editing
                ? 'Add a photo, say what to change and press Edit photo. Each edit shows which model made it, why, how long it took and what it cost.'
                : 'Write a prompt and press Create. Each image shows which model made it, why, how long it took and what it cost.'}
            </p>
          </div>
        )}
      </section>
    </div>
  );
}
