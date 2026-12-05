# dream-study

An AI image app in the spirit of Dream, rebuilt on 2026 models. It picks a model for each prompt, says why, shows what each image took in time and money, and measures whether that routing pays off.

Live demo: https://dream-study-vercel-proxy.vercel.app. It opens with an unlock screen that asks for an access code, and spend is capped per day and in total.

## What it does

- **Create, as a chat.** One conversation with an image agent: describe an image, ask for a change to the last one, name a setting ("make it 16:9"), or ask why a model was picked. For each message a small model (Claude Haiku 5.5, about $0.0005 a call) picks an action (a new image, an edit, a set to choose from, a change of chips, a question, or an answer in words), writes the prompt and replies in a sentence. It acts on its best guess and offers the other reading as one tap ("Edit the lighthouse instead"); the one question it may ask is how many images to make (see "The agent's steps"). Under the input sit + (attach a photo), the Style, Aspect and Model chips and Send; clicking an earlier image makes it the one to change. Each image turn shows the model, the reason routing picked it, the time and cost, and the prompt that was sent. When a message leans on a named look the agent can't picture well ("a fox in the aesthetics of Dune"), it asks for one web search, reads the results and writes the prompt from the traits it found (palette, light, architecture, costume, mood) in its own words, without the title, characters or quotes; the turn says "Searched the web for ..." and links three of the pages. Chats are threads: "New thread" (in the threads rail on the left, or the profile menu) starts one, the rail lists the recent ones by their first message, and a message sent in an older thread brings it back to the top; the images stay in the Gallery. On phones the rail is a drawer and the three chips fold into one "Style · ratio" chip that opens them, with the price of the next image. The look is a plum-black theme with Inter, JetBrains Mono and an Instrument Serif wordmark, with its own name, text, icons and style thumbnails (rendered on fal by `npm run style-thumbs`, about $0.17).
- **Directions.** A brief can be explored instead of rendered once. Ask for directions, routes or options ("three directions for a poster of a small tea brand"), or switch Directions on in the bar, and the agent answers with three routes (two to four when the message names a number): each has a name, the thought behind it in a sentence and its own prompt, and they render side by side through the same routing, about 3.6 cents for three on FLUX.2 [dev]. "Go with this" on a route makes the thread follow it: that calls no model and renders nothing, the agent is told the route with every later message and writes new images in it, and asking for directions again gives three frames of that route (a wide scene, a close detail, the subject in use). A change after a set has to name a route or click one; when it names none, the agent asks which instead of changing one at random. Tried once with the real agent (2026-12-05): a tea poster brief came back in 17.8 s as three routes (a photograph in morning light, an ink wash landscape, cut paper), each image about 45 s on FLUX.2 [dev], 3.6 cents for the set.
- **The agent's steps.** The agent works in a short loop instead of one guess. Singular's chat endpoint is called with messages only, so there are no native tool calls: the agent answers one JSON object, and the server runs what it names and, for a search or a look, calls it again with the result (at most two extra calls for a message, each counted against the same caps). Three things came with the loop. It can ask: the first time a thread asks for an image or a change without naming a number, it asks once whether one image or a few to compare are wanted, with two to four answers to tap, renders nothing until the answer comes, then carries out the request and keeps to that number for the thread (a number in a later message wins). It can make takes: with a photo attached or an image clicked, the Directions chip reads Takes and the agent makes two to four versions of the same change side by side, each a normal edit through routing, with the limits checked for the whole set; "Go with this" on a take makes later changes apply to that one. It can look: before it answers a question about an image it made ("did the sign come out right?"), it can ask to see that image once, gets a small copy, and the turn says "Looked at the ... image". Built and tested on mocks; the real model has not run these rules yet.
- **Routing.** Every image is made on fal. Most prompts go to FLUX.2 [dev] (1.2 cents), text included. Prompts with an object whose structure is easy to get wrong (an instrument, a bicycle, a clock showing a time, a chess position, a named landmark) or with three or more people go to GPT Image 2 at medium quality (about 6 cents). Through Singular, where they were measured, they took about 10-22 s and 33-42 s; times on fal are not measured yet, and the app shows real ones once six renders of a model have finished. Readable text used to send a prompt there too, until the evals below showed FLUX.2 [dev] spelling it right. Rules run first and cost nothing; a classifier (Claude Haiku 5.5) adds what rules can't see and is also the safety check. If the classifier fails, the rules decide. Auto, Fast and Best can be picked by hand, and the reason then says what Auto would have done.
- **Edits.** A photo attached with +, or an earlier image clicked or named in the chat, is edited instead of rendering from nothing. An edit keeps the shape of what it edits unless the message names a ratio: FLUX.2 [dev] edit by default (2.4 cents), Nano Banana 2 (8 cents) when the edit needs text, a fiddly object or three or more people. Text still counts here, because the evals measured rendering from a prompt, not editing a photo. The classifier looks at a small copy of the photo too.
- **Marked edits.** "Mark" on an image (or "Mark an area" in its full-size view, or on an attached photo) opens it large with a brush, a box and points, plus undo and clear; on phones the tools sit along the bottom and a finger draws. The next message then changes only the marked area. The agent is told where the marks are and how big, writes what the area should show, and says whether the marks are on the thing to change (fix, remove, recolour) or a spot to add something. A point on a thing goes to SAM 3 first (`fal-ai/sam-3/image`, half a cent) to pick that thing out; if that fails, a circle around the point stands in. The server paints the marks into a mask, grows it a little, crops around it with context (about 1 MP, so a small area gets more pixels), and sends the crop and its mask to an inpainting model: FLUX.1 Fill [pro] (`fal-ai/flux-pro/v1/fill`, 5 cents) by default, GPT Image 2 with a mask (`openai/gpt-image-2/edit`, about 8 cents) when the area needs text or a fiddly object. The answer is pasted back inside the mask with a soft edge, so the rest of the image stays as it was. Neither mask model nor SAM 3 has been measured in this app yet.
- **Moodboards.** A Moodboard tab next to Create holds shared boards: images pinned from Create or the Gallery, uploaded references and direction notes, with filters by kind and a palette of five colours taken from the images (k-means over small thumbnails with sharp, so it costs nothing). One image can be the hero anchor. A board is attached to a thread from the board chip in Create's bar, or with "Use in Create" on the board, which opens a new thread with it. While a thread has a board, the agent gets a short text brief of it with each message (name, palette, hero, captions and notes) and writes new images in that look, following its palette, light, textures and notes, while the subject stays the visitor's. The brief adds no calls per message. Each uploaded reference is read once by Claude Haiku 5.5 (about $0.0002) for a caption, a kind and a safety check; an unsafe one is removed.
- **Reimagine.** Remakes an old creation with today's models, with a before-and-after wipe. A small vision model first lists what the old image got wrong (garbled lettering, a malformed instrument, tangled hands), and the edit model is asked to fix exactly those things while keeping the composition.
- **Gallery with albums.** There are no accounts: a browser's creations and albums belong to that browser.
- **Lab.** One prompt on both models side by side, with what Auto would have picked.
- **Evals.** Text accuracy, time and cost for each routing policy, on fixed prompts. See below.

## What was measured

All of it on 2026-12-04, through the same code the app runs. The images from a prompt were rendered through Singular then, at its prices (FLUX.2 [dev] 2.2 cents, GPT Image 2 6.9 cents); the app now makes the same two models on fal.

- **The comparison.** Three prompts that older image models get wrong (a shop sign that says OPEN LATE, an old man's hands on an oud, two people under an umbrella), saved from the Dream app and rendered on FLUX.2 [dev] and GPT Image 2 through Singular. Dream made each in 5-8 s. FLUX.2 took 14.0-18.6 s and GPT Image 2 took 35.7-101.7 s. The images and notes are in `apps/api/seed/` and load into the Lab and Reimagine on first start.
- **The probe** (`apps/api/evals/results/probe-2026-12-04.json`). FLUX.2 [dev] renders 1280x720 and 864x1152 exactly and GPT Image 2 renders 1536x1024, so every aspect ratio works. The classifier answers with parseable JSON in about 2-4 s, and it can look at a photo.
- **Reimagine, first try** (`apps/api/seed/first-try/`). Asked only to remake each Dream image with today's quality, both fal edit models handed it back almost unchanged: the same flaws, and in four of six the Dream watermark too. That is why Reimagine now asks a critic what to fix.
- **Reimagine with the critic** (`apps/api/seed/`). Small fixes worked. Told to remove the stray swirl before OPEN LATE, Nano Banana 2 did, and left out the watermark, though the chalkboards inside still read as gibberish; FLUX.2 edit blanked those chalkboards but kept the swirl and redrew the man at the table. Fixes to structure did not. On the oud, Nano Banana 2 changed nothing but the watermark, and FLUX.2 edit gave the instrument a shorter neck and a soundhole but moved the framing up to the man's face and added a third hand. On the umbrella the critic found nothing to fix, FLUX.2 edit kept the tangled hands, and fal turned the Nano Banana 2 edit down for moderation. So a remake is on show only where it was checked by eye and came out better than the Dream image, which so far is the shop sign. The other two show the version rendered again from the prompt.
- **The evals** (`apps/api/evals/results/latest.json`, shown on the Evals page). 22 prompts rendered once on each model: 10 with a few words of text (a sign, a mug, a cake, a book cover), 6 with longer text (a full sentence, a menu with prices, a jar label, Turkish letters), 3 fiddly objects and 3 plain scenes. A vision model reads the text back, and each routing policy is scored on the same images. FLUX.2 [dev] got all 10 short texts and 5 of the 6 long ones exactly right; its one slip was writing the menu's prices with commas (3,50 for 3.50). GPT Image 2 got all 16, at three times the price and more than twice the wait (38.0 s against 16.4 s on average). It also added text nobody asked for to 10 of the 16 (signs in the background, a tagline and an invented author on the book cover, a Coca-Cola cooler at the gas station). That looks natural, but it is more to check and can bring in a real brand; FLUX.2 [dev] did it twice. On the oud, GPT Image 2 drew a convincing instrument and FLUX.2 did not; the bicycle and the chess board came out fine on both.
- **What changed because of them.** Text alone no longer sends a prompt to GPT Image 2. On these 22 prompts the old policy sent 86% there, for 35.6 s and 6.3 cents an image on average. The new one sends 23% (the oud, the bicycle, the chess board, a crowd holding a protest sign and a poster with hot air balloons), for 22.0 s and 3.2 cents, with the same short-text score and the menu's commas as the one slip. The hot air balloons were the classifier's call, and FLUX.2 drew them fine. The rule for three or more people is not measured yet: the judge reads text, and nothing here counts people or checks their hands.
- **The router on its own.** On 46 hand-labelled prompts, labelled for the new policy, the rules alone picked the right model 42 times and the rules with the classifier 46 times. The classifier caught what the rules have no word for: a violinist, a clock tower at ten past three, a clock face at a quarter to nine and the Hagia Sophia.

## Guardrails

The demo is public, so a stranger finding it must not cost money.

- The whole app needs an access code (`ACCESS_CODES`). A browser without the cookie that POST /api/unlock sets lands on the unlock screen (`apps/web/proxy.ts`), and the backend answers every endpoint but the session ones and the image bytes with 403. Taking a code out of `ACCESS_CODES` locks every browser that used it.
- Hard caps on spend, per provider, per UTC day and in total: fal pays for every image (`FAL_DAILY_SPEND_CAP_USD`, `FAL_TOTAL_SPEND_CAP_USD`) and Singular for the chat model (`DAILY_SPEND_CAP_USD`, `TOTAL_SPEND_CAP_USD`). Renders in flight count at their price before they finish, so a burst can't slip past a cap. Without a fal key the app makes nothing.
- A limit on images per visitor and per IP per rolling hour, on chat messages per visitor per hour (`HOURLY_MESSAGE_LIMIT`), and on renders in flight app-wide.
- A chat message is checked against the caps and limits before the agent is called, and starts at most one image. The one exception is a set of directions, of at most four images: with the Directions switch its whole cost and count are checked before the agent is called, and when the agent picks it from the words, before any of it starts, so a set never renders in part because a cap ran out midway. The agent call is logged and counts toward the Singular caps. The agent's rewritten prompt goes through the same routing and safety check as a typed one, and a message the word check turns down never reaches the agent.
- Web searches have their own limits: one per message, `SEARCH_HOURLY_LIMIT` per visitor (10) and `SEARCH_DAILY_LIMIT` across the app (50). A repeat of a query within 7 days reuses its results. Each search is logged at Tavily's paid price ($0.008), and on Tavily's free plan (1,000 a month, no card) the provider refuses once they are used up. A failed or refused search never stops a message: the agent's first answer stands.
- Moodboard references: each upload is checked against the Singular caps before it is read, and a visitor can add 20 an hour. A visitor has at most 30 boards of 48 pins.
- A word check and the classifier turn down unsafe prompts before anything is spent, and the image models have their own filters. Edits that ask to remove a watermark or credit are turned down.
- Uploads are re-encoded, which drops location and camera metadata. Photos go to fal inline, with fal's payload storage turned off.

## Providers

- **[fal](https://fal.ai)** for every image. From a prompt: FLUX.2 [dev] (`fal-ai/flux-2`, $0.012 a megapixel) and GPT Image 2 (`openai/gpt-image-2`, billed by tokens; the app asks for medium quality, about $0.06 at 1024x1024, where fal's default high would be about $0.21). Both render every aspect ratio at an exact size, so nothing is cropped. From a photo: FLUX.2 [dev] edit and Nano Banana 2. A marked area: FLUX.1 Fill [pro] and GPT Image 2 edit with a mask, with SAM 3 to pick out the thing under a point. The app uses fal's queue API, so a slow render never holds a connection open. fal returns no cost with an image, so the app counts list prices.
- **[Singular](https://singular.impossibuild.ai)**, an OpenAI-compatible gateway, for the small chat model only (the chat agent, routing, Enhance, the critic, the eval judge). Until 2026-12-04 it rendered the images from a prompt too; it takes no image input (`/v1/images/edits` answers 501, and a request over about 2 MB gets 413), which is why edits were on fal from the start.
- **[Tavily](https://tavily.com)** for the chat agent's web searches, because Singular's API has no web search and its tool calling holds for one turn only. Basic search, 5 results, safe search on.

## Run it locally

Needs Node 22.

```bash
npm ci
cp .env.example .env    # add your own keys there; .env is gitignored
npm run dev             # the backend on :4000 and the frontend on http://localhost:3000
```

`npm run dev:api` and `npm run dev:web` start one of the two. Without `DATABASE_URL` the backend uses an embedded Postgres (PGlite) under `apps/api/.data/`. Migrations run on start.

To try it without keys or spend, run the mocks the tests use:

```bash
npm run mock-singular   # mock Singular on :4010, mock fal on :4011 and mock Tavily on :4012
SINGULAR_BASE_URL=http://127.0.0.1:4010/v1 SINGULAR_API_KEY=test-key \
FAL_QUEUE_URL=http://127.0.0.1:4011 FAL_KEY=test-fal-key \
TAVILY_BASE_URL=http://127.0.0.1:4012 TAVILY_API_KEY=tvly-test-key ACCESS_CODES=demo-code npm run dev
```

The mock agent answers by simple word rules, enough to try every action; "a fox in the aesthetics of Dune" runs a mock search. `MOCK_DELAY_MS=7000 npm run mock-singular` holds each image that long, so render times and progress look real. `MOCK_ASK_FIRST=1` makes the mock agent ask how many images before the first one in a thread; "Look at the fox" makes it look at that image before answering.

## Scripts that make real calls

Each reads keys from `.env` and prints what it spent.

| Script | What it does | Cost |
|---|---|---|
| `npm run probe` | Renders three sizes on each model on fal and times them, then checks the classifier and the classifier with a photo (`-- --no-images` for the classifier only) | about $0.22 |
| `npm run probe:marks` | Checks marked edits on fal before they go live: SAM 3 on a point (named and unnamed), FLUX.1 Fill [pro] on a brushed spot and on a picked-out object, GPT Image 2 with a mask on a boxed sign. Saves the crops, masks, answers and results next to the report | about $0.20 |
| `npm run reimagine-seeds` | Remakes the three Dream images on both fal edit models, with the critic | about $0.31 on fal |
| `npm run style-thumbs` | Renders the style thumbnails in `apps/web/public/styles/` on fal, skipping styles that have one (`-- --only id,id` or `-- --force` to redo) | $0.012 a style, at most $0.25 a run |
| `npm run eval` | The full eval. `-- --dry-run` prints the plan, `-- --only id,id` runs a few prompts. Resumes on the same day without paying twice, and stops at `EVAL_MAX_USD` (default $2.10) | about $1.65 (images on fal) |
| `npm run eval:router` | Scores the router alone on the labelled prompts | under a cent |

## Tests

```bash
npm test             # the backend's API and the comparison tool, against the mocks
npm run typecheck    # tsc, in every workspace
npm run lint         # Effect's diagnostics (@effect/language-service), in every workspace
npm run build:web    # next build of the frontend
```

The API tests call the backend over HTTP, as the frontend does, and run against mock Singular and fal servers that answer the way the real ones did on 2026-12-04: routing and its fallback, safety, the spend caps and rate limits, photo edits and fal's failure modes, the chat (each action, targets, the one-tap alternative, the fallback when the agent fails, and every limit refusing before the agent is called), directions (a set of routes through routing, going with one without a model call, frames inside the chosen route, a route the word rules block left out, and the limits counted for the whole set), the agent's steps (asking how many and carrying out the answer, a question about a photo, takes of a photo and of an earlier image with the limits for the whole set, "which one?" answered by a tap, one look at an image, and the first answer standing when a look fails), marked edits (the mask and crop maths, only the marked area changing, SAM 3 and its fallback, GPT Image 2 for text, marks on a photo, and bad marks refused before spending), web search (the second agent call, the cache, each search limit, and the first answer standing when a search fails), Reimagine with and without the critic, the seed data, albums and the Lab. The comparison tool's tests run too.

## Layout

An npm workspace with three parts that deploy apart, and the contract between them.

- `packages/contract/`: the API as one [Effect](https://effect.website) `HttpApi` definition (`src/api.ts`): every endpoint, what it takes, what it answers and how it fails. Also the shapes it sends (`views.ts`, `evals.ts`) and the data both sides show (models, styles, aspect ratios, presets). Both apps import it, so a change to an endpoint is a type error on whichever side has not caught up.
- `apps/api/`: the backend, an Effect HTTP server. It holds the keys, the database, the access codes, the spend caps and the rate limits. `src/http/` implements the contract, one file per group; `src/router.ts` has the rules, the classifier and the model choice; `src/render.ts` the render and edit jobs; `src/critic.ts` what Reimagine asks to fix; `src/agent.ts` the chat agent's prompt and how its answer becomes one action; `src/budget.ts` the caps and limits; `src/search.ts` the agent's web search and its limits; `src/singular.ts` and `src/fal.ts` the provider clients. Also `evals/` (prompts, the labelled router set and the scripts), `seed/` (the comparison images and the remakes) and `scripts/`. The API's reference page is at `/api/docs`, from the contract's OpenAPI description.
- `apps/web/`: the frontend, Next.js 16 and React 19. It holds no keys and no database. Pages render on the server and call the backend through the typed client the contract gives (`lib/api.ts`), passing on the browser's cookies; the browser's own calls go to `/api/*`, which Next forwards to the backend, so cookies stay on one domain.
- `compare/`: the first step of this study, below.

In the backend, the database, the two provider clients and the background jobs are Effect services (`Db`, `Singular`, `Fal`, `Jobs`), put together in `src/runtime.ts`. Errors are typed: a provider failure is a `SingularError` or `FalError`, a request the backend turns down is a `Refusal` that becomes one of the contract's errors (400, 403, 429 and so on, each with a message the page can show), and anything else is a 500. Settings come from `src/config.ts` (Effect `Config`), and request bodies and model answers are checked with Effect `Schema`. The scripts in `scripts/` and `evals/` run on the same services through `scripts/runtime.ts`.

## Deploying

The backend and the frontend deploy apart, both from `main`.

- **Backend on Railway.** A Postgres database, and this repo as a service with the root directory at the repo root. `npm run build` type checks the backend and `npm start` runs it; Railway sets `PORT`. Add `DATABASE_URL` from the database and the variables in `.env.example`, keys and `ACCESS_CODES` last. A browser that opens one of the backend's own pages is sent to the same page on the frontend (`WEB_URL`).
- **Frontend on Vercel.** A Next.js project with its root directory at `apps/web`. It needs no variables: `apps/web/.env.production` names the backend (`API_URL`), which is not a secret, and `apps/web/vercel.json` installs only the frontend's packages. Requests to `/api/*` go on to the backend, and Vercel's CDN keeps what the backend marks cacheable, such as images. `apps/web/vercel.json` runs the pages in Frankfurt, near the backend.

The browser sends photos straight through to the backend, and re-encodes photos over 4 MB as a 2048 px JPEG first, so uploads stay small on the way through Vercel.

## The comparison tool

`compare/` renders one prompt side by side: a Dream screenshot (Dream has no public API, so these were saved by hand) next to two models through Singular, with time and cost. It is TypeScript, run with `tsx`, and calls the providers through Effect's HTTP client; the page (`compare/public/app.js`) is plain browser JavaScript, served as it is.

```bash
npm run compare:models singular   # list Singular's image models
npm run compare                    # http://127.0.0.1:8787
npm run compare:snapshot           # a static copy under out/snapshot/
npm run compare:probe-edits -- <model id> photo.png "Replace the background"
```

The models are set in `compare/lanes.json` and the prompts in `compare/presets.json`. The Dream screenshots are the backend's seed data, in `apps/api/seed/dream/`; its README says how they were made.
