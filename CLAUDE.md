# dream-study

Claude owns and maintains this repository.

An image app that sends each prompt to a model that suits it (FLUX 3.1 Fast or GPT Image 2.6; photo edits on FLUX 3.1 Fast edit or Nano Banana 3; every image on fal), says why, and shows the time of every image. It records what each image cost but shows no prices or costs to visitors. README.md has the product, the measurements and the deploy notes.

## Layout

An npm workspace. The frontend and backend deploy apart and meet only at the contract.

- `packages/contract/`: the API as one Effect `HttpApi` (`src/api.ts`), the shapes it sends (`views.ts`, `evals.ts`), its errors (`errors.ts`) and the data both sides show (models, styles, presets). Change an endpoint here first; the type checker then points at both sides.
- `apps/api/`: the backend, an Effect HTTP server on Node (Railway). Keys, Postgres through Drizzle (PGlite when `DATABASE_URL` is unset), access codes, spend caps, rate limits, renders. `src/http/` implements the contract, one file per group. Darkroom (`src/darkroom.ts`) sends slow images to the mesh (github.com/ozykhan/impossible-mesh) and polls them from one loop started in server.ts; the job id lives on the creation, so a restart loses nothing.
- `apps/web/`: the frontend, Next.js 16 and React 19 (Vercel). No keys, no database. Server components call the backend with `api()` from `lib/api.ts`; browser code fetches `/api/*`, which next.config.ts forwards to the backend.
- `compare/`: the older side-by-side comparison tool.

## Commands

- `npm test`: the backend's API tests (over HTTP, like the frontend) and the compare tool's, against mock Singular and fal servers. No keys, no spend.
- One file: `cd apps/api && node --import tsx --test test/unit.test.ts`. One test: add `--test-name-pattern "<part of its name>"`.
- `npm run typecheck`, `npm run lint` (Effect's diagnostics) run in every workspace. `npm run build:web` builds the frontend.
- A change is done when test, typecheck and lint all pass, and `npm run build:web` too when apps/web or the contract changed.
- To click through with no spend: `npm run mock-singular`, then `npm run dev` with the variables in README "Run it locally" (backend :4000, frontend :3000).

## Debugging the live app

- Read the traces, not a copy of the database. With tracing switched on for the Railway service, the backend sends one trace per request (apps/api/src/tracing.ts): the visitor's message, the agent's raw answer and its plan, the classifier's answer, the route and its reason, what went to fal (photos only as their size), and how each creation ended, with times and costs. A render runs on in the trace of the request that started it.
- With the Railway tools on the `app` service: `list-traces` with a filter such as `@creation.id:<id>`, `@chat.thread:<id>`, `@creation.status:failed` or `@status:error`, then `get-trace` with its id. `get-logs` has one line per render and chat turn that ends with the trace id (`render <id> failed: ..., trace <id>`).
- Traces last as long as Railway keeps logs (7 days on Hobby). The database still has older creations and chat rows.
- Spans are the functions named with `Effect.fn`. Put facts on the current span with `annotate()` from tracing.ts, which cuts long text and describes data URIs by their size. Never put a key or photo bytes in a span.

## Money

- `probe`, `probe:marks`, `probe:erase`, `probe:wording`, `probe:check`, `eval`, `eval:router`, `reimagine-seeds`, `style-thumbs` and `compare:probe-edits` call paid APIs. Say what the run costs (README "Scripts that make real calls") and wait for a yes. Use `/paid-run` for the steps.
- Never read or print `.env` or a key. Check a key is set with `isSet` (apps/api/scripts/env.ts), not by reading it.
- The live demo must cost nothing if a stranger finds it. Every change keeps `ACCESS_CODES`, the spend caps (apps/api/src/budget.ts) and the rate limits working. The whole app sits behind the unlock screen: every group but Session and Images goes through the contract's `Access` middleware, and anything that spends must stay there.

## Git and deploys

- `main` is the app branch. On every push Railway deploys the backend (`npm run build`, `npm start` at the repo root) and Vercel deploys the frontend (root directory `apps/web`). Work on a branch; ask before pushing to `main`, opening a PR or rewriting history.
- A change to the contract that the deployed frontend can't read breaks the live site until both deploys finish. Prefer additive changes (new optional fields, new endpoints).
- Author and committer: `ozykhan <115458358+ozykhan@users.noreply.github.com>`. Never a personal email.

## Writing

- No em dashes in the README, app text or docs.
- This is a personal study project. Keep company, recruiter and interview context out of code, commits, issues and docs.

## Code

- Effect conventions are in .claude/rules/effect.md. For the installed Effect version read node_modules/effect/CLAUDE.md and node_modules/effect/ai-docs/: Effect 4 renamed a lot from Effect 3 (`Context.Service`, `Effect.catch`, `Schema.Literals`), and its HTTP modules live in `effect/http` and `effect/http-api`. Check there instead of going from memory.
- For Next.js read apps/web/AGENTS.md and the docs it points to (node_modules/next/dist/docs/).
- Browser code imports contract subpaths (`@dream-study/contract/models`), never `@dream-study/contract` or `.../api`, so the API definition stays out of the browser bundle.
- apps/api/src/config.ts reads `process.env` on every access (`liveEnv`) because tests change variables mid-run. Keep it that way.
- Renders and live chat turns run after the response, as fibers in `Jobs` (apps/api/src/jobs.ts). Tests wait for them with `waitForJobs()`.
- compare/public/app.js is browser JavaScript served as it is, with no build step. It is the one file that stays JavaScript.
