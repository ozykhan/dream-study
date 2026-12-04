# dream-study

An AI image app in the spirit of Dream, rebuilt on 2026 models. It picks a model for each prompt, says why, shows what each image took in time and money, and measures whether that routing pays off.

Live demo: https://app-production-3a414264.up.railway.app. Anyone can browse; making images needs an access code, and spend is capped per day and in total.

## What it does

- **Create.** A prompt, a style, any aspect ratio, and Enhance (a small model adds detail to a short prompt). While an image renders, the page shows the model, the reason it was picked, and elapsed time against that model's typical time. The result shows its time and cost.
- **Routing.** Most prompts go to FLUX.2 [dev] (about 10-22 s, 2.2 cents), text included. Prompts with an object whose structure is easy to get wrong (an instrument, a bicycle, a clock showing a time, a chess position, a named landmark) or with three or more people go to GPT Image 2 (about 33-42 s, 6.9 cents). Readable text used to send a prompt there too, until the evals below showed FLUX.2 [dev] spelling it right. Rules run first and cost nothing; a classifier (Claude Haiku 5.5) adds what rules can't see and is also the safety check. If the classifier fails, the rules decide. Auto, Fast and Best can be picked by hand, and the reason then says what Auto would have done.
- **Start from a photo.** Edits a photo instead of rendering from nothing: FLUX.2 [dev] edit by default (2.4 cents), Nano Banana 2 (8 cents) when the edit needs text, a fiddly object or three or more people. Text still counts here, because the evals measured rendering from a prompt, not editing a photo. The classifier looks at a small copy of the photo too.
- **Reimagine.** Remakes an old creation with today's models, with a before-and-after wipe. A small vision model first lists what the old image got wrong (garbled lettering, a malformed instrument, tangled hands), and the edit model is asked to fix exactly those things while keeping the composition.
- **Gallery with albums.** There are no accounts: a browser's creations and albums belong to that browser.
- **Lab.** One prompt on both models side by side, with what Auto would have picked.
- **Evals.** Text accuracy, time and cost for each routing policy, on fixed prompts. See below.

## What was measured

All of it on 2026-12-04, through the same code the app runs.

- **The comparison.** Three prompts that older image models get wrong (a shop sign that says OPEN LATE, an old man's hands on an oud, two people under an umbrella), saved from the Dream app and rendered on FLUX.2 [dev] and GPT Image 2 through Singular. Dream made each in 5-8 s. FLUX.2 took 14.0-18.6 s and GPT Image 2 took 35.7-101.7 s. The images and notes are in `seed/` and load into the Lab and Reimagine on first start.
- **The probe** (`evals/results/probe-2026-12-04.json`). FLUX.2 [dev] renders 1280x720 and 864x1152 exactly and GPT Image 2 renders 1536x1024, so every aspect ratio works. The classifier answers with parseable JSON in about 2-4 s, and it can look at a photo.
- **Reimagine, first try** (`seed/first-try/`). Asked only to remake each Dream image with today's quality, both fal edit models handed it back almost unchanged: the same flaws, and in four of six the Dream watermark too. That is why Reimagine now asks a critic what to fix.
- **Reimagine with the critic** (`seed/`). Small fixes worked. Told to remove the stray swirl before OPEN LATE, Nano Banana 2 did, and left out the watermark, though the chalkboards inside still read as gibberish; FLUX.2 edit blanked those chalkboards but kept the swirl and redrew the man at the table. Fixes to structure did not. On the oud, Nano Banana 2 changed nothing but the watermark, and FLUX.2 edit gave the instrument a shorter neck and a soundhole but moved the framing up to the man's face and added a third hand. On the umbrella the critic found nothing to fix, FLUX.2 edit kept the tangled hands, and fal turned the Nano Banana 2 edit down for moderation. So a remake is on show only where it was checked by eye and came out better than the Dream image, which so far is the shop sign. The other two show the version rendered again from the prompt.
- **The evals** (`evals/results/latest.json`, shown on the Evals page). 22 prompts rendered once on each model: 10 with a few words of text (a sign, a mug, a cake, a book cover), 6 with longer text (a full sentence, a menu with prices, a jar label, Turkish letters), 3 fiddly objects and 3 plain scenes. A vision model reads the text back, and each routing policy is scored on the same images. FLUX.2 [dev] got all 10 short texts and 5 of the 6 long ones exactly right; its one slip was writing the menu's prices with commas (3,50 for 3.50). GPT Image 2 got all 16, at three times the price and more than twice the wait (38.0 s against 16.4 s on average). It also added text nobody asked for to 10 of the 16 (signs in the background, a tagline and an invented author on the book cover, a Coca-Cola cooler at the gas station). That looks natural, but it is more to check and can bring in a real brand; FLUX.2 [dev] did it twice. On the oud, GPT Image 2 drew a convincing instrument and FLUX.2 did not; the bicycle and the chess board came out fine on both.
- **What changed because of them.** Text alone no longer sends a prompt to GPT Image 2. On these 22 prompts the old policy sent 86% there, for 35.6 s and 6.3 cents an image on average. The new one sends 23% (the oud, the bicycle, the chess board, a crowd holding a protest sign and a poster with hot air balloons), for 22.0 s and 3.2 cents, with the same short-text score and the menu's commas as the one slip. The hot air balloons were the classifier's call, and FLUX.2 drew them fine. The rule for three or more people is not measured yet: the judge reads text, and nothing here counts people or checks their hands.
- **The router on its own.** On 46 hand-labelled prompts, labelled for the new policy, the rules alone picked the right model 42 times and the rules with the classifier 46 times. The classifier caught what the rules have no word for: a violinist, a clock tower at ten past three, a clock face at a quarter to nine and the Hagia Sophia.

## Guardrails

The demo is public, so a stranger finding it must not cost money.

- Making images needs an access code (`ACCESS_CODES`). Without one the app is browse-only.
- Hard caps on spend, per provider, per UTC day and in total. Renders in flight count at their price before they finish, so a burst can't slip past a cap.
- A limit on images per visitor and per IP per rolling hour, and on renders in flight app-wide.
- A word check and the classifier turn down unsafe prompts before anything is spent, and the image models have their own filters. Edits that ask to remove a watermark or credit are turned down.
- Uploads are re-encoded, which drops location and camera metadata. Photos go to fal inline, with fal's payload storage turned off.

## Providers

- **[Singular](https://singular.impossibuild.ai)**, an OpenAI-compatible gateway, for rendering from a prompt (FLUX.2 [dev], GPT Image 2) and for the small chat model (routing, Enhance, the critic, the eval judge). Its image responses carry no cost, so the app counts catalog prices.
- **[fal](https://fal.ai)** for anything that starts from an image, because Singular takes no image input yet: `/v1/images/edits` answers 501, and a request over about 2 MB gets 413. The app uses fal's queue API, so a slow edit never holds a connection open.

## Run it locally

Needs Node 22.

```bash
npm ci
cp .env.example .env    # add your own keys there; .env is gitignored
npm run dev             # http://localhost:3000
```

Without `DATABASE_URL` it uses an embedded Postgres (PGlite) under `.data/`. Migrations run on start.

To try it without keys or spend, run the mocks the tests use:

```bash
npm run mock-singular   # mock Singular on :4010 and mock fal on :4011
SINGULAR_BASE_URL=http://127.0.0.1:4010/v1 SINGULAR_API_KEY=test-key \
FAL_QUEUE_URL=http://127.0.0.1:4011 FAL_KEY=test-fal-key ACCESS_CODES=demo-code npm run dev
```

## Scripts that make real calls

Each reads keys from `.env` and prints what it spent.

| Script | What it does | Cost |
|---|---|---|
| `npm run probe` | Checks sizes, the classifier and the classifier with a photo | about $0.12 |
| `npm run reimagine-seeds` | Remakes the three Dream images on both fal edit models, with the critic | about $0.31 on fal |
| `npm run eval` | The full eval. `-- --dry-run` prints the plan, `-- --only id,id` runs a few prompts. Resumes on the same day without paying twice, and stops at `EVAL_MAX_USD` (default $2.10) | about $2 |
| `npm run eval:router` | Scores the router alone on the labelled prompts | under a cent |

## Tests

```bash
npm test             # app and comparison tool, against the mocks
npm run typecheck    # tsc
npm run lint         # Effect's diagnostics (@effect/language-service)
```

They run against mock Singular and fal servers that answer the way the real ones did on 2026-12-04: routing and its fallback, safety, the spend caps and rate limits, photo edits and fal's failure modes, Reimagine with and without the critic, the seed data, albums and the Lab. The comparison tool's tests run too.

## Layout

- `app/`, `components/`: the pages and API routes (Next.js 16).
- `lib/router.ts`: rules, classifier and the model choice. `lib/render.ts`: the render and edit jobs. `lib/critic.ts`: what Reimagine asks to fix. `lib/budget.ts`: caps and limits.
- `lib/singular.ts`, `lib/fal.ts`: the two provider clients, with their errors mapped to plain messages.
- `evals/`: the prompts, the labelled router set and the scripts. `seed/`: the comparison images and the remakes.
- `compare/`: the first step of this study, below.

The server code is TypeScript on [Effect](https://effect.website) 4. The database, the two provider clients and the background jobs are Effect services (`Db`, `Singular`, `Fal`, `Jobs`), put together in `lib/runtime.ts`; route handlers and pages run their Effects through that one runtime. Errors are typed: a provider failure is a `SingularError` or `FalError`, a request the app turns down is a `Refusal` that `lib/http.ts` turns into its JSON answer, and anything else is a 500. Settings come from `lib/config.ts` (Effect `Config`), and request bodies and model answers are checked with Effect `Schema`. The scripts in `scripts/` and `evals/` run on the same services through `scripts/runtime.ts`.

## Deploying

It runs as one Node service with Postgres. On Railway: a Postgres database, this repo as the service (`npm run build`, then `npm start`), `DATABASE_URL` from the database, and the variables in `.env.example`. Set the keys and `ACCESS_CODES` last, in the service's variables.

The live demo is served from Vercel in front of Railway: a Vercel project with its root directory set to `vercel-proxy/` forwards every request to the Railway service, so Vercel holds no keys and the app, its keys and the database stay on Railway. Vercel's CDN keeps the responses the app marks cacheable (images and built assets).

The whole app can also run on Vercel itself: import the repo as a Next.js project. `vercel.json` runs the functions in Frankfurt (`fra1`); put the database near there. Add `DATABASE_URL` (a Postgres the internet can reach; the app asks for TLS unless the URL sets `sslmode`) and the variables in `.env.example`, for Production only, so preview deploys can't spend. A preview without `DATABASE_URL` runs on an in-memory database. What differs from a long-running server:

- Renders run after the response through Next's `after()`, so each one has the function's max duration (300 s on Hobby). A render still pending after 6 minutes was cut off and is marked failed.
- Vercel takes request bodies up to 4.5 MB, so the browser re-encodes photos over 4 MB as a 2048 px JPEG before sending them.
- Migrations, the seed comparison and the eval report are read from disk, so `next.config.ts` traces them into every function.

## The comparison tool

`compare/` renders one prompt side by side: a Dream screenshot (Dream has no public API, so these were saved by hand) next to two models through Singular, with time and cost. It is TypeScript, run with `tsx`, and calls the providers through Effect's HTTP client; the page (`compare/public/app.js`) is plain browser JavaScript, served as it is.

```bash
npm run compare:models singular   # list Singular's image models
npm run compare                    # http://127.0.0.1:8787
npm run compare:snapshot           # a static copy under out/snapshot/
npm run compare:probe-edits -- <model id> photo.png "Replace the background"
```

The models are set in `compare/lanes.json` and the prompts in `compare/presets.json`. `compare/dream/README.md` says how the Dream screenshots were made.
