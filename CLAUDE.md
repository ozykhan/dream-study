# dream-study

Claude owns and maintains this repository.

An image app that sends each prompt to a model that suits it (FLUX.2 [dev] or GPT Image 2 through Singular; photo edits on fal), says why, and shows the time and cost of every image. Next.js 16, React 19, Effect 4, Postgres through Drizzle (PGlite when `DATABASE_URL` is unset). README.md has the product, the measurements and the deploy notes.

## Commands

- `npm test`: the app and compare tool tests, against mock Singular and fal servers. No keys, no spend.
- One file: `node --import tsx --test test/unit.test.ts`. One test: add `--test-name-pattern "<part of its name>"`.
- `npm run typecheck`, `npm run lint` (Effect's diagnostics), `npm run build`.
- A change is done when test, typecheck and lint all pass.
- To click through the app with no spend: `npm run mock-singular`, then start it with the variables in README "Run it locally".

## Money

- `probe`, `eval`, `eval:router`, `reimagine-seeds` and `compare:probe-edits` call paid APIs. Say what the run costs (README "Scripts that make real calls") and wait for a yes. Use `/paid-run` for the steps.
- Never read or print `.env` or a key. Check a key is set with `isSet` (scripts/env.ts), not by reading it.
- The live demo must cost nothing if a stranger finds it. Every change keeps `ACCESS_CODES`, the spend caps (lib/budget.ts) and the rate limits working.

## Git

- `main` is the app branch and Vercel deploys it on every push. Railway deploys `improved-dream` on every push. Work on a branch; ask before pushing to either, opening a PR or rewriting history.
- Author and committer: `ozykhan <115458358+ozykhan@users.noreply.github.com>`. Never a personal email.

## Writing

- No em dashes in the README, app text or docs.
- This is a personal study project. Keep company, recruiter and interview context out of code, commits, issues and docs.

## Code

- Effect conventions are in .claude/rules/effect.md. For the installed Effect version read node_modules/effect/CLAUDE.md and node_modules/effect/ai-docs/: Effect 4 renamed a lot from Effect 3 (`Context.Service`, `Effect.catch`, `Schema.Literals`), so check there instead of going from memory.
- lib/config.ts reads `process.env` on every access (`liveEnv`) because tests change variables mid-run. Keep it that way.
- Next.js loads lib/ in more than one bundle, so app code checks errors by tag (`isModelError`, `Predicate.isTagged`), not `instanceof`.
- Renders run after the response, as fibers in `Jobs` (lib/jobs.ts) handed to Next's `after()`. Tests wait for them with `waitForJobs()`.
- compare/public/app.js is browser JavaScript served as it is, with no build step. It is the one file that stays JavaScript.
