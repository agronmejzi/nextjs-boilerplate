# Education Management Platform

Multi-tenant education SaaS. Pilot institution: Scantech Academy, Kosovo.
Product brief: the master specification (50 numbered requirements, 5 delivery phases).

**Status: Phase 1 complete; phase 2 in progress** (platform owner core, closures, MFA done). See
[docs/REQUIREMENTS_MATRIX.md](docs/REQUIREMENTS_MATRIX.md) for what is implemented,
tested, simulated and pending, and [docs/HANDOFF.md](docs/HANDOFF.md) for the next task.

## Repository layout

| Path | What |
|---|---|
| `packages/shared` | API contract (Zod request schemas, response types), domain math (money, teaching time, compensation, profitability), permissions, i18n (sq, en, de) |
| `apps/api` | Modular Node.js API (Fastify 5, PostgreSQL 16 via `pg`), SQL migrations, seeds, background worker, tests |
| `apps/web` | Next.js 15 + Tailwind 4 institutional web app (started from the original boilerplate in this repo) |
| `apps/mobile` | Expo SDK 58 app (one app, role-aware). Phase 1: teacher and guardian screens |
| `docs/` | Architecture, API, requirements matrix, decision log, demo walkthrough, handoff |
| `scripts/` | Local DB setup, browser walkthrough |

## Prerequisites

- Node.js 20+ (22 recommended) and pnpm 10 (`corepack enable`)
- PostgreSQL 14+ (16 recommended) running locally

## Setup

```bash
pnpm install
cp .env.example .env
./scripts/setup-local-db.sh          # creates roles edu_owner / edu_app and databases edu_dev / edu_test
pnpm db:reset                        # migrate + seed synthetic demo data
```

Two database roles are used on purpose: `edu_owner` owns the schema and runs migrations;
the API connects as `edu_app`, which is subject to row-level security on every tenant table.

## Run

```bash
pnpm dev:api                          # http://localhost:4000 (also runs the outbox + exception worker)
cp .env apps/web/.env.local && pnpm dev:web   # http://localhost:3000
pnpm --filter @edu/mobile start       # Expo; set extra.apiUrl in apps/mobile/app.json to your LAN IP
```

Demo accounts (all synthetic, password `Demo1234!`):

| Role | Email |
|---|---|
| Administrator | admin@scantech.test |
| Manager | manager@scantech.test |
| Branch manager (Prizren) | prizren.manager@scantech.test |
| Teacher | teacher@scantech.test, teacher2@scantech.test |
| Finance | finance@scantech.test |
| Guardian (two siblings) | guardian@scantech.test |
| Guardian (other family) | guardian2@scantech.test |
| Student (Elira, student portal) | student@scantech.test |
| Second institution admin | admin@demo-two.test |
| Platform owner (MFA on) | owner@platform.test, TOTP secret `JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP` (synthetic, add to any authenticator app) |

Step-by-step demo: [docs/DEMO.md](docs/DEMO.md).

## Test

```bash
pnpm test                             # unit + API integration tests (needs the edu_test database)
pnpm typecheck
pnpm e2e:walkthrough                  # drives the real web UI in headless Chrome (API + web must be running)
```

The API tests cover the full first workflow and acceptance scenarios A, B, E, F, G and H, plus platform owner access, MFA and sessions.

## What is simulated

- **Email and WhatsApp**: never sent. Every delivery is written to a local inbox with
  `simulated = true` and labelled "SIMULUAR" in the UI.
- **Card payments**: a sandbox webhook (`POST /v1/webhooks/sandbox-payments`, HMAC-signed) stands in for a provider.
- No production deployment exists. Nothing here should be deployed publicly without review.

Do not claim jurisdictional compliance (education, child privacy, employment, e-signature, tax,
payments) for Kosovo or any market until a qualified review has been done.
