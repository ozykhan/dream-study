'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import { formatWhen } from '@dream-study/contract/format';
import { formatSeconds, formatUsd, IMAGE_MODELS } from '@dream-study/contract/models';
import { PRESETS } from '@dream-study/contract/presets';
import type { LabRunView } from '@dream-study/contract/views';
import type { CreationView } from '@dream-study/contract/views';
import { refreshBudget } from './BudgetPill';
import { CheckNote, isChecking } from './CheckNote';
import { elapsedMs, isPending, useTicker } from './useCreation';

function Lane({ c, offset, now, picked }: { c: CreationView; offset: number; now: number; picked: boolean }) {
  return (
    <div className="lane">
      <div className={`lane-frame${picked ? ' winner' : ''}`} style={{ aspectRatio: c.aspect.replace(':', ' / ') }}>
        {c.image ? (
          <Link href={`/creations/${c.id}`}>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={c.image.thumbUrl} alt={`${c.model?.label}: ${c.prompt}`} loading="lazy" />
          </Link>
        ) : (
          <>
            {isPending(c) && <div className="shimmer" />}
            <span className="tile-state">{isPending(c) ? `Rendering · ${formatSeconds(elapsedMs(c, now, offset))}` : c.error}</span>
          </>
        )}
      </div>
      <div>
        <div className="lane-title">
          {c.model?.label} {picked && <span className="pill" style={{ marginLeft: 4 }}>Auto&apos;s pick</span>}
        </div>
        <div className="lane-sub">
          {c.model?.maker}, via {c.model?.provider === 'singular' ? 'Singular' : 'fal'}
          {c.status === 'done' && ` · ${formatSeconds(c.renderMs)} · ${formatUsd(c.costUsd)}`}
        </div>
        <CheckNote c={c} set />
      </div>
    </div>
  );
}

export function LabRunCard({ initial }: { initial: LabRunView }) {
  const [run, setRun] = useState(initial);
  const offset = useRef(0);
  const rendering = run.lanes.some(isPending);
  // The lanes' checks come in a few seconds after the images, so the run is asked for until they are in too.
  const pending = rendering || run.lanes.some(isChecking);
  const now = useTicker(rendering);
  // The budget changes once, when the renders end, not with each look at the checks.
  const wasRendering = useRef(rendering);

  useEffect(() => {
    if (!pending) return;
    let alive = true;
    const t = setInterval(async () => {
      const r = await fetch(`/api/lab/${run.id}`, { cache: 'no-store' }).catch(() => null);
      if (!r?.ok || !alive) return;
      const j = (await r.json()) as { run: LabRunView };
      if (j.run.lanes[0]) offset.current = Date.parse(j.run.lanes[0].now) - Date.now();
      setRun(j.run);
      const still = j.run.lanes.some(isPending);
      if (wasRendering.current && !still) refreshBudget();
      wasRendering.current = still;
    }, 1500);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [pending, run.id]);

  const total = run.lanes.reduce((s, l) => s + (l.status === 'done' ? l.costUsd : 0), 0);
  const pick = run.autoPick ? IMAGE_MODELS[run.autoPick.model as keyof typeof IMAGE_MODELS] : null;

  return (
    <article className="lab-run card">
      <div style={{ display: 'grid', gap: 6 }}>
        <p className="prompt-quote">{run.prompt}</p>
        <div className="meta-row" style={{ justifyContent: 'space-between' }}>
          {run.autoPick && pick && (
            <span className="auto-pick">
              Auto would pick <b>{pick.label}</b>: {run.autoPick.reason.charAt(0).toLowerCase() + run.autoPick.reason.slice(1)}
            </span>
          )}
          <span className="hint-faint">
            {formatWhen(run.createdAt)}
            {total > 0 && ` · ${formatUsd(total)} for this run`}
          </span>
        </div>
      </div>
      <div className="lanes">
        {run.dream && (
          <div className="lane">
            <div className="lane-frame">
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img src={run.dream.thumbUrl} alt={`Dream: ${run.prompt}`} loading="lazy" />
            </div>
            <div>
              <div className="lane-title">Dream today</div>
              <div className="lane-sub">
                {run.dream.style}, saved from the app on {run.dream.capturedAt} · {run.dream.seconds} s · free style
              </div>
            </div>
          </div>
        )}
        {run.lanes.map((l) => (
          <Lane key={l.id} c={l} offset={offset.current} now={now} picked={run.autoPick?.model === l.model?.id} />
        ))}
      </div>
      {run.note && <p className="hint">{run.note}</p>}
    </article>
  );
}

export function LabForm({ initialPrompt }: { initialPrompt: string }) {
  const [prompt, setPrompt] = useState(initialPrompt);
  const [presetId, setPresetId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [runs, setRuns] = useState<LabRunView[]>([]);
  const both = IMAGE_MODELS['flux-2-dev'].pricePerImageUsd + IMAGE_MODELS['gpt-image-2'].pricePerImageUsd;

  return (
    <>
      <form
        className="card lab-form"
        onSubmit={async (e) => {
          e.preventDefault();
          setBusy(true);
          setError('');
          try {
            const res = await fetch('/api/lab', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ prompt, presetId }) });
            const j = await res.json().catch(() => null);
            if (!res.ok) return setError(j?.message ?? 'That did not work.');
            setRuns((r) => [j.run, ...r]);
            refreshBudget();
          } finally {
            setBusy(false);
          }
        }}
      >
        <label className="field">
          <span className="field-label">
            Prompt <span>rendered on both models at once</span>
          </span>
          <textarea
            className="textarea"
            rows={3}
            maxLength={1000}
            value={prompt}
            onChange={(e) => {
              setPrompt(e.target.value);
              if (presetId && PRESETS.find((p) => p.id === presetId)?.prompt !== e.target.value) setPresetId(null);
            }}
            placeholder="Try one with words on a sign, an instrument, or a crowd"
          />
        </label>
        <div className="chips" aria-label="Presets">
          {PRESETS.map((p) => (
            <button
              key={p.id}
              type="button"
              className="chip"
              aria-pressed={presetId === p.id}
              title={p.why}
              onClick={() => {
                setPrompt(p.prompt);
                setPresetId(p.id);
              }}
            >
              {p.label}
            </button>
          ))}
        </div>
        {presetId && <p className="hint">This preset has an image saved from the Dream app, so Dream gets a column too.</p>}
        {error && <p className="error-text">{error}</p>}
        <div>
          <button type="submit" className="btn btn-primary" disabled={busy || prompt.trim().length < 3}>
            {busy ? 'Starting…' : `Run both models · about ${formatUsd(both)}`}
          </button>
        </div>
      </form>
      {runs.map((r) => (
        <LabRunCard key={r.id} initial={r} />
      ))}
    </>
  );
}
