import type { Metadata } from 'next';
import Link from 'next/link';
import { BEST_EDIT_MODEL, BEST_MODEL, EDIT_MODELS, FAST_EDIT_MODEL, FAST_MODEL, IMAGE_MODELS, TOOL_MODEL, TOOL_MODELS } from '@dream-study/contract/models';
import { getSettings } from '@/lib/api';

export const metadata: Metadata = { title: 'About' };

export default async function AboutPage() {
  const fast = IMAGE_MODELS[FAST_MODEL];
  const best = IMAGE_MODELS[BEST_MODEL];
  const fastEdit = EDIT_MODELS[FAST_EDIT_MODEL];
  const bestEdit = EDIT_MODELS[BEST_EDIT_MODEL];
  const cutout = TOOL_MODELS[TOOL_MODEL.cutout];
  // The pair the app used until 2026-12-09, which the first comparison and the Evals page measured.
  const earlierFast = IMAGE_MODELS['flux-2-dev'];
  const earlierBest = IMAGE_MODELS['gpt-image-2'];
  const { hourlyImageLimit, routerModel, repoUrl } = await getSettings();
  return (
    <>
      <div className="page-head">
        <div>
          <h1>About</h1>
          <p>A study of what the Dream app could be with today&apos;s image models, built as a working app rather than a mock-up.</p>
        </div>
      </div>
      <div className="prose">
        <h2>What it keeps from Dream, and what it changes</h2>
        <ul>
          <li>The same flow: write a prompt, pick a style, pick a shape, press Create. Enhance rewrites the prompt with more visual detail first.</li>
          <li>
            Each prompt goes to the model that suits it, and every image is made on fal. {fast.label} by {fast.maker} makes most images in about {fast.measuredSeconds[0]}-
            {fast.measuredSeconds[1]} s. {best.label} by {best.maker} takes {best.measuredSeconds[0]}-{best.measuredSeconds[1]} s, so it is only
            used when the image needs a fiddly object such as a
            musical instrument, or three or more people. Text used to send an image there too, until the <Link href="/evals">evals</Link> showed{' '}
            {earlierFast.label} spelling it right nearly every time, sentences and Turkish letters included; {fast.label} spelled every word right
            when the app moved to it on 2026-12-09. Every image says which model made it, why and how long it took.
          </li>
          <li>
            Start from a photo: upload one and say what to change. Edits are routed the same way: {fastEdit.label} for most edits, {bestEdit.label} by {bestEdit.maker} when the
            edit needs readable text, a fiddly object or three or more people. The classifier also looks at the photo.
          </li>
          <li>Every aspect ratio is available on every image.</li>
          <li>A gallery with albums. There are no accounts: a browser&apos;s creations and albums belong to that browser.</li>
          <li>
            <Link href="/reimagine">Reimagine</Link> remakes an old creation with today&apos;s model and shows the two with a before-and-after wipe.
            A small model first looks at the old image and lists what it got wrong, such as garbled lettering or a malformed instrument, and the
            edit model is asked to fix exactly those things while keeping the composition. Asked only to make it better, both edit models handed
            the image back almost unchanged. With the list, small fixes work: Nano Banana 2 took a stray mark off a sign. Asked to fix the
            structure of an instrument or a hand, the edit models left it as it was or broke something else, so for those Dream images the
            version on show is rendered again from the prompt. A reason for someone who made images years ago to come back.
          </li>
          <li>
            The <Link href="/lab">Lab</Link> renders one prompt on both models side by side, and the <Link href="/evals">Evals</Link> measure
            whether routing is worth it.
          </li>
        </ul>

        <h2>What the first comparison showed</h2>
        <p>
          On 2026-12-04 three prompts that older image models get wrong went through the Dream app (V4 Models, Realistic v4) and through
          Singular. Dream was the fastest at 5-8 s and handled the plain photo well, but slipped on the sign&apos;s text and drew the oud as a
          lute and guitar mix. {earlierFast.label} fixed the text. {earlierBest.label} also got the oud and the Istanbul street right. The Lab shows all
          three side by side.
        </p>

        <h2>How it routes</h2>
        <ul>
          <li>Rules first, at no cost: quoted words, words after &quot;that says&quot; and similar, runs of capitals, a list of instruments and other fiddly objects, and counts of people.</li>
          <li>
            Then a small chat model through Singular ({routerModel}) reads the prompt for text to render, specific objects and the number of
            people, and checks it is safe to make. If it does not answer, the rules decide.
          </li>
          <li>You can override it with Fast or Best, and the reason then says what auto would have done.</li>
          <li>Photo edits go through the same rules and classifier, choosing between {fastEdit.label} and {bestEdit.label}.</li>
          <li>
            The models changed on 2026-12-09, after a side-by-side run of the newer ones on the same prompts and photos: {fast.label} replaced{' '}
            {earlierFast.label}, {best.label} replaced {earlierBest.label}, {bestEdit.label} replaced Nano Banana 2 for edits with words, and{' '}
            {cutout.label} cuts out, keeping one named thing when the chat asks for it. Images made before keep the model that made them.
          </li>
        </ul>

        <h2>Guardrails</h2>
        <ul>
          <li>The whole app sits behind an access code, and the backend refuses every page&apos;s data without it.</li>
          <li>
            Hard caps on spend, a day and in total, on fal, which pays for every image, and on Singular for the chat model. Renders in flight
            count at their full estimate, so the caps hold even under load.
          </li>
          <li>At most {hourlyImageLimit} images an hour per browser and per IP address.</li>
          <li>A word check and the classifier block unsafe prompts before anything is spent; the image models have their own filters too.</li>
        </ul>

        <h2>Why every image is made on fal</h2>
        <ul>
          <li>
            Singular takes no image input. <code>POST /v1/images/edits</code> answers HTTP 501 (&quot;endpoint not offered by this gateway&quot;),
            and an upload over about 2 MB gets HTTP 413. So photo edits and Reimagine always went through fal.
          </li>
          <li>
            Images from a prompt went through Singular until 2026-12-04. Now they are made on fal too, so one provider and one budget pay for
            every image, and Singular runs only the chat model: the chat on Create, the classifier, Enhance and the critic.
          </li>
          <li>{best.label} runs at medium quality on fal.</li>
        </ul>

        <h2>How it is built</h2>
        <p>
          Two parts. The pages are Next.js 16 and React 19, on Vercel, and hold no keys. The backend is an Effect HTTP API on Railway, with
          Postgres through Drizzle (images are stored in the database); it holds the keys, the access codes and the spend caps. Renders run in
          the backend after the request returns, and the page polls for them. The API is described in one typed contract that both parts
          import, with its <a href="/api/docs">reference here</a>. Images are made through fal&apos;s queue API, with photos sent and images
          returned inline and payload storage off, so nothing is kept on fal. Tests run against a mock Singular, a mock fal and an in-memory
          Postgres.{' '}
          <a href={repoUrl}>Source code</a>.
        </p>
      </div>
    </>
  );
}
