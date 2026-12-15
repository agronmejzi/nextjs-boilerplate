# V2.1 staging (isolated)

A second, separate environment for reviewing V2.1 before anything reaches the existing demo or production. It does not
change the existing demo (`render.yaml`, branch `phase-1-foundation`, API `edu-platform-api-gbcg`) or `main`.

| Part | What | Cost |
|---|---|---|
| Database | A **new Neon project** (`scantech-staging-v21`, region Frankfurt), empty | Neon Free |
| API | Render Blueprint `render.staging.yaml` → service `edu-platform-api-staging-v21`, branch `claude/project-thread-kajs1n`, auto-deploy | Render Free (sleeps when idle; shares the workspace's free instance hours) |
| Web | The Vercel **Preview** deployments of branch `claude/project-thread-kajs1n` with a branch-scoped `NEXT_PUBLIC_API_URL` | Vercel Hobby, preview only |

## Safety rails in the code

- `APP_ENVIRONMENT=staging`: on its first start the API claims the empty database (a comment on the database) and from
  then on refuses any database that is not its own: one that already has tables (the demo) or belongs to another
  environment. The check runs before any role, migration or seed step (`src/deploy-guard.ts`, tested).
- `APP_DB_ROLE=edu_app_staging`: staging creates and re-passwords only its own role, never the demo's `edu_app`.
- Synthetic data only: `SEED_DEMO=true` + `DEMO_MODE=true` load the DEMO school once into the empty database.
  Messages are simulated, payments are sandbox. The owner TOTP secret is random and never logged; set
  `DEMO_OWNER_TOTP_SECRET` in Render yourself if you need the platform-owner console on staging.
- Files stay on the container's temporary disk (allowed only because DEMO_MODE is on).

## Same revision check

- API: `GET /version` → `{ release, revision (RENDER_GIT_COMMIT), branch, environment, latestMigration }`.
- Web: `/version` shows its own build commit (`VERCEL_GIT_COMMIT_SHA`) beside the API's and says whether they match.
  Green = same commit. Amber = same release (`packages/shared/src/release.ts`, used by both) but different commits:
  Vercel skips the web build when a push changes only the API (and Render redeploys on every push), or one side is
  still building. To get one commit on both sides, end the push with a commit that touches `packages/shared`.

## Steps (owner)

1. Neon → New project `scantech-staging-v21`, Postgres 16, AWS Europe (Frankfurt), Free plan. Copy the **direct**
   (unpooled) connection string of the owner role.
2. Render → New → Blueprint → repository `agronmejzi/nextjs-boilerplate`, branch `claude/project-thread-kajs1n`,
   Blueprint file path `render.staging.yaml`. Check that only `edu-platform-api-staging-v21` (Free) is listed. Enter
   `DATABASE_ADMIN_URL` (step 1) and `WEB_URL` (the branch preview URL). Apply.
3. Wait for "Live"; open `https://<service>.onrender.com/version`: `environment` is `staging`.
4. Vercel → project → Settings → Environment Variables → Add `NEXT_PUBLIC_API_URL` = the staging API URL, environment
   **Preview** only, branch `claude/project-thread-kajs1n` only. Then Deployments → latest deployment of that branch →
   Redeploy (the value is baked in at build time).
5. Open `<preview>/version`: both columns show the same commit and the box is green.

Removal: delete the Render service and the Neon project, and the branch-scoped Vercel variable. Nothing else changes.
