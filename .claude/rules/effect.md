---
paths:
  - "lib/**/*.ts"
  - "app/**/*.ts"
  - "app/**/*.tsx"
  - "scripts/**/*.ts"
  - "evals/**/*.ts"
  - "compare/src/**/*.ts"
  - "test/**/*.ts"
---

# Effect in this repo

`effect` and `@effect/platform-node` are pinned to the same 4.x version. Upgrade them together.

- Services are `class X extends Context.Service<X, Shape>()('dream-study/X')` with a `static readonly layer`. The app has four: `Db`, `Singular`, `Fal`, `Jobs`, put together as `AppLayer` in lib/runtime.ts. Scripts use `ScriptLayer` in scripts/runtime.ts (Singular and Fal only).
- One runtime holds the database pool and the job set. Route handlers use `route()` or `visitorRoute()` from lib/http.ts; server components, instrumentation and tests call `runApp(effect)`. Don't call `Effect.runPromise` inside lib/ or make a second runtime.
- Scripts run through `runScript(program)`. End with `SomeFailed` for exit code 2 (finished, some items failed) or `ScriptError` for a one-line message and exit code 1.
- Errors are `Schema.TaggedError` classes in lib/errors.ts. Turn a request down with `refuse(status, code, message)`; anything else becomes a 500 with a generic message. Provider errors carry `billed`, and the spend caps rely on it being right.
- Settings come from `AppConfig` and `DbConfig` in lib/config.ts (yield them). Don't read app settings from `process.env` directly; `NODE_ENV` and `NEXT_*` are fine.
- Request bodies are decoded with `decodeBody(Schema)` from lib/schemas.ts. Model answers (classifier, critic, judge) use the lenient `orElse` fields there, so one odd field falls back instead of failing a render.
- Name traced functions with `Effect.fn('name')(function* (...) {...})`; use `Effect.gen` for inline blocks. Keep pure logic (rules, scoring, formatting) as plain functions.
- No `try`/`catch` inside a generator: use `Effect.try`, `Effect.tryPromise`, or a small plain helper outside it. `npm run lint` flags this and other Effect smells; keep it at zero.
