# Handoff

**Latest passing milestone (2026-12-13):** phase 1 complete; phase 2 items done: platform owner core (req 10),
closures + makeup + single-class moves (req 16, 02, scenario H), MFA and session management, guardian
invitations (single-use password links), student documents/photos, emergency contacts and CSV import (req 01).
`pnpm test`: 53 passing (11 shared + 42 API). `pnpm typecheck`: clean (shared, api, web, mobile).
`next build` passes. Browser walkthrough passes (11 steps) and `node scripts/e2e-records.mjs` passes (import, contacts, upload, signed link); platform MFA login and closure UI checked in a browser.
Mobile: type-checked; last Android bundle check was in phase 1.

**Branch:** `phase-1-foundation` (not pushed: the Claude GitHub App must be installed on the repository).
Backup: `/mnt/project-files/code/edu-platform-phase1.bundle` (`git clone <bundle> edu-platform`).

**Next runnable tasks (phase 2, in order):**
1. Requirement 01 leftovers: siblings view, document deletion/retention, an S3-compatible storage driver.
2. Requirement 09/18: notification rule matrix (events x recipients x channels x language), template admin,
   failed-delivery queue, provider adapter interface (sandbox only).
3. Requirement 13: campus attendance adapters (QR/manual first) with entry/exit events, grace-period alert.
4. Requirements 06, 14, 15, 17: dashboards and information centers, daily guardian report.
5. Requirement 07: lessons, assignments, grading with draft/publish.
6. Requirement 11: read-only assistant with scoped queries, after the isolation tests above stay green.

Known gaps: statement period locking (scenario B lock, phase 3), Expo Router + deep links (D-013),
seed has no historical approved classes so finance starts at zero.
