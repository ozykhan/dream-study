'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { ASPECTS, closestAspect, type AspectId } from '@dream-study/contract/aspect';
import { EDIT_MODELS, formatUsd, IMAGE_MODELS } from '@dream-study/contract/models';
import { IDEAS, PHOTO_IDEAS } from '@dream-study/contract/presets';
import { STYLES } from '@dream-study/contract/styles';
import type { CreationView } from '@dream-study/contract/views';
import { refreshBudget } from './BudgetPill';
import { CreationStage } from './CreationStage';
import { shrinkPhoto } from './shrinkPhoto';
import { isPending, usePolledCreation } from './useCreation';

type Choice = 'auto' | 'fast' | 'best';

const fast = IMAGE_MODELS['flux-2-dev'];
const best = IMAGE_MODELS['gpt-image-2'];
const fastEdit = EDIT_MODELS['flux-2-edit'];
const bestEdit = EDIT_MODELS['nano-banana-2-edit'];
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

type Pair = { fast: { label: string; measuredSeconds: [number, number]; pricePerImageUsd: number }; best: Pair['fast'] };

function choicesFor(m: Pair, what: 'image' | 'edit'): Array<{ id: Choice; label: string; hint: string }> {
  const range = (x: Pair['fast']) => `about ${x.measuredSeconds[0]}-${x.measuredSeconds[1]} s and ${formatUsd(x.pricePerImageUsd)} an ${what === 'edit' ? 'edit' : 'image'}`;
  return [
    {
      id: 'auto',
      label: 'Auto',
      hint:
        what === 'edit'
          ? `Picks per edit: ${m.fast.label} for most edits, ${m.best.label} when the edit needs readable text, a fiddly object such as an instrument, or three or more people.`
          : `Picks per prompt: ${m.fast.label} for most images, text included, and ${m.best.label} when the image needs a fiddly object such as an instrument, or three or more people.`,
    },
    // On fal the two edit models take about as long, so the cheaper one is not called fast.
    { id: 'fast', label: what === 'edit' ? 'Cheaper' : 'Fast', hint: `${m.fast.label}: ${range(m.fast)}.` },
    { id: 'best', label: 'Best', hint: `${m.best.label}: ${range(m.best)}.` },
  ];
}

const CHOICES = choicesFor({ fast, best }, 'image');
const EDIT_CHOICES = choicesFor({ fast: fastEdit, best: bestEdit }, 'edit');

function estimateText(choice: Choice, m: Pair, what: 'image' | 'edit'): string {
  if (choice === 'fast') return `About ${m.fast.measuredSeconds[1]} s · ${formatUsd(m.fast.pricePerImageUsd)}`;
  if (choice === 'best') return `Up to ${m.best.measuredSeconds[1]} s · ${formatUsd(m.best.pricePerImageUsd)}`;
  // Text in an edit still goes to the better model; text in a new image no longer does.
  const harder = what === 'edit' ? 'text, a fiddly object or a group' : 'a fiddly object or a group';
  return `${formatUsd(m.fast.pricePerImageUsd)} in about ${m.fast.measuredSeconds[1]} s, or ${formatUsd(m.best.pricePerImageUsd)} for ${harder}`;
}

type Photo = { file: File; url: string };

function RatioIcon({ w, h }: { w: number; h: number }) {
  const scale = 14 / Math.max(w, h);
  return <span className="ratio-icon" style={{ width: Math.round(w * scale), height: Math.round(h * scale) }} aria-hidden />;
}

export function CreateStudio(props: {
  unlocked: boolean;
  /** Photo input is on (the server has a fal key). */
  photos: boolean;
  thumbs: string[];
  initial: { prompt: string; styleId: string; aspect: AspectId; choice: Choice };
  recent: ReadonlyArray<CreationView>;
  featured: ReadonlyArray<CreationView>;
}) {
  const [prompt, setPrompt] = useState(props.initial.prompt);
  const [styleId, setStyleId] = useState(props.initial.styleId);
  const [aspect, setAspect] = useState<AspectId>(props.initial.aspect);
  const [choice, setChoice] = useState<Choice>(props.initial.choice);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [enhancing, setEnhancing] = useState(false);
  const [beforeEnhance, setBeforeEnhance] = useState<string | null>(null);
  const [started, setStarted] = useState<CreationView | null>(null);
  const [recent, setRecent] = useState(props.recent);
  const [photo, setPhoto] = useState<Photo | null>(null);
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

  const onSettled = useCallback((c: CreationView) => {
    setRecent((list) => [c, ...list.filter((x) => x.id !== c.id)].slice(0, 30));
    refreshBudget();
  }, []);
  const { creation, serverOffset } = usePolledCreation(started, onSettled);

  async function submit(override?: Partial<{ prompt: string; choice: Choice }>) {
    setError('');
    const body = { prompt: override?.prompt ?? prompt, styleId, aspect, model: override?.choice ?? choice };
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

  const running = isPending(creation);
  const choices = photo ? EDIT_CHOICES : CHOICES;
  const hint = choices.find((c) => c.id === choice)!.hint;
  const ideas = photo ? PHOTO_IDEAS : IDEAS.slice(0, 4);

  return (
    <div className="studio">
      <form
        className="panel card"
        onSubmit={(e) => {
          e.preventDefault();
          submit();
        }}
      >
        <div className="field">
          <label className="field-label" htmlFor="prompt">
            Prompt <span>{prompt.length} / 1000</span>
          </label>
          <div className="prompt-box">
            <textarea
              id="prompt"
              className="textarea"
              rows={4}
              maxLength={1000}
              placeholder={photo ? 'Say what to change, for example: make it a watercolor painting' : 'Describe the image you want'}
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
              {beforeEnhance !== null ? (
                <button type="button" className="btn btn-sm btn-ghost" onClick={() => (setPrompt(beforeEnhance), setBeforeEnhance(null))}>
                  Undo enhance
                </button>
              ) : (
                <span />
              )}
              <button
                type="button"
                className="btn btn-sm"
                disabled={!props.unlocked || enhancing || prompt.trim().length < 3}
                title={props.unlocked ? 'Rewrite the prompt with more visual detail' : 'Unlock to use Enhance'}
                onClick={enhance}
              >
                {enhancing ? 'Enhancing…' : '✦ Enhance'}
              </button>
            </div>
          </div>
          <div className="chips" aria-label="Ideas">
            {ideas.map((idea) => (
              <button key={idea} type="button" className="chip chip-idea" title={idea} onClick={() => (setPrompt(idea), setBeforeEnhance(null))}>
                {idea}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field-label">
            Start from a photo <span>{props.photos ? 'optional' : 'off here'}</span>
          </span>
          {props.photos ? (
            <div className="photo-row">
              <label className="photo-drop" aria-disabled={!props.unlocked}>
                {photo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={photo.url} alt="Your photo" />
                ) : (
                  <span aria-hidden>＋</span>
                )}
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  className="sr-only"
                  disabled={!props.unlocked}
                  aria-label={photo ? 'Pick a different photo' : 'Pick a photo to edit'}
                  onChange={(e) => {
                    pickPhoto(e.target.files?.[0] ?? null);
                    e.target.value = '';
                  }}
                />
              </label>
              <div className="hint">
                {photo ? (
                  <>
                    Your prompt says what to change. The shape is set to match the photo.{' '}
                    <button type="button" className="link-btn" onClick={() => setPhoto(null)}>
                      Remove the photo
                    </button>
                  </>
                ) : (
                  <>
                    Edit a photo of yours instead of starting from nothing (JPEG, PNG or WebP, up to 8 MB). Edits run on fal: {fastEdit.label} for most,{' '}
                    {bestEdit.label} for text, fiddly objects or groups.
                  </>
                )}
              </div>
            </div>
          ) : (
            <div className="disabled-row">
              <span aria-hidden>⊘</span>
              <div>Needs image input. Singular has none (its edits endpoint answers HTTP 501), and fal is not set up on this server.</div>
            </div>
          )}
        </div>

        <div className="field">
          <span className="field-label">
            Style <span>{STYLES.find((s) => s.id === styleId)?.name}</span>
          </span>
          <div className="styles-grid" role="group" aria-label="Style">
            {STYLES.map((s) => (
              <button key={s.id} type="button" className="style-card" aria-pressed={styleId === s.id} onClick={() => setStyleId(s.id)} title={s.suffix || 'Your prompt as written'}>
                {thumbs.has(s.id) ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={`/styles/${s.id}.webp`} alt="" loading="lazy" />
                ) : (
                  <div className="swatch" style={{ background: s.swatch }} />
                )}
                <span>{s.name}</span>
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field-label">
            Aspect ratio <span>all free</span>
          </span>
          <div className="chips" role="group" aria-label="Aspect ratio">
            {ASPECTS.map((a) => (
              <button key={a.id} type="button" className="chip" aria-pressed={aspect === a.id} onClick={() => setAspect(a.id)} title={a.label}>
                <RatioIcon w={a.w} h={a.h} />
                {a.id}
              </button>
            ))}
          </div>
        </div>

        <div className="field">
          <span className="field-label">Model</span>
          <div className="segmented" role="group" aria-label="Model">
            {choices.map((c) => (
              <button key={c.id} type="button" aria-pressed={choice === c.id} onClick={() => setChoice(c.id)}>
                {c.label}
              </button>
            ))}
          </div>
          <p className="hint">{hint}</p>
        </div>


        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        {props.unlocked ? (
          <button type="submit" className="btn btn-primary btn-big" disabled={busy}>
            {busy ? (photo ? 'Uploading…' : 'Starting…') : photo ? 'Edit photo' : 'Create'}
            <small>{photo ? estimateText(choice, { fast: fastEdit, best: bestEdit }, 'edit') : estimateText(choice, { fast, best }, 'image')}</small>
          </button>
        ) : (
          <Link className="btn btn-primary btn-big" href="/unlock">
            Unlock to create
            <small>Browsing is open to everyone</small>
          </Link>
        )}
      </form>

      <div className="canvas">
        {creation ? (
          <CreationStage
            c={creation}
            serverOffset={serverOffset.current}
            onRetry={() => submit({ prompt: creation.prompt })}
            onSwitchFast={running && creation.model?.tier === 'best' && !creation.source && !photo ? () => submit({ prompt: creation.prompt, choice: 'fast' }) : undefined}
          />
        ) : (
          <div className="stage card">
            <div className="stage-empty">
              <h2>Write a prompt, pick a style, press Create</h2>
              <p>
                Each prompt goes to the model that suits it, and you see which one, why, how long it took and what it cost.
                Below are renders from the first comparison run.
              </p>
            </div>
            <div className="masonry">
              {props.featured.slice(0, 6).map((f) => (
                <Link key={f.id} href={`/creations/${f.id}`} className="tile">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={f.image?.thumbUrl} alt={f.prompt} loading="lazy" />
                  <span className="tile-badge">{f.model?.label}</span>
                </Link>
              ))}
            </div>
          </div>
        )}

        {recent.length > 0 && (
          <section className="section" aria-label="Your recent creations">
            <div className="section-head">
              <h2>Your recent creations</h2>
              <Link href="/gallery">Gallery</Link>
            </div>
            <div className="strip">
              {recent.map((r) => (
                <Link key={r.id} href={`/creations/${r.id}`} className="tile" title={r.prompt}>
                  {r.image ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={r.image.thumbUrl} alt={r.prompt} loading="lazy" />
                  ) : (
                    <span className="tile-state">{isPending(r) ? 'Rendering…' : r.status === 'blocked' ? 'Not made' : 'Failed'}</span>
                  )}
                </Link>
              ))}
            </div>
          </section>
        )}
      </div>
    </div>
  );
}
