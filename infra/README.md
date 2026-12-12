# infra (exploration)

A draft of the Railway side of dream-study as [Alchemy](https://alchemy.run) code. It has not been run against the live project. The frontend on Vercel is not in it: Alchemy 2 has no Vercel provider, and the frontend's settings already live in `apps/web/vercel.json`.

This folder is not part of the npm workspace, so the root `npm ci` that Railway and Vercel run never installs it.

## What `alchemy.run.ts` does

- Looks up the Railway project and its Postgres by id. Lookups are read on every plan and never created, changed or deleted.
- Adopts the `app` service by its name and manages its source (repo, `main`), builder, region and the non-secret variables it names (spend caps, `DATABASE_URL` as a reference to Postgres).
- Marks `app` with `RemovalPolicy.protect()`, so a plan that would delete or replace it fails before anything is applied.
- Leaves alone: keys and `ACCESS_CODES` (they stay in the Railway dashboard; Alchemy writes only the variables it names and never removes others), the generated domain (`publicDomain: false`), tracing, and every setting it does not name.

## Trying it (read-only)

On a Mac with a checkout, from this folder:

1. `npm ci`
2. Make a Railway account or workspace token (a project token can't be used) and put it in `infra/.env` as `RAILWAY_API_TOKEN` (copy `.env.example`). Never paste it into chat.
3. Add `ALCHEMY_STATE_PASSPHRASE` to `infra/.env` too (any long random string; losing it means adopting again).
4. `npx alchemy plan --adopt` previews what a deploy would change, without changing anything. Expect the variables whose values differ from the code, plus a new `ALCHEMY_RPC_TOKEN`: Alchemy sets one on every Railway service for its own service-to-service calls. The app ignores it, but adding it redeploys the backend once.

A deploy (`npx alchemy deploy --adopt`) changes the live backend and redeploys it. Ask first.

## Secrets (the repo is public)

- Keys and `ACCESS_CODES` never go through Alchemy. They are typed into the Railway dashboard, and sealing them there (Variables, the variable's menu, Seal) means no one can read them back, not even with the Railway token below. Sealing can't be undone; a sealed value can still be replaced.
- Why not through Alchemy: a value passed as a prop (`env` on a Service, or a `Railway.Variable`) is saved in the state file. Tested locally on 2026-12-12 with a dummy key: without encryption the state file held it as plain text; Alchemy's logs and console output did not.
- State is encrypted with `passphraseEncryption()` even though no key goes in: every Railway service gets a random `ALCHEMY_RPC_TOKEN` that Alchemy keeps in state. If a key ever must go through Alchemy, it is sealed the same way, but its sha256 digest stays readable, so never send `ACCESS_CODES` this way: short codes can be guessed from an unsalted hash.
- `infra/.env` (the Railway token and the state passphrase) and `infra/.alchemy/` are gitignored. Alchemy's Railway token can read every unsealed variable in the workspace, so keep it only there.
- What this folder makes public: variable names, the spend caps, and Railway ids. Ids name things but grant nothing without a token.
- No CI for now. Actions logs on a public repo are public, and a runner loses local state, so CI would need a remote state store first.

## Things to know

- State is kept in `infra/.alchemy/` (gitignored). If it is lost, the next deploy needs `--adopt` again, because Railway has no tags and the adopted service's name is not one Alchemy generated.
- Any setting named here wins over the dashboard: a cap changed in the dashboard goes back to the code's value on the next deploy.
- Never declare Postgres with `Railway.Postgres(...)`: its default image is `postgres-ssl:16` (live is 18) and it opens a public TCP proxy by default.
- Type check: `npm run typecheck`.
