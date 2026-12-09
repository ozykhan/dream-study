import type { Metadata } from 'next';
import { isTextKind, type EvalItem, type EvalModelId, type EvalReport, type ModeSummary } from '@dream-study/contract/evals';
import { formatWhen } from '@dream-study/contract/format';
import { BEST_MODEL, FAST_MODEL, formatSeconds, formatUsd, IMAGE_MODELS } from '@dream-study/contract/models';
import { api } from '@/lib/api';

export const metadata: Metadata = { title: 'Evals' };

const pct = (x: number | null) => (x == null ? 'n/a' : `${Math.round(x * 100)}%`);
const secs = (x: number | null) => (x == null ? 'n/a' : `${x.toFixed(1)} s`);

function Method() {
  const fast = IMAGE_MODELS['flux-2-dev'];
  const best = IMAGE_MODELS['gpt-image-2'];
  return (
    <section className="prose">
      <h2>How it is measured</h2>
      <ul>
        <li>
          A fixed set of prompts (<code>apps/api/evals/prompts.json</code>): most ask for specific words on a sign, cover or label, some name a fiddly object,
          and some are plain scenes. Each prompt is rendered once on {fast.label} and once on {best.label}, on fal (runs up to 2026-12-04
          rendered through Singular).
        </li>
        <li>
          The routed rows reuse those renders: for each prompt they take the image from the model the router picked. So the four rows compare
          policies on exactly the same images.
        </li>
        <li>
          Text accuracy: a vision model through Singular transcribes the text in each image, letter by letter, and the transcription is compared
          with the words the prompt asked for (case and punctuation ignored, except a point or comma inside a number). Text in several places,
          such as the lines of a menu, is looked for line by line. &quot;Exact&quot; means every word came out right. Character error rate counts
          the letters that did not.
        </li>
        <li>Time is wall-clock per image through the provider. Cost is its list price per image; neither fal nor Singular returns a cost with an image.</li>
        <li>
          The router is also scored on its own, without rendering anything: a list of labelled prompts, each marked by hand as needing{' '}
          {best.label} or not, run through the rules alone and through the rules plus the classifier.
        </li>
      </ul>
    </section>
  );
}

function ModesTable({ modes }: { modes: ReadonlyArray<ModeSummary> }) {
  const long = modes.some((m) => m.longTextExact != null);
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            <th>Policy</th>
            <th className="num">{long ? 'Short text right' : 'Text exactly right'}</th>
            <th className="num">Character errors</th>
            {long && <th className="num">Long text right</th>}
            {long && <th className="num">Long text errors</th>}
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
              {long && <td className="num">{pct(m.longTextExact ?? null)}</td>}
              {long && <td className="num">{pct(m.longTextCer ?? null)}</td>}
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

const mean = (xs: number[]) => (xs.length ? xs.reduce((s, x) => s + x, 0) / xs.length : null);

/** Cost and wait per image at other shares of prompts that need GPT Image 2, from this run's means. */
function Mixes({ r }: { r: EvalReport }) {
  const fast = r.modes.find((m) => m.mode === 'fast');
  const best = r.modes.find((m) => m.mode === 'best');
  if (!fast?.meanSeconds || !best?.meanSeconds) return null;
  const classified = r.items.map((it) => it.route.classifier).filter((c) => c != null);
  const classifierSeconds = mean(classified.map((c) => (c.ms ?? 0) / 1000));
  const classifierUsd = mean(classified.map((c) => c.costUsd ?? 0));
  const shares = [0, 0.1, 0.25, 0.5, 1];
  return (
    <section className="section">
      <h2>At other mixes</h2>
      <p className="hint">
        This set is mostly text on purpose, so routing saves little on it. What routing saves depends on how many prompts need {IMAGE_MODELS['gpt-image-2'].label}.
        From this run&apos;s averages:
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Prompts that need GPT Image 2</th>
              <th className="num">Cost per image</th>
              <th className="num">Mean render time</th>
            </tr>
          </thead>
          <tbody>
            {shares.map((s) => (
              <tr key={s}>
                <td>{s === 0 ? 'None (FLUX.2 for everything)' : s === 1 ? 'All (GPT Image 2 for everything)' : `${Math.round(s * 100)}%`}</td>
                <td className="num">{formatUsd(s * best.perImageUsd + (1 - s) * fast.perImageUsd)}</td>
                <td className="num">{(s * best.meanSeconds! + (1 - s) * fast.meanSeconds!).toFixed(1)} s</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {classifierSeconds != null && classifierUsd != null && (
        <p className="hint-faint">
          Every row also pays for the classifier, about {classifierSeconds.toFixed(1)} s and {formatUsd(classifierUsd)} a prompt, since it is the safety check too.
        </p>
      )}
    </section>
  );
}

function Shot({ it, model, picked }: { it: EvalItem; model: EvalModelId; picked: boolean }) {
  const r = it.renders[model];
  return (
    <figure className="eval-shot">
      <div className="lane-frame">
        {r.thumb ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img src={r.thumb} alt={`${IMAGE_MODELS[model].label}: ${it.prompt}`} loading="lazy" width={512} height={512} />
        ) : (
          <span className="tile-state">{r.error ?? 'No image'}</span>
        )}
      </div>
      <figcaption>
        <span className="eval-model">
          {IMAGE_MODELS[model].label}
          {picked && <span className="pill">routed</span>}
        </span>
        {isTextKind(it.kind) && r.thumb && (
          <span className={r.exact ? 'eval-read ok' : 'eval-read'}>
            {r.exact ? '✓' : '✗'} {r.read ? `“${r.read}”` : 'no text read'}
          </span>
        )}
        {r.ms != null && <span className="hint-faint">{formatSeconds(r.ms)}</span>}
      </figcaption>
    </figure>
  );
}

function Images({ r }: { r: EvalReport }) {
  return (
    <section className="section">
      <h2>The images</h2>
      <p className="hint">Each prompt on both models. Under each image is what the judge read, and the pill marks the model the router picked.</p>
      <div className="eval-grid">
        {r.items.map((it) => {
          const picked = it.route.classifier?.model ?? it.route.rules.model;
          return (
            <article key={it.id} className="eval-card card">
              <p className="prompt-quote">{it.prompt}</p>
              {it.expected && (
                <p className="hint">
                  Wanted: <b>{it.expected}</b>
                </p>
              )}
              <div className="side-by-side">
                <Shot it={it} model="flux-2-dev" picked={picked === 'flux-2-dev'} />
                <Shot it={it} model="gpt-image-2" picked={picked === 'gpt-image-2'} />
              </div>
              <p className="hint-faint">{it.route.classifier?.reason ?? it.route.rules.reason}</p>
            </article>
          );
        })}
      </div>
    </section>
  );
}

function Router({ r }: { r: EvalReport }) {
  if (!r.router) return null;
  const { router } = r;
  return (
    <section className="section">
      <h2>The router on its own</h2>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>On {router.labeled} labelled prompts</th>
              <th className="num">Right model</th>
              <th className="num">Missed GPT Image 2</th>
              <th className="num">Used it needlessly</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td>Rules only</td>
              <td className="num">{pct(router.rules.accuracy)}</td>
              <td className="num">{router.rules.missedBest}</td>
              <td className="num">{router.rules.needlessBest}</td>
            </tr>
            {router.classifier && (
              <tr>
                <td>Rules and classifier ({r.routerModel})</td>
                <td className="num">{pct(router.classifier.accuracy)}</td>
                <td className="num">{router.classifier.missedBest}</td>
                <td className="num">{router.classifier.needlessBest}</td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="hint-faint">
        The prompts are in <code>apps/api/evals/router-prompts.json</code>, each marked by hand under the app&apos;s policy: {IMAGE_MODELS['gpt-image-2'].label} for a
        fiddly object or three or more people, {IMAGE_MODELS['flux-2-dev'].label} for everything else, text included. The set leans on hard cases, such
        as text that should stay on the fast model, instruments the rules have no word for, and text next to a fiddly object or a group.
        {router.classifierFailures ? ` The classifier gave no answer on ${router.classifierFailures}, so the rules decided those.` : ''}
      </p>
      {router.misses.length > 0 && (
        <details>
          <summary className="hint">
            Where either one got it wrong ({router.misses.length})
          </summary>
          <div className="table-wrap" style={{ marginTop: 8 }}>
            <table>
              <thead>
                <tr>
                  <th>Prompt</th>
                  <th>Should use</th>
                  <th>Rules</th>
                  <th>With classifier</th>
                </tr>
              </thead>
              <tbody>
                {router.misses.map((m) => (
                  <tr key={m.prompt}>
                    <td style={{ whiteSpace: 'normal', minWidth: 240 }}>{m.prompt}</td>
                    <td>{m.label}</td>
                    <td>{m.rules}</td>
                    <td>{m.classifier ?? 'n/a'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </section>
  );
}

function Report({ r }: { r: EvalReport }) {
  const unread = r.items.filter((it) => isTextKind(it.kind)).flatMap((it) => Object.values(it.renders)).filter((x) => x.error?.startsWith('judge:')).length;
  const routed = r.modes.find((m) => m.mode === 'routed');
  const best = r.modes.find((m) => m.mode === 'best');
  const fast = r.modes.find((m) => m.mode === 'fast');
  // "9 of 10": how many judged text prompts came out with every word right on one model.
  const textRight = (model: EvalModelId) => {
    const judged = r.items.filter((it) => isTextKind(it.kind) && it.renders[model]?.exact != null);
    return judged.length ? `${judged.filter((it) => it.renders[model].exact).length} of ${judged.length}` : null;
  };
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
            <span className="label">per image when routed on this set, against {formatUsd(best.perImageUsd)} for GPT Image 2 on everything</span>
          </div>
          <div className="stat card">
            <span className="value">{secs(routed.meanSeconds)}</span>
            <span className="label">mean render time when routed on this set, against {secs(best.meanSeconds)} for GPT Image 2 on everything</span>
          </div>
        </div>
      )}
      {fast && best && textRight('flux-2-dev') && textRight('gpt-image-2') && (
        <p className="notice">
          {IMAGE_MODELS['flux-2-dev'].label} came out exactly right on {textRight('flux-2-dev')} text prompts, and {IMAGE_MODELS['gpt-image-2'].label} on{' '}
          {textRight('gpt-image-2')}, at {(best.perImageUsd / fast.perImageUsd).toFixed(1)} times the price
          {fast.meanSeconds && best.meanSeconds ? ` and ${(best.meanSeconds / fast.meanSeconds).toFixed(1)} times the wait` : ''}. So Auto no
          longer sends text alone to {IMAGE_MODELS['gpt-image-2'].label}: it goes there for a fiddly object or three or more people.
        </p>
      )}
      <ModesTable modes={r.modes} />
      <p className="hint">
        Run {formatWhen(r.ranAt)} on {r.items.length} prompts, judged by {r.judgeModel}, with the images rendered{' '}
        {r.imageProvider === 'fal' ? 'on fal' : 'through Singular'}. It cost {formatUsd(r.spendUsd)}. {r.note}
        {unread > 0 && ` The judge could not read ${unread} of the text images, so they are left out of the text scores.`}
      </p>
      <Mixes r={r} />
      <Router r={r} />
      <Images r={r} />
    </div>
  );
}

export default async function EvalsPage() {
  const { report } = await api((c) => c.evals.latest());
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Evals</h1>
          <p>
            Does routing pay off? The question is whether sending only some prompts to the slow, expensive model keeps its text accuracy while
            costing and waiting closer to the fast one.
          </p>
          <p>
            These runs measure {IMAGE_MODELS['flux-2-dev'].label} and {IMAGE_MODELS['gpt-image-2'].label}, the pair the app used until 2026-12-09.
            That day it moved to {IMAGE_MODELS[FAST_MODEL].label} and {IMAGE_MODELS[BEST_MODEL].label} after a side-by-side run of the newer
            models on the same prompts (<code>npm run eval:models</code>, results in <code>apps/api/evals/results/models-2026-12-09</code>).
          </p>
        </div>
      </div>
      <div style={{ display: 'grid', gap: 24 }}>
        {report ? (
          <Report r={report} />
        ) : (
          <div className="notice">
            Not run yet. The eval needs real calls to fal and Singular (about $1.65 for the full set), so it runs from a machine with the keys:{' '}
            <code>npm run eval</code>.
          </div>
        )}
        <Method />
      </div>
    </>
  );
}
