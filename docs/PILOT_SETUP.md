# Pilot with real data: setup checklist (V2.1)

The hosted demo (docs/DEPLOY.md) is a **separate, synthetic** environment. A pilot that holds real student records
must be a new service and a new database. Nothing below is done by the code on its own; each step needs the owner.

## 1. Environment (owner)

| Item | Requirement | Why |
|---|---|---|
| Database | New PostgreSQL 16 (paid tier with point-in-time recovery, EU region) | DEF-20: restore must be possible |
| API service | Always-on plan (no sleep), `NODE_ENV=production` | DEF-05: reminders, reports and alerts run on time |
| Worker | Second always-on "background worker" running `node dist/worker-main.js`; API with `WORKER_MODE=separate` | DEF-05 |
| File storage | `STORAGE_DRIVER=s3` with a **private** bucket (S3, R2, B2, Scaleway...) and `S3_ENDPOINT`, `S3_BUCKET`, `S3_REGION`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (optional `S3_PREFIX`, `S3_PATH_STYLE=false` for AWS virtual-host style) | DEF-05: the API refuses a `/tmp` folder outside demo mode |
| Demo switches | `DEMO_MODE` and `SEED_DEMO` **absent** | DEF-04: `.test` logins are refused, no demo data is loaded, MFA is required for admin/finance/manager |
| Proxy | `TRUST_PROXY` = exact hop count (Render: `1`) | DEF-21 |
| CORS | `CORS_ORIGINS` = the exact web origin (e.g. `https://app.school.example`) | DEF-18 |
| Secrets | Generate new `MFA_ENCRYPTION_KEY`, `FILE_LINK_SECRET`, `CERTIFICATE_SECRET`, `SANDBOX_WEBHOOK_SECRET`, `APP_DB_PASSWORD`; never reuse demo values | DEF-04 |
| Web | Vercel project for the pilot with `NEXT_PUBLIC_DEMO_MODE=false` and `NEXT_PUBLIC_API_URL` = pilot API | DEF-04 |

## 2. First start

1. `node dist/deploy.js` runs migrations and creates the RLS-bound `edu_app` role. Without `SEED_DEMO` it loads nothing.
2. The platform owner onboards the school (owner console, `POST /v1/platform/orgs`): this creates the first campus and
   the school administrator invitation.
3. The administrator sets a password, turns on two-factor authentication, then uses **School structure**
   (`/app/setup`) to add campuses, rooms, programs, groups and staff (invitations), and to set each manager's campuses.
4. Import students (CSV) or create them; link and **verify** guardians before any alert reaches them.

## 3. Before real records (go/no-go)

- [ ] Restore drill on the pilot database: provider point-in-time restore into a new instance, then
      `RECONCILE_ONLY=1 SOURCE_URL=... TARGET_URL=... bash scripts/backup-restore-drill.sh` shows MATCH everywhere.
- [ ] Upload a test file, restart the API, download it again.
- [ ] Morning report arrives once at the set time with the API idle for an hour.
- [ ] Each manager sees only their campuses (log in as each one).
- [ ] Data protection: privacy notice, processing agreement with each provider, retention periods agreed.
- [ ] Messaging stays simulated until docs/MESSAGING_PROVIDERS.md is complete.
