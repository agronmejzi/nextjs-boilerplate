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

---

# Brief v2 (schedule generator, SQ dates, dashboard, header search)

Commits after `458d3c4` on the same branch. Same rules: no API, schema, permission or calculation changes; no new endpoints.

## Schedule generator (`/app/schedule-generator`)

Files: `app/app/schedule-generator/page.tsx` (rewritten), `components/generator-draft.tsx` (new).

- Five steps: 01 Cilësimet, 02 Grupet, 03 Profesorët, 04 Sallat dhe pajisjet, 05 Gjenerimi dhe kontrolli. Stepper with `aria-current="step"`, any step reachable; phones show "Hapi N nga 5" with a progress bar. Summary panel (sticky on wide screens, collapsible below). Fixed footer: Prapa, unsaved count, save school rules, Vazhdo.
- One page-level form state. Moving between steps writes nothing (checked: 0 requests). Edits stay when leaving a step and coming back (draft name, dates, start time, a group's sessions per week, a teacher's Monday time were all kept). The browser warns before leaving with unsaved edits.
- Separate save scopes, exactly as before: school rules, each group, each teacher, each room. Each record shows saving / saved / failed. Request bodies are unchanged.
- Teachers: day grid (from, to, derived status text, "Shmang" preference). "Kopjo orët te ditë të tjera" copies one day to the chosen days and asks before overwriting days that already have times. No leave is created here (note in the editor).
- Rooms: grouped by campus; warns when a group needs equipment that no room at its campus has, with a link to that group.
- Step 5: review rows (each with "Shko te hapi"), missing fields, stale inputs, then generate. Generate is disabled while edits are unsaved or fields are missing, and fires once (a double click sent exactly 1 POST). After an error it re-reads the draft list and opens a draft that was created anyway.
- Draft: placed/total, week view (day columns on desktop, agenda on phones) and list view, filters by group, teacher and room, unscheduled reasons with a link to the step that fixes them, skipped groups, violations. Drafts whose inputs changed after generation are marked stale.
- "Publiko orarin" opens a confirmation listing name, period, groups and number of weekly series, and says no notifications are sent. Cancel writes nothing (checked). Discard has its own confirmation.

### Field-to-control checklist

Every label of the old page is still on the new page (only the old subtitle `gen.sub` was replaced).

| Saved field (unchanged request) | Step | Control |
| --- | --- | --- |
| Draft name, effective from/to | 01 | text, `DateInput` × 2 (draft only, not saved until Generate) |
| School days, day start/end, travel minutes | 01 | day checkboxes, `TimeInput` × 2, number; "Ruaj rregullat e shkollës" |
| Groups included in the draft | 02 | checkbox per group, search, campus filter, select visible eligible, clear |
| Group sessions/week, minutes, needed equipment, preferred from/to, fixed teacher | 02 | per-group editor, "Ruaj" per group |
| Teacher programs, max hours/week | 03 | checkboxes, decimal field |
| Teacher availability per day (from/to), avoid days | 03 | day grid with `TimeInput`, "Shmang" checkbox, copy days; "Ruaj" per teacher |
| Room equipment | 04 | comma list per room, "Ruaj" per room |
| Generate (uses the saved rules) | 05 | "Gjenero draftin" (once) |
| Move a placement | 05 | edit form in the draft (day, start `TimeInput`, room) |
| Publish / discard | 05 | buttons with confirmation dialogs |

### Pre-existing behaviour kept (not changed)

- Teacher availability: if a teacher has no time window on any day, the solver treats them as available all day, every school day. As soon as one day has a window, only days with windows are available. The old label "bosh = gjithë ditën" suggested each empty day means all day; the new grid shows the real rule per day ("Gjithë ditën" / "Jo e planifikuar"). The saved data and solver are unchanged.
- A day with only "from" or only "to" is not saved (as before); the grid now says so.
- Generation uses the saved school rules, as before; that is why Generate waits for unsaved edits.

## Dates and times (section 4)

- `useFormat().date` in Albanian is now numeric `14.12.2026`; times were already 24-hour.
- New inputs in `components/ui.tsx`: `DateInput`, `TimeInput`, `DateTimeInput`, `MonthInput`. They show `14.12.2026`, `08:00`, `14.12.2026 08:00`, `12.2026` (English `14/12/2026`) regardless of the browser locale, accept typing (also ISO), keep a calendar picker button, and still send ISO values. They replace all 52 `type="date"`, 16 `type="time"`, 7 `type="datetime-local"` and 14 `type="month"` inputs.
- Notification bodies in the inbox show ISO dates in the interface format (display only).
- Not changed: assistant example questions contain ISO dates (the rule planner reads them), and stored document texts (e.g. the enrollment contract) keep the text they were signed with.

## Dashboard (section 5)

- Comparison period: a whole calendar month compares with the whole previous month; any other range, month to date included, moves both ends back one month (1-14 December vs 1-14 November; 31 March vs 28/29 February). It is a second call to the same `/v1/dashboard` with the same branch/program filters. The period is printed next to every comparison.
- Each priority KPI shows the change. A zero baseline shows the absolute difference ("+4 (baza ishte 0)"), never a percentage. Attendance shows percentage points. Missing data says "Pa krahasim".
- New enrollments: the existing `enrollments_active.detail.new` (enrollments created in the period), with the same comparison.
- Expenses and estimated profit: from course profitability through `/v1/analytics/branches` for the calendar month (finance.read and the analytics module, as on the analytics page). Previous month shown for reference only, because the current month is incomplete. Unallocated overhead is named when present. Without permission or module the card says why instead of showing a number.
- Quick actions: links to existing pages, each shown only with that page's permission (max 6).

## Header (section 6)

- The institution name in the top bar is replaced by a search field on wide screens (the sidebar still shows the school). Phones keep the school name and get a search button.
- Ctrl+K / Cmd+K opens it; arrows move, Enter opens, Escape closes and returns focus. Sources: the pages this user can open (same filter as the sidebar) and, only with `students.read`, students from the existing tenant-scoped `/v1/students?q=` after 2 typed characters (first 6, name and number only). Nothing is preloaded. Without `students.read` the field is labelled "Kërkim në module".
- Branch selector: not added. There is no app-wide branch context; pages that filter by branch (dashboard, analytics, students) have their own filter, and a second header selector would compete with them. Needs a product decision (and probably an API-side default) before adding.

## v2 verification (2026-12-14)

- Typecheck web/api/mobile: pass. `pnpm test`: shared 64/64, api 125/125. `next build`: pass.
- Sweep (6 roles × 360/390/768/1024/1366/1440, browser locale en-US, time zone America/New_York): no page errors; no ISO dates or AM/PM times in page text except assistant example questions and one inbox body (both handled above); one overflow on profitability at 360/390 fixed and re-checked.
- Generator: values kept across steps, 0 writes while navigating, generate disabled with unsaved edits, double click = 1 POST, publish cancel = 0 writes, no overflow at 1366/390. Same e2e run on the old UI (`bfe511a`) and the new UI stored identical drafts, group settings and published series.
- Search: Ctrl+K opens, Escape closes and returns focus to the trigger, arrows + Enter open a student page; checked at 1366 and 390.
- e2e: 26 of 30 pass. `e2e-hr`, `e2e-infocenters`, `e2e-learning`, `e2e-notifications` fail at the same step on the old UI too. Edited (no assertions removed): `e2e-generator.mjs` (walks the steps), `e2e-groups.mjs` (opens step 02 before looking for the new groups).

## v2 rollback

Revert the v2 commits (`51db429` onwards) or do not merge. No data or schema change.
