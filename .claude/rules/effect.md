---
paths:
  - "packages/contract/**/*.ts"
  - "apps/api/**/*.ts"
  - "apps/web/lib/**/*.ts"
  - "apps/web/app/**/*.tsx"
  - "compare/src/**/*.ts"
---

# Effect in this repo

`effect` and `@effect/platform-node` are pinned to the same 4.x version. Upgrade them together.

- Services are `class X extends Context.Service<X, Shape>()('dream-study/X')` with a `static readonly layer`. The backend has five: `Db`, `Singular`, `Fal`, `Jobs`, `Search`, put together as `AppLayer` in apps/api/src/runtime.ts. Scripts use `ScriptLayer` in apps/api/scripts/runtime.ts (Singular and Fal only).
- The API is an `HttpApi` in packages/contract/src/api.ts. Add or change an endpoint there, then implement it in apps/api/src/http/<group>.ts with `HttpApiBuilder.group`. Handlers wrap their Effect in `answer(...)` (refusals become the contract's errors, anything else a 500) or `orDie(...)`, both from `appHandlers` in src/http/answer.ts, which also supplies the app's services. Middleware (`Visitor`, `Access`, `Errors`) is declared in the contract and implemented in src/http/middleware.ts.
- One runtime holds the database pool and the job set: src/server.ts serves the routes on `AppLayer`, and tests build a web handler on the same runtime (test/helpers/app.ts). Don't call `Effect.runPromise` inside apps/api/src or make a second runtime.
- The frontend calls the backend only through `api()` in apps/web/lib/api.ts (server side) or `fetch('/api/...')` (browser). It never imports from apps/api.
- Scripts run through `runScript(program)`. End with `SomeFailed` for exit code 2 (finished, some items failed) or `ScriptError` for a one-line message and exit code 1.
- Errors are `Schema.TaggedError` classes in apps/api/src/errors.ts. Turn a request down with `refuse(status, code, message)`; the status must be one of the contract's errors (`REFUSALS` in packages/contract/src/errors.ts); anything else becomes a 500 with a generic message. Provider errors carry `billed`, and the spend caps rely on it being right.
- Settings come from `AppConfig` and `DbConfig` in apps/api/src/config.ts (yield them). Don't read app settings from `process.env` directly; `NODE_ENV` is fine. The frontend's one setting is `API_URL`.
- Request bodies are decoded by the contract's payload schemas (packages/contract/src/bodies.ts), whose messages the page shows as they are; a decode failure becomes a 400 in the `Errors` middleware. Model answers (classifier, critic, judge) use the lenient `orElse` fields in apps/api/src/schemas.ts, so one odd field falls back instead of failing a render.
- Name traced functions with `Effect.fn('name')(function* (...) {...})`; use `Effect.gen` for inline blocks. Keep pure logic (rules, scoring, formatting) as plain functions.
- No `try`/`catch` inside a generator: use `Effect.try`, `Effect.tryPromise`, or a small plain helper outside it. `npm run lint` flags this and other Effect smells; keep it at zero.
