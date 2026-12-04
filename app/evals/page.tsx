import type { Metadata } from 'next';
import { connection } from 'next/server';
import { readLatestReport, type EvalReport, type ModeSummary } from '@/lib/evals';
import { formatWhen } from '@/lib/format';
import { formatUsd, IMAGE_MODELS } from '@/lib/models';

export const metadata: Metadata = { title: 'Evals' };

const pct = (x: number | null) => (x == null ? '—' : `${Math.round(x * 100)}%`);
const secs = (x: number | null) => (x == null ? '—' : `${x.toFixed(1)} s`);

function Method() {
  const fast = IMAGE_MODELS['flux-2-dev'];
  const best = IMAGE_MODELS['gpt-image-2'];
  return (
    <section className="prose">
      <h2>How it is measured</h2>
      <ul>
        <li>
          A fixed set of prompts (<code>evals/prompts.json</code>): most ask for specific words on a sign, cover or label, some name a fiddly object,
          and some are plain scenes. Each prompt is rendered once on {fast.label} and once on {best.label} through Singular.
        </li>
        <li>
          The routed rows reuse those renders: for each prompt they take the image from the model the router picked. So the four rows compare
          policies on exactly the same images.
        </li>
        <li>
          Text accuracy: a vision model through Singular transcribes the text in each image, letter by letter, and the transcription is compared
          with the words the prompt asked for (case and punctuation ignored). &quot;Exact&quot; means every word came out right. Character error
          rate counts the letters that did not.
        </li>
        <li>Time is wall-clock per image through Singular. Cost is Singular&apos;s catalog price per image; Singular returns no cost with an image.</li>
        <li>
          The router is also scored on its own, without rendering anything: a list of labelled prompts, each marked by hand as needing{' '}
          {best.label} or not, run through the rules alone and through the rules plus the classifier.
        </li>
      </ul>
    </section>
  );
}

function ModesTable({ modes }: { modes: ModeSummary[] }) {
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Policy</th>
            <th className="num">Text exactly right</th>
            <th className="num">Character errors</th>
            <th className="num">Mean time</th>
            <th className="num">Cost per image</th>
            <th className="num">Sent to GPT Image 2</th>
          </tr>
        </thead>
        <tbody>
          {modes.map((m) => (
            <tr key={m.mode}>
              <td>{m.label}</td>
              <td className="num">{pct(m.textExact)}</td>
              <td className="num">{pct(m.textCer)}</td>
              <td className="num">{secs(m.meanSeconds)}</td>
              <td className="num">{formatUsd(m.perImageUsd)}</td>
              <td className="num">{pct(m.bestShare)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Report({ r }: { r: EvalReport }) {
  const routed = r.modes.find((m) => m.mode === 'routed');
  const best = r.modes.find((m) => m.mode === 'best');
  const fast = r.modes.find((m) => m.mode === 'fast');
  return (
    <div style={{ display: 'grid', gap: 18 }}>
      {routed && best && fast && (
        <div className="stat-row">
          <div className="stat card">
            <span className="value">{pct(routed.textExact)}</span>
            <span className="label">
              text exactly right when routed, against {pct(fast.textExact)} on FLUX.2 alone and {pct(best.textExact)} on GPT Image 2 alone
            </span>
          </div>
          <div className="stat card">
            <span className="value">{formatUsd(routed.perImageUsd)}</span>
            <span className="label">per image when routed, against {formatUsd(best.perImageUsd)} for GPT Image 2 on everything</span>
          </div>
          <div className="stat card">
            <span className="value">{secs(routed.meanSeconds)}</span>
            <span className="label">mean wait when routed, against {secs(best.meanSeconds)} for GPT Image 2 on everything</span>
          </div>
        </div>
      )}
      <ModesTable modes={r.modes} />
      {r.router && (
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Router on {r.router.labeled} labelled prompts</th>
                <th className="num">Right model</th>
                <th className="num">Missed GPT Image 2</th>
                <th className="num">Used it needlessly</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Rules only</td>
                <td className="num">{pct(r.router.rules.accuracy)}</td>
                <td className="num">{r.router.rules.missedBest}</td>
                <td className="num">{r.router.rules.needlessBest}</td>
              </tr>
              {r.router.classifier && (
                <tr>
                  <td>Rules and classifier ({r.routerModel})</td>
                  <td className="num">{pct(r.router.classifier.accuracy)}</td>
                  <td className="num">{r.router.classifier.missedBest}</td>
                  <td className="num">{r.router.classifier.needlessBest}</td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      )}
      <p className="hint">
        Run {formatWhen(r.ranAt)} on {r.items.length} prompts,
        judged by {r.judgeModel}. It cost {formatUsd(r.spendUsd)} in Singular credit. {r.note}
      </p>
      <section className="section">
        <h2>Every prompt</h2>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Prompt</th>
                <th>Wanted</th>
                <th>FLUX.2 wrote</th>
                <th>GPT Image 2 wrote</th>
                <th>Router picked</th>
              </tr>
            </thead>
            <tbody>
              {r.items.map((it) => (
                <tr key={it.id}>
                  <td style={{ whiteSpace: 'normal', minWidth: 260 }}>{it.prompt}</td>
                  <td>{it.expected ?? '—'}</td>
                  <td>{it.kind === 'text' ? `${it.renders['flux-2-dev'].exact ? '✓' : '✗'} ${it.renders['flux-2-dev'].read ?? ''}` : '—'}</td>
                  <td>{it.kind === 'text' ? `${it.renders['gpt-image-2'].exact ? '✓' : '✗'} ${it.renders['gpt-image-2'].read ?? ''}` : '—'}</td>
                  <td>{IMAGE_MODELS[it.route.classifier?.model ?? it.route.rules.model].label}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export default async function EvalsPage() {
  await connection();
  const report = await readLatestReport();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Evals</h1>
          <p>
            Does routing pay off? The question is whether sending only some prompts to the slow, expensive model keeps its text accuracy while
            costing and waiting closer to the fast one.
          </p>
        </div>
      </div>
      <div style={{ display: 'grid', gap: 24 }}>
        {report ? (
          <Report r={report} />
        ) : (
          <div className="notice">
            Not run yet. The eval needs real Singular calls (about $1.50 for the full set), so it runs from a machine with the key:{' '}
            <code>npm run eval</code>.
          </div>
        )}
        <Method />
      </div>
    </>
  );
}
