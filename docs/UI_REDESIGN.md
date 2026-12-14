# UI redesign: Modern Enterprise (December 2026)

Applies the approved Scantech "Modern Enterprise" reference to the whole web app,
the mobile app and the login page. Visual only: no API, schema, permission,
calculation or workflow changes.

- Starting commit: `bfe511a` (branch `phase-1-foundation`)
- Work branch: `claude/project-thread-57627a`

## What changed

| Area | Change |
| --- | --- |
| Tokens | `apps/web/app/globals.css`: semantic tokens (navy `#101E38`, brand `#295FF1`, chart `#2864F4`, canvas `#F5F7FB`, ink `#162542`, line `#E2E7EF`, teal/violet/amber accents). Tailwind `slate`/`blue` scales are re-pointed at them, so every screen picks up the palette without markup changes. Secondary text darkened (`slate-500` `#5F6E88`, `slate-600` `#4F5F7A`) to keep 4.5:1 on white. Radii 8/14/15px, soft shadows, visible focus ring, styled checkboxes and file inputs. Font stays Geist (latin-ext covers Albanian and German). |
| Shell | `components/shell.tsx`: 222px navy sidebar, independently scrollable, groups (Overview, My pages, Students, Teaching, Staff & HR, Finance, Operations, Communication, Administration, Platform). Group of the current route always open; other groups collapsible. Compact (icon) mode on desktop. Phone/tablet (<1024px) drawer with backdrop, focus trap, Escape and focus return; closes on navigation. Preferences in `localStorage` keys `edu.ui.sidebarCompact` and `edu.ui.closedNavGroups` (separate from academic data). Same permission/module filter and the same URLs as before. White top bar: institution (or school switcher), language, notifications link, profile, sign-out. |
| Components | `components/ui.tsx`: restyled `Button`, `Input`, `Select`, `Card`, `Badge`, `Table`, `PageTitle` (now with `actions`), `Loading`, `Empty`, `ErrorBox`. New `KpiCard`, `Tabs`/`TabPanel` (arrow keys; panels stay mounted so unsaved input survives), `Disclosure` (a `Card` inside it drops its own frame, so cards never nest). `components/icons.tsx`: one outline icon set. `components/charts.tsx`: area chart (focusable/tappable points with tooltip and a table equivalent) and donut (legend with numbers). |
| Dashboard | Greeting with local date, morning report action, filters, four priority KPIs (active enrollments, net collections, attendance, scheduled classes), monthly collections (6 months ending with the selected period) and active enrollments by branch from `/v1/analytics/branches`, today's classes, classes awaiting approval, then all other indicators. Drill-down links kept. |
| Morning report | Date and sent-copy selectors in one bar; a badge separates the stored copy from live figures, with its timestamp. Actions first as linked rows with priority text, then yesterday's money, then today's teaching. |
| Students | Searchable list full width; registration and CSV import in labelled panels above it. |
| Timetable | Timetable first with Week view (day columns on desktop, agenda on phones) and the original List view. Scheduling and closure forms in panels below, unchanged. |
| Finance | Invoiced / paid / outstanding figures, then tabs: invoices and payments, student balances, teacher compensation (kept separate; decimal hours shown with h:min). Per-invoice status badge (paid / partly / unpaid). |
| Mobile app | `apps/mobile`: same tokens, navy header with school name, filled role chips, larger touch targets. |
| Login | Navy brand panel on desktop, form card on the right. |

## Data gaps (no invented numbers)

- Dashboard KPI "active students" uses the existing **active enrollments** metric (enrollments, not unique students); the donut says so.
- No daily trend data exists for KPIs, so the reference sparklines and "↗ %" tags are not shown.
- Student distribution **by program** has no endpoint; the donut shows active enrollments **by branch** (from branch analytics). Needs the `analytics` module; without it the charts row is hidden.
- Monthly collections come from branch analytics (payments allocated to invoices, by month received). The label says so; it can differ from the net-collections KPI (which subtracts reversals).
- Finance page has no overdue total in its endpoint; the note points to the dashboard and morning report, which have it.
- No unread count endpoint is used for the bell; it links to the inbox.
- German is a partial dictionary (keys fall back to English); this work adds German for navigation, dashboard and new labels. Institution-template labels still override in English when German is selected (existing behaviour).

## Route checklist

Visited by a Playwright sweep (log in as each demo role, open every sidebar link), at 360, 390, 768, 1024, 1366 and 1440px: no page errors and no page-level horizontal scroll (636 page views).

| Role | Routes |
| --- | --- |
| Administrator (39) | dashboard, morning-report, analytics, assistant, students, schedule, schedule-generator, verification, learning, approvals, exceptions, payroll, my-work, leave, hr, staff, substitutions, finance, profitability, admissions, group-formation, student-support, certificates, assets, tasks, quality, feedback, support, subscription, institution, campus, transport, wallet, careers, site, notifications, announcements, inbox, security |
| Manager (30) | as above minus schedule, generator, verification, finance, profitability, support, subscription, institution, wallet |
| Finance (14) | morning-report, assistant, students, payroll, my-work, leave, hr, finance, profitability, tasks, feedback, wallet, inbox, security |
| Teacher (11) | assistant, teacher, teacher-info, my-pay, learning, my-work, leave, tasks, feedback, inbox, security |
| Guardian (7) | guardian, feedback, my-transport, my-wallet, career-consents, inbox, security |
| Student (5) | student, feedback, my-career, inbox, security |

Reached by links and covered by the e2e scripts: student detail, assessment detail, site preview, platform console/billing/demo requests (owner), employer, public inquiry, enrollment, pricing, demo, certificate verification, school site.

## Verification

- `pnpm typecheck` (api, web, mobile): pass.
- `pnpm test`: shared 64/64, api 125/125.
- `next build` (web): pass.
- Browser e2e scripts (`scripts/e2e-*.mjs`, each after `pnpm db:reset`, 2026-12-14 around 15:00-16:30 Kosovo time): 26 of 30 pass.
  The other 4 (`e2e-hr`, `e2e-infocenters`, `e2e-learning`, `e2e-notifications`) fail at the same step on the **old UI** (`bfe511a`) too, so they are not caused by the redesign (they look date/time dependent; `e2e-learning` finds the student's answer twice).
- Sidebar checks at 390px: drawer opens with focus inside, Escape closes and returns focus to the menu button, navigating closes it. Compact mode persists after reload. Language switch to German works.
- Lint: `next lint` is not configured in this repo (no ESLint config), so not run.

e2e script edits: `e2e-walkthrough.mjs`, `e2e-records.mjs` and `e2e-templates.mjs` now open the "Student i ri", "Importo studentë nga CSV" and "Planifiko orë javore" panels before filling them. No assertions were removed.

## Rollback

All changes are in the commits after `bfe511a` on this branch. To roll back, do not merge the branch, or `git revert` those commits. No data or schema migration is involved. UI preferences in `localStorage` (`edu.ui.*`) are harmless if left behind.
