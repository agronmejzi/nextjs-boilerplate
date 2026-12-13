# Handoff

**Latest passing milestone (2026-12-13):** phase 1 complete; phase 2 items done: platform owner core (req 10),
closures + makeup + single-class moves (req 16, 02, scenario H), MFA and session management, guardian
invitations (single-use password links), student documents/photos, emergency contacts and CSV import (req 01),
notification rule matrix, templates, preferences, retries, failed queue, corrections, provider status and manager
alerts (req 09, 12, 18), campus presence with device adapters, manual entry, corrections and the "entered but
not confirmed in class" alert (req 13), institutional dashboard (06), student and teacher information centers
with announcements, read confirmation and RSVP (14, 15), daily guardian report (17), learning and assessment with
lessons, assignments, quizzes, rubrics, draft/published/corrected grades and a student portal (07). `pnpm test`: 86 passing (15 shared + 71 API). `pnpm typecheck`: clean (shared, api, web, mobile).
`next build` passes. Browser walkthrough passes (11 steps) `node scripts/e2e-records.mjs` passes (import, contacts, upload, signed link), `node scripts/e2e-notifications.mjs` passes after the walkthrough, `node scripts/e2e-campus.mjs` passes on a fresh reset, `node scripts/e2e-infocenters.mjs` and `node scripts/e2e-learning.mjs` pass after the walkthrough (the login rate limit is 10 per minute, so wait a minute between scripts); platform MFA login and closure UI checked in a browser.
Mobile: type-checked; last Android bundle check was in phase 1.

**Branch:** `phase-1-foundation` (not pushed: the Claude GitHub App must be installed on the repository).
Backup: `/mnt/project-files/code/edu-platform-phase1.bundle` (`git clone <bundle> edu-platform`).

**Next runnable tasks (phase 2, in order):**
1. Requirement 11: read-only assistant with scoped queries (monthly collections, debts over 30 days, enrollment
   trends, cancellations, room availability, repeated absences), showing sources, date range and method.
2. Requirement 01 leftovers: siblings view, document deletion/retention, an S3-compatible storage driver.
3. Requirement 07 leftovers: edit an assessment after creation, certificate issuing, timed exams.
Demo accounts now include the student portal: student@scantech.test (Elira Berisha).

Known gaps: statement period locking (scenario B lock, phase 3), Expo Router + deep links (D-013),
seed has no historical approved classes so finance starts at zero.
