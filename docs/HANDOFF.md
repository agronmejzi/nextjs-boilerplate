# Handoff

**Latest passing milestone:** phase 1, first delivery workflow complete (2026-12-13).
`pnpm test`: 28/28 passing (11 shared + 17 API). `pnpm typecheck`: clean for shared, api, web, mobile.
`next build` passes. Browser walkthrough (`scripts/e2e-walkthrough.mjs`) passes all 11 steps.
Mobile: type-checked and bundled for Android (`expo export --platform android`); not run on a device here.

**Branch:** `phase-1-foundation` (not yet pushed: the Claude GitHub App must be installed on the repository).

**Next runnable task (start of phase 2):**
1. Platform owner core (req 10): `platform_admins`, institution onboarding/suspension, time-limited audited
   support access. Add tests that a suspended institution cannot sign in or receive webhooks.
2. MFA (TOTP) for org_admin, finance and platform roles; session list + revoke.
3. Requirement 16 closures and scenario H fully: cancel affected occurrences, suppress absences, propose makeup.
4. Requirement 02 single-occurrence exceptions (move/cancel one date) reusing `detectConflicts`.

Known gaps to remember: guardian invitation/password setup (D-014), statement period locking (scenario B
lock, phase 3), Expo Router + deep links (D-013), seed has no historical approved classes so finance starts at zero.
