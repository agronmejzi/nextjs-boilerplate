# Requirements matrix

Updated: 2026-12-13. Phase 1 complete; phase 2 in progress (10 core, 16, 02 single-class changes, MFA done).

Status values: **Tested** (implemented with automated tests passing), **Implemented** (code exists, not yet
covered by automated tests), **Simulated** (works against a sandbox or local stand-in), **Partial** (some
sub-items done; the rest listed), **Pending**, **Blocked** (needs an external decision or credential).
A feature is never marked done based on UI alone.

Test files: `S` = `packages/shared/test/domain.test.ts`, `W` = `apps/api/test/first-workflow.test.ts`,
`AB` = `apps/api/test/scenarios-ab.test.ts`, `EFGH` = `apps/api/test/scenarios-efgh.test.ts`,
`H` = `apps/api/test/scenario-h.test.ts`, `P` = `apps/api/test/platform.test.ts`, `M` = `apps/api/test/mfa.test.ts`,
`E2E` = `scripts/e2e-walkthrough.mjs` (browser).

## Acceptance scenarios

| Scenario | Status | Evidence |
|---|---|---|
| A. 165 min = EUR 41.25; 4 + 1 classes = 15 h / EUR 225; retry unchanged | Tested | AB, S |
| B. 90 min at EUR 12/45 = EUR 24; later rate does not alter it; forgotten stop to review | Tested (statement locking itself is phase 3) | AB, S |
| C. Leave balances | Pending (phase 3) | |
| D. Leave substitution | Pending (phase 3) | |
| E. Schedule creates no attendance; start before attendance; separate verified event; retries no duplicates | Tested (campus exit evidence: phase 2, req 13) | W, EFGH |
| F. 300 - 100 - 80 = 120; repeated webhook no change; 20 reversal = 140; group profitability 200 / 1,050 / 52.5% | Tested (profitability as pure function; course view phase 4) | EFGH, S |
| G. Sibling access only; revoke removes access and suppresses queued alerts; teacher salary privacy; cross-tenant ID/header | Tested (file downloads and AI not built yet) | EFGH |
| H. Closing on a Friday cancels only affected occurrences, prevents false absences, preserves next Friday; rescheduling into an occupied room fails with explanation | Tested | H, EFGH |

## Requirements

| # | Requirement | Status | Screens (web / mobile) | API operations | Permissions | Tests |
|---|---|---|---|---|---|---|
| 01 | Student records | Partial: unique IDs, create, duplicate detection, guardians (pending/verified/revoked, payer flag, invitation on verify), states, enrollment history, photos and documents (private storage, magic-byte validation, 5 MB limit, 5-minute signed links, medical documents need a separate permission), emergency contacts, CSV import with preview, per-row errors, duplicate flags and error export. Pending: siblings view, document deletion/retention, S3 driver | /app/students (import), /app/students/[id] (contacts, documents) | GET/POST /v1/students, GET /v1/students/:id, guardians, POST/GET /v1/students/:id/documents, POST /v1/documents/:id/link, GET /v1/files/:token, GET/POST /v1/students/:id/contacts, POST /v1/students/import/preview, /commit | students.read/write, guardians.verify, students.documents.sensitive | W, R, EFGH, student-records.test.ts |
| 02 | Timetable | Partial: weekly recurring series with effective dates, room/teacher/group overlap detection before publication, preview, single-occurrence moves with conflict explanation and change history, closure dates skipped. Pending: day/month/year views, drag and drop, campus filter, affected-user preview before alerts | /app/schedule | POST /v1/schedule/series/preview, POST /v1/schedule/series, GET /v1/schedule/series, GET /v1/occurrences, POST /v1/occurrences/:id/reschedule, GET /v1/occurrences/:id/history | schedule.read/write | W, EFGH, H |
| 03 | Fees and payments | Partial: invoice on enrollment, equal installments, cash/bank payments allocated to invoice, idempotency keys, reversals, sandbox card webhook (HMAC + dedupe), overpayment guard. Pending: receipts, scholarships, discounts, reminders, refunds, period reports, approval of sensitive adjustments | /app/finance, student page | GET /v1/invoices, GET /v1/invoices/:id, POST /v1/payments, POST /v1/payments/:id/reverse, POST /v1/webhooks/sandbox-payments | finance.read/write | W, EFGH |
| 04 | Teacher management | Partial: teacher records, delivered hours from sessions. Pending: qualifications, subjects, availability, absences, substitutes | via schedule/approvals | GET /v1/catalog | | AB |
| 05 | Classes, groups, programs | Partial: programs, groups, campus, capacity limit, fee; multiple courses per student. Pending: levels, modules, cohorts UI, waitlists, equipment, transfers | enrollment form | GET /v1/catalog, POST /v1/students/:id/enrollments | enrollments.write | W |
| 06 | Institutional dashboard | Pending | | | | |
| 07 | Learning and assessment | Pending | | | | |
| 08 | Mobile app by role | Partial: one Expo app, explicit school + role switching, teacher Today (start/pause/resume/end, attendance), guardian child switcher + timeline, offline/error states, secure token storage. Type-checked and Android-bundled; not yet run on a device. Pending: everything else in 08, deep links | apps/mobile | same API | per role | typecheck + bundle |
| 09 | Notification rules | Partial: configurable matrix (22 events x guardians/managers x in-app/email/WhatsApp/SMS, urgency, escalation, on/off) with defaults; emitted today: class start/end, present/late/absent, cancellation, payment recorded, and for managers missed class (not started 15 min after start), new enrollment, payment reversal, escalation of unread alerts. Pending emitters: campus entry/exit, grades, homework, tests, schedule change, events, holidays, discipline, meetings, emergency broadcast | /app/notifications (Rregullat) | GET/POST /v1/notification-rules, worker scans | notifications.read_all / manage | W, EFGH, notification-center.test.ts |
| 10 | Platform owner console | Partial: onboard, suspend, reactivate institutions (suspension blocks sign-in context and webhooks), aggregate metrics (counts only), platform audit log, support access only via school-approved, time-limited, read-only grants with per-request audit in the school's log, MFA mandatory for platform accounts. Pending: subscriptions, entitlements, usage, invoices, quotas, regions, currencies, languages, branding, custom domains | /app/platform, /app/support | GET/POST /v1/platform/organizations, POST .../:id/suspend, .../reactivate, POST /v1/platform/support-requests, GET /v1/platform/audit, GET /v1/support-requests, POST .../:id/approve, .../revoke | platform admin; support.approve (org admin) | P |
| 11 | AI assistant | Pending (phase 2: read-only, after access-control tests) | | | | |
| 12 | Real-time parent communication | Simulated: in-app (really delivered) + email + WhatsApp by default for every enabled event, SMS opt-in; verified links only; guardian channel preferences; no phone means WhatsApp/SMS suppressed with a reason; dedupe; suppression on revoke; daily summaries never replace alerts (none exist yet). Pending: real providers, phone verification step | /app/inbox (preferences, mark read) | GET /v1/notifications, POST /v1/notifications/:id/read, GET/POST /v1/me/notification-preferences | | W, EFGH, notification-center.test.ts |
| 13 | Campus attendance (RFID/NFC/QR) | Partial: device adapter endpoint for QR/RFID/NFC readers and access systems (device keys, hashed credentials, batch sync), manual entry, direction/device/event time/receipt time/source recorded, duplicate scans, device replays, future times, delayed batches (stored in order, no stale live alerts), missing exits after closing time, corrections by voiding with guardian correction notices, entry/exit guardian alerts, "entered but not confirmed in class" alert to guardian and staff after a configurable grace period. Simulated: scanner hardware (sandbox scanner in the UI). Pending: real reader integrations, campus settings UI (grace, closing time, duplicate window), presence on the teacher roster | /app/campus, student page (card/QR) | POST /v1/devices/scans, GET/POST /v1/campus/devices, /deactivate, GET/POST /v1/students/:id/credentials, POST /v1/credentials/:id/revoke, GET /v1/campus/presence, POST /v1/campus/presence/manual, POST /v1/campus/presence/:id/void | campus.attendance, campus.devices | campus-attendance.test.ts, scripts/e2e-campus.mjs |
| 14 | Student information center | Pending | | | | |
| 15 | Teacher information center | Pending | | | | |
| 16 | Shared calendar and closures | Partial: closures by date range and campus with impact preview (classes, students, teachers, already-started), cancel only affected occurrences, no absences possible on cancelled classes, one guardian alert per child, makeup proposals and makeup classes linked to the original, history preserved. Pending: publishing events to departments/classes/roles, holidays/events UI, personal calendar sync | /app/schedule (closure card, makeup) | GET /v1/calendar/closures, POST /v1/calendar/closures/preview, POST /v1/calendar/closures, GET /v1/occurrences/:id/makeup-options, POST /v1/occurrences/:id/makeup | schedule.write | H |
| 17 | Daily guardian report | Pending | | | | |
| 18 | Notification control center | Partial: localized templates per school (sq/en, placeholder validation, versions, WhatsApp template name, reset), preferences, provider adapter (sandbox only), delivery log with queued/sent/delivered/read/failed/suppressed, retries with backoff (1/5/15 min, 4 attempts), failed-delivery queue with retry, correction notices linked to the original, signed provider status callbacks (forward-only, deduplicated), monthly counts and sandbox cost estimates. Pending: real provider accounts, credits/billing per school, platform-wide cost view | /app/notifications | GET /v1/notification-templates, POST /v1/notification-templates[/reset], GET /v1/notifications/log, /summary, POST /v1/notifications/:id/retry, /correction, POST /v1/webhooks/sandbox-messaging | notifications.read_all / manage | notification-center.test.ts, scripts/e2e-notifications.mjs |
| 19 | Teaching time clock | Partial: start/pause/resume/end with server timestamps, actor, planned vs actual, unpaid breaks, attendance, invalid transitions and overlapping sessions blocked, idempotent actions, manual exception route. Pending: QR/location/network verification | /app/teacher, mobile Today | POST /v1/occurrences/:id/session-actions, GET /v1/teacher/today | sessions.operate_own | W, AB |
| 20 | Teacher compensation | Partial: per 60 min, per 45 min, per session; versioned by teacher (+ optional group) and effective date; gross only. Pending: other bases, overtime, cancellation/substitution rules, tax/deductions | /app/my-pay | POST /v1/compensation/rates, GET /v1/teachers/:id/rates | compensation.rates.write | AB, S |
| 21 | Teacher financial dashboard | Partial: approved minutes/amount, lines, pending count. Pending: disputed, payments, PDF, correction requests | /app/my-pay | GET /v1/teachers/:id/compensation | compensation.read_own/all | AB, EFGH |
| 22 | Director and finance approvals | Partial: per-record approve/reject, idempotent, review note required for exceptions, self-approval blocked. Pending: bulk, period lock, exports, disbursements | /app/approvals | GET /v1/approvals/teaching, POST .../approve, .../reject | teaching.approve | W, AB |
| 23 | Exceptions | Partial: late start, early finish, overtime, outside window, forgotten stop, attendance missing, empty class; configurable thresholds per org; no auto deduction; no invented end. Pending: location discrepancy, reminders, explanations workflow | approvals | worker | | AB |
| 24 | Course profitability | Partial: pure calculation with accrual basis and undefined margin at zero revenue. Pending: data sources, screens | | | | S |
| 25 to 33 | HR, leave, substitution, staff attendance, HR dashboard/automation/self-service/assistant | Pending (phase 3) | | | | |
| 34 to 39 | Admissions, online enrollment, schedule generator, group formation, student support, certificates | Pending (phase 4) | | | | |
| 40 to 41 | Transport, student wallet | Pending (phase 5; wallet stays disabled until provider and legal checks) | | | | |
| 42 to 44 | Assets, staff tasks, quality assurance | Pending (phase 4) | | | | |
| 45 to 50 | Career center, morning report, website builder, multi-branch analytics, subscriptions, templates | Pending (phase 5). 50: data model has `template = professional_academy` | | | | |

## Cross-cutting (engineering guidance)

| Item | Status |
|---|---|
| Tenant isolation at DB and service boundaries (incl. workers) | Tested (EFGH). Files, exports, caches, AI: not built yet |
| Migrations, seeds (2 orgs, 2 pilot campuses, every role), env example, CI | Implemented (CI file not yet run on GitHub) |
| Transactional outbox | Implemented, tested through notifications |
| Webhook signatures + dedupe | Tested (sandbox) |
| Audit trail for sensitive actions | Tested (W) |
| Login rate limit, hashed tokens, session list and revocation | Tested (M) |
| MFA (TOTP) for privileged accounts | Tested (M): required for org_admin and finance when the institution requires it (default on for new institutions; off in demo seeds), always for platform accounts; secrets AES-256-GCM encrypted; codes single-use |
| Albanian UI with English switch, German prepared | Implemented (web + mobile) |
| Accessibility (labels, keyboard, contrast, states) | Implemented basics; formal audit pending (phase 5) |
