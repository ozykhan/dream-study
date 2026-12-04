'use client';

import Link from 'next/link';
import { useCallback, useMemo, useState } from 'react';
import { ASPECTS, type AspectId } from '@/lib/aspect';
import { formatUsd, IMAGE_MODELS } from '@/lib/models';
import { IDEAS } from '@/lib/presets';
import { STYLES } from '@/lib/styles';
import type { CreationView } from '@/lib/views';
import { refreshBudget } from './BudgetPill';
import { CreationStage } from './CreationStage';
import { isPending, usePolledCreation } from './useCreation';

type Choice = 'auto' | 'fast' | 'best';

const fast = IMAGE_MODELS['flux-2-dev'];
const best = IMAGE_MODELS['gpt-image-2'];

const CHOICES: Array<{ id: Choice; label: string; hint: string }> = [
  {
    id: 'auto',
    label: 'Auto',
    hint: `Picks per prompt: ${fast.label} for most images, ${best.label} when the image needs readable text, a fiddly object such as an instrument, or three or more people.`,
  },
  { id: 'fast', label: 'Fast', hint: `${fast.label}: about ${fast.measuredSeconds[0]}-${fast.measuredSeconds[1]} s and ${formatUsd(fast.pricePerImageUsd)} an image.` },
  { id: 'best', label: 'Best', hint: `${best.label}: about ${best.measuredSeconds[0]}-${best.measuredSeconds[1]} s and ${formatUsd(best.pricePerImageUsd)} an image.` },
];

function estimateText(choice: Choice): string {
  if (choice === 'fast') return `About ${fast.measuredSeconds[1]} s · ${formatUsd(fast.pricePerImageUsd)}`;
  if (choice === 'best') return `Up to ${best.measuredSeconds[1]} s · ${formatUsd(best.pricePerImageUsd)}`;
  return `${formatUsd(fast.pricePerImageUsd)} in about ${fast.measuredSeconds[1]} s, or ${formatUsd(best.pricePerImageUsd)} for text`;
}

function RatioIcon({ w, h }: { w: number; h: number }) {
  const scale = 14 / Math.max(w, h);
  return <span className="ratio-icon" style={{ width: Math.round(w * scale), height: Math.round(h * scale) }} aria-hidden />;
}

export function CreateStudio(props: {
  unlocked: boolean;
  thumbs: string[];
  initial: { prompt: string; styleId: string; aspect: AspectId; choice: Choice };
  recent: CreationView[];
  featured: CreationView[];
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
  const thumbs = useMemo(() => new Set(props.thumbs), [props.thumbs]);

  const onSettled = useCallback((c: CreationView) => {
    setRecent((list) => [c, ...list.filter((x) => x.id !== c.id)].slice(0, 30));
    refreshBudget();
  }, []);
  const { creation, serverOffset } = usePolledCreation(started, onSettled);

  async function submit(override?: Partial<{ prompt: string; choice: Choice }>) {
    setError('');
    const body = { prompt: override?.prompt ?? prompt, styleId, aspect, model: override?.choice ?? choice };
    if (body.prompt.trim().length < 3) return setError('Write a few words first.');
    setBusy(true);
    try {
      const res = await fetch('/api/creations', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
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
  const hint = CHOICES.find((c) => c.id === choice)!.hint;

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
              placeholder="Describe the image you want"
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
            {IDEAS.slice(0, 4).map((idea) => (
              <button key={idea} type="button" className="chip chip-idea" title={idea} onClick={() => (setPrompt(idea), setBeforeEnhance(null))}>
                {idea}
              </button>
            ))}
          </div>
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
            {CHOICES.map((c) => (
              <button key={c.id} type="button" aria-pressed={choice === c.id} onClick={() => setChoice(c.id)}>
                {c.label}
              </button>
            ))}
          </div>
          <p className="hint">{hint}</p>
        </div>

        <div className="disabled-row">
          <span aria-hidden>⊘</span>
          <div>
            <strong>Start from a photo</strong>
            Needs image input, and Singular has none yet: its edits endpoint answers HTTP 501.
          </div>
        </div>

        {error && (
          <p className="error-text" role="alert">
            {error}
          </p>
        )}
        {props.unlocked ? (
          <button type="submit" className="btn btn-primary btn-big" disabled={busy}>
            {busy ? 'Starting…' : 'Create'}
            <small>{estimateText(choice)}</small>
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
            onSwitchFast={running && creation.model?.tier === 'best' ? () => submit({ prompt: creation.prompt, choice: 'fast' }) : undefined}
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
