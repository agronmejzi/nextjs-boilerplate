# Handoff

**Latest passing milestone (2026-12-13):** phase 1 complete; phase 2 items done: platform owner core (req 10),
closures + makeup + single-class moves (req 16, 02, scenario H), MFA and session management, guardian
invitations (single-use password links), student documents/photos, emergency contacts and CSV import (req 01),
notification rule matrix, templates, preferences, retries, failed queue, corrections, provider status and manager
alerts (req 09, 12, 18), campus presence with device adapters, manual entry, corrections and the "entered but
not confirmed in class" alert (req 13), institutional dashboard (06), student and teacher information centers
with announcements, read confirmation and RSVP (14, 15), daily guardian report (17), learning and assessment with
lessons, assignments, quizzes, rubrics, draft/published/corrected grades and a student portal (07), read-only
assistant with scoped queries, sources, method and CSV export (11). Phase 3 started: pay periods with month
locking and snapshot statements, bulk approval, documented adjustments, payments with withheld amounts and
reversals, teacher pay dashboard, correction requests, PDF statements and Excel export (20, 21, 22; scenario B
lock); HR records, leave requests with two-level approval, minute-based balance ledger and substitution with
guardian notices (25-28; scenarios C and D); staff attendance with teaching counted once, HR dashboard, HR
reminders and monthly staff summary, self-service requests with employment letters, HR assistant questions (29-33);
teaching-session verification by room QR, one-time location or school network (19) and the exceptions workflow
with thresholds, teacher reminders, explanations and missed-class review (23); course profitability by group and
branch on an accrual basis with cost entries (24); all pay bases of requirement 20 with break, rounding and
late-cancellation policy. Phase 3 is complete. Phase 4 started: admissions CRM with public form, sandbox lead-ad
and WhatsApp intake, dedupe, pipeline, follow-ups, conversion and acquisition cost (34); online enrollment wizard with
resume code, documents, versioned contracts and e-signature, installments, sandbox payment, automatic completion and
staff review (35).
`pnpm test`: 188 passing (63 shared + 125 API). `pnpm typecheck`: clean (shared, api, web, mobile).
`next build` passes. Browser walkthrough passes (11 steps) `node scripts/e2e-records.mjs` passes (import, contacts, upload, signed link), `node scripts/e2e-notifications.mjs` passes after the walkthrough, `node scripts/e2e-campus.mjs` passes on a fresh reset, `node scripts/e2e-infocenters.mjs`, `node scripts/e2e-learning.mjs` and `node scripts/e2e-assistant.mjs` pass after the walkthrough; `node scripts/e2e-payroll.mjs`, `node scripts/e2e-hr.mjs`, `node scripts/e2e-hrops.mjs`, `node scripts/e2e-rules.mjs`, `node scripts/e2e-profit.mjs`, `node scripts/e2e-rates.mjs` `node scripts/e2e-admissions.mjs`, `node scripts/e2e-enroll.mjs` `node scripts/e2e-generator.mjs` `node scripts/e2e-groups.mjs` `node scripts/e2e-support.mjs` `node scripts/e2e-certificates.mjs` `node scripts/e2e-assets.mjs` `node scripts/e2e-tasks.mjs` `node scripts/e2e-quality.mjs` `node scripts/e2e-morning.mjs` `node scripts/e2e-analytics.mjs` `node scripts/e2e-billing.mjs` `node scripts/e2e-templates.mjs` `node scripts/e2e-transport.mjs` `node scripts/e2e-wallet.mjs` `node scripts/e2e-careers.mjs` and `node scripts/e2e-site.mjs` pass after `pnpm db:reset` (they use the seeded history and leave entitlements) (the login rate limit is 10 per minute, so wait a minute between scripts); platform MFA login and closure UI checked in a browser.
Mobile: type-checked; last Android bundle check was in phase 1.

**Branch:** `phase-1-foundation` (not pushed: the Claude GitHub App must be installed on the repository).
Backup: `/mnt/project-files/code/edu-platform-phase1.bundle` (`git clone <bundle> edu-platform`).

**Next runnable tasks (in order):**
1. Phase 4 is complete (34-39, 42-44). Phase 5 is complete (40, 41 sandbox wallet, 45-50). Partial rows audited on
   2026-12-13: info centers now show certificates, leave and substitutions (14, 15); dashboard shows other costs (06);
   assessments can be edited after creation (07); moved classes alert families (09); HR records take files (25).
   Mobile session verification (19) is written and bundles (`EXPO_OFFLINE=1 npx expo export --platform android`) but has not been run on a device.
2. Requirement 01 leftovers: siblings view, document deletion/retention, an S3-compatible storage driver.
3. Requirement 03 leftovers: receipts, scholarships/discounts, payment reminders, refunds, period reports.
4. Requirement 09 leftovers: holiday announcements, discipline notes, parent meeting invitations (rules exist, no emitter).
5. Requirement 07 leftovers: timed online exams, plagiarism checks. Requirement 11: PDF reports, schedule drafts with confirmation, tutoring.
6. Settings UIs: campus presence (grace, closing time, duplicate window, 13) and daily report time (17).
Demo accounts now include the student portal: student@scantech.test (Elira Berisha).

Known gaps: Expo Router + deep links (D-013),
`pnpm db:reset` seeds last month's classes for Arben and Vesa (approved except Vesa's last one), three demo enrollments
with invoices DEMO-0001..3 (one paid, one half paid), room hourly costs, a material cost and EUR 400 overhead, plus seven demo leads (LEAD-00001..7) and EUR 180 of ad spend this month.
Public inquiry form for the pilot: /inquiry?k=scantech-demo-inquiry-form-2026; online enrollment: /enroll?k=scantech-demo-inquiry-form-2026
(Web Frontend B is seeded open on Saturdays 10:00-12:00 from next Saturday).
Wallet (41) is sandbox only for Scantech: Elira has a DEMO top-up, two cafeteria purchases and a partial refund (balance EUR 15.70).
Career center (45): employer@scantech.test (Kodi Labs DEMO, verified) has an internship from 15 and a job from 18; Dizajn Studio awaits verification; Elira has a short CV.
Website (47): Scantech's site is published (version 1) at /s/scantech; custom domains need a TXT record and, in production, PLATFORM_HOSTS plus a CNAME/TLS setup at the host.

**Hosted demo:** see docs/DEPLOY.md (Vercel web + Render API + Neon Postgres).

**Vercel preview:** the Vercel project must use Root Directory `apps/web` (with "Include files outside the root directory"
on, for `packages/shared`). Previews only serve the public pages until the API and PostgreSQL are hosted somewhere and
`NEXT_PUBLIC_API_URL` points at the API.
