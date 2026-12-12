/**
 * Exploration draft: the Railway side of dream-study as Alchemy code.
 * Nothing here has been run against the live project. Read infra/README.md first.
 *
 * What it manages:
 * - The `app` service (the backend): adopted, never recreated, and protected so
 *   no plan can delete or replace it.
 * - The non-secret settings the app reads: spend caps and source branch.
 *
 * What it only reads:
 * - The Railway project and its Postgres (lookups: never created, changed or deleted).
 *
 * What it leaves alone:
 * - Keys (SINGULAR_API_KEY, FAL_KEY, TAVILY_API_KEY, MESH_API_KEY, ACCESS_CODES).
 *   They stay in the Railway dashboard. Alchemy only writes the variables named
 *   in `env` below and never removes the others.
 * - The generated domain app-production-3a414264.up.railway.app (publicDomain: false).
 *
 * What it adds that the app doesn't use:
 * - ALCHEMY_RPC_TOKEN on `app`. Alchemy sets it on every Railway.Service for its own
 *   service-to-service calls, so the first deploy adds it and redeploys once.
 * - Tracing, which Alchemy has no setting for.
 * - The Vercel frontend: Alchemy 2 has no Vercel provider, and its settings already
 *   live in apps/web/vercel.json.
 */
import * as Railway from "@alchemy.run/railway";
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import { passphraseEncryption } from "alchemy/State/PassphraseEncryption";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

// Live ids. Not secrets: they name things, they don't grant access.
const projectId = "973033d4-d9c5-4b5f-b92b-90e08cc5d957";
const environmentId = "442e9590-370a-4cd1-8785-64e766e0c3a1"; // production
const postgresId = "8f5ca876-2d47-4ea2-9d34-b1c17fad38b3";

export default Alchemy.Stack(
  "DreamStudy",
  {
    providers: Railway.providers(),
    // .alchemy/ next to this file. No key is passed in, but every Railway.Service mints a
    // random ALCHEMY_RPC_TOKEN and keeps it in state, so secrets in state are encrypted
    // with ALCHEMY_STATE_PASSPHRASE from infra/.env.
    // Layer.orDie: a missing passphrase stops the run with Alchemy's own message.
    state: Alchemy.localState().pipe(Layer.provide(passphraseEncryption()), Layer.orDie),
  },
  Effect.gen(function* () {
    const project = Railway.Project.lookup({ projectId });
    const db = Railway.Postgres.lookup({ projectId, environmentId, serviceId: postgresId });

    // The first deploy finds the service by its name, `app`. Railway has no tags, so
    // Alchemy sees it as someone else's and asks for `--adopt` once. After that it is
    // in state and later deploys need no flag.
    const app = yield* Railway.Service("App", {
      project,
      name: "app",
      repo: "ozykhan/dream-study",
      branch: "main",
      builder: "RAILPACK",
      region: "europe-west4-drams3a",
      // Keep the generated domain the frontend calls. True would add a second one.
      publicDomain: false,
      env: {
        // The same template Railway's dashboard writes: Postgres's private URL.
        DATABASE_URL: Railway.ref("Postgres", "DATABASE_URL"),
        // Spend caps in USD (README "Money"). Changing one here and deploying redeploys the backend.
        DAILY_SPEND_CAP_USD: "1",
        TOTAL_SPEND_CAP_USD: "3",
        FAL_DAILY_SPEND_CAP_USD: "2",
        FAL_TOTAL_SPEND_CAP_USD: "6",
        // HOURLY_IMAGE_LIMIT and MAX_IN_FLIGHT are set in the dashboard today. Copy
        // their values here once read there; until then Alchemy leaves them as they are.
      },
    }).pipe(RemovalPolicy.protect());

    return {
      serviceId: app.serviceId,
      // Reading it makes every plan check the database is still there.
      postgresId: db.serviceId,
    };
  }),
);
