# Handoff

**Latest passing milestone (2026-12-13):** phase 1 complete; phase 2 items done: platform owner core (req 10),
closures + makeup + single-class moves (req 16, 02, scenario H), MFA and session management.
`pnpm test`: 42 passing (11 shared + 31 API). `pnpm typecheck`: clean (shared, api, web, mobile).
`next build` passes. Browser walkthrough passes (11 steps); platform MFA login and closure UI checked in a browser.
Mobile: type-checked; last Android bundle check was in phase 1.

**Branch:** `phase-1-foundation` (not pushed: the Claude GitHub App must be installed on the repository).
Backup: `/mnt/project-files/code/edu-platform-phase1.bundle` (`git clone <bundle> edu-platform`).

**Next runnable tasks (phase 2, in order):**
1. Guardian/admin invitations with password setup links (D-014), then the onboarding flow for new institutions.
2. Requirement 01 remainder: documents and photos (private object storage, upload validation, signed links),
   emergency contacts, spreadsheet import with preview and error export.
3. Requirement 09/18: notification rule matrix (events x recipients x channels x language), template admin,
   failed-delivery queue, provider adapter interface (sandbox only).
4. Requirement 13: campus attendance adapters (QR/manual first) with entry/exit events, grace-period alert.
5. Requirements 06, 14, 15, 17: dashboards and information centers, daily guardian report.
6. Requirement 07: lessons, assignments, grading with draft/publish.
7. Requirement 11: read-only assistant with scoped queries, after the isolation tests above stay green.

Known gaps: statement period locking (scenario B lock, phase 3), Expo Router + deep links (D-013),
seed has no historical approved classes so finance starts at zero.
