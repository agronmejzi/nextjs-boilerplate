# Decision log

Newest last. Each entry: context, decision, consequence.

**D-001 Repository shape (2026-12-12).** The project repository contained a fresh Next.js 15 + Tailwind 4
boilerplate. Decision: convert it into a pnpm monorepo and keep the boilerplate as `apps/web` (same Next,
React and Tailwind versions, same config files). Consequence: nothing of the original was discarded except
the starter page content and logos.

**D-002 Modular monolith.** One API process with modules (students, schedule, teaching, finance,
compensation, notifications) and a separate worker loop. Split services only when measured load requires it.

**D-003 Fastify + raw SQL (`pg`) instead of an ORM.** Substitution from "suggested baseline": the spec
needs row-level security, exclusion constraints, `AT TIME ZONE` recurrence and append-only grants, which
are clearer in SQL. Migrations are ordered `.sql` files tracked in `schema_migrations`.

**D-004 Tenant isolation in three layers.** (1) Service layer: the org comes only from a verified
membership; `X-Org-Id` is a selector, never trusted alone. (2) Database: every tenant table has an RLS
policy on `current_setting('app.org_id')`, set per transaction; the app role sees zero rows without it.
(3) Composite foreign keys `(org_id, x_id)` make cross-tenant references impossible. Workers list pending
work through narrow `SECURITY DEFINER` functions and process each item inside its own tenant context.

**D-005 Append-only ledgers.** The app role has no UPDATE/DELETE on payments, allocations, earnings,
session events, timeline events and audit events. Corrections are reversals or new rows.
Consequence: row locks for financial concurrency are taken on the invoice row, not the payment row.

**D-006 Money and time.** Money is integer cents (EUR for the pilot). Timestamps are `timestamptz` (UTC);
each campus stores an IANA zone (Kosovo uses `Europe/Belgrade`); weekly recurrences convert local wall time
with PostgreSQL `AT TIME ZONE`, so DST is handled by the database.

**D-007 Payable minutes and rounding.** Payable time = sum of active intervals between server-recorded
start/pause/resume/end events, truncated to whole minutes once per session. Earnings = minutes x rate /
basis minutes, rounded half-up once at the end. Hours are never rounded. Earnings are fixed at approval and
store the rate used, so later rate versions never change them (scenario B).

**D-008 Attendance evidence.** A schedule creates no attendance. Starting a class creates class-level
timeline events marked `class_session` ("does not confirm your child attended"). Teacher confirmation
creates separate `verified_teacher` events. Attendance can only be confirmed after the class starts.

**D-009 Notifications via transactional outbox + local inbox.** Domain changes enqueue outbox rows in the
same transaction. The worker renders per-guardian messages (sq/en) for in-app, email and WhatsApp and
stores them as `simulated_sent`. Deduplication: unique (event key, recipient, channel). Link status is
checked at delivery time, so revoking a guardian suppresses already-queued alerts (recorded as `suppressed`).

**D-010 Teaching session policy.** Start allowed from 30 min before planned start until planned end;
outside that window a reason is required (manual exception route) and the record goes to review.
Exceptions detected: late start, early finish, overtime, outside window, attendance missing, empty class,
forgotten stop (worker, 30 min after planned end). Records with exceptions need a manager note to approve.
Nothing is deducted automatically and no end time is invented. Thresholds are per organization.

**D-011 Self-approval is blocked** at the service layer for teaching records.

**D-012 Albanian dates in the browser.** Chrome ships trimmed ICU data without Albanian, so the web app
formats Albanian dates itself (month abbreviations, 24-hour time). Money uses the `de-DE` pattern
("300,00 €"), which matches local practice.

**D-013 Mobile navigation.** Phase 1 mobile uses simple in-app state (school + role switcher, two role
screens) and `expo-secure-store` for the token. Expo Router and secure deep links come in phase 2 when more
screens exist. The app has been type-checked and bundled for Android (Metro/Hermes); it has not been run on
a physical device or simulator in this environment.

**D-014 Guardian accounts.** Adding a guardian creates (or reuses) a global user with no password and a
`pending` link. Verification creates the guardian membership. Invitations and password setup are phase 2.
Demo seeds set passwords.

**D-015 Platform owner access model (phase 2).** Platform staff are global users in `platform_admins`
(not reachable by the app role). Cross-tenant reads happen only through `SECURITY DEFINER` functions that
re-check the caller and return aggregate counts. Reading a school's records needs a support grant that the
school's administrator approves; it is read-only (`support` role), expires, can be revoked, and every request
is written to the school's own audit log.

**D-016 Suspension.** A suspended institution keeps its data; its memberships are ignored at sign-in and
its webhooks are refused. Reactivation restores access. No data is deleted.

**D-017 Closures and history.** Closures cancel occurrences (never delete). Moves update one occurrence and
write an `occurrence_changes` row with before/after. Makeup classes are new occurrences linked by
`makeup_for`. Cancelled classes cannot be started, so absences cannot be recorded for them.

**D-018 MFA.** TOTP (RFC 6238, SHA-1, 30 s, 6 digits, ±1 step), implemented without dependencies and checked
against the RFC test vector. Secrets are encrypted with AES-256-GCM using `MFA_ENCRYPTION_KEY`. Each code is
accepted once. A password-only session for an MFA user is "pending" and can only call the verify endpoint.
Activating MFA revokes the user's other sessions. Institutions can require MFA for administrators and finance
(default on); the two demo institutions turn it off so the walkthrough stays short.

**D-019 Invitations.** When a guardian link is verified and the account has no password, a single-use
password setup link (72 hours, only its hash stored) goes out through the outbox as a simulated email.
Staff see the notification with the link hidden. Setting the password revokes the user's other sessions.

**D-020 Student files.** Files go through an `ObjectStorage` adapter (local filesystem driver now; an
S3-compatible driver can implement the same two methods). Keys are `<org_id>/<uuid>`, never the file name.
Uploads are JSON with base64 content (keeps the API one content type; 5 MB limit), and the declared type must
match the file's signature (JPEG, PNG, PDF only). Files are never public: staff with `students.read` get a
5-minute HMAC-signed link that names the tenant and document; the download re-checks the row under that tenant's
row-level security and is served with `nosniff`, `no-store` and a sandbox CSP. Medical documents are hidden
(not even listed) without `students.documents.sensitive`, which only administrators have by default.
CSV import always previews first; error rows are never imported, possible duplicates only when confirmed.

**D-021 Notification pipeline.** Outbox items fan out into one `notifications` row per recipient and channel
(`queued` or `suppressed` with a reason), then a delivery step sends queued rows through a `MessagingProvider`.
Only the sandbox provider exists: email/WhatsApp/SMS rows are `simulated`, in-app rows are really delivered.
Transient errors retry after 1, 5 and 15 minutes, then the row is `failed` and appears in the failed-delivery
queue; staff can retry or send a correction (a new row linked by `correction_of`; the original is never edited).
Provider callbacks only move status forward (sent < delivered < read), are deduplicated per message and status,
and resolve the tenant from the provider message id. Rules and templates are per school with code defaults, so
new events work without data migrations. In-app is always on for every enabled event. WhatsApp/SMS need a phone
on the user; without one they are suppressed with `no_phone`. Escalation: guardian alerts with an escalation time
that nobody has read in time go to managers once. Costs are sandbox estimates (email 0, WhatsApp 2, SMS 5 cents),
shown as estimates, not invoices. Notification rows take their creation time from the worker's clock.

**D-022 Campus presence.** Gate events are a separate append-only ledger from classroom attendance; nothing
infers class presence from a gate scan or a schedule. Readers authenticate with a per-device key (hash stored);
the tenant comes from the device. Card UIDs and QR contents are stored as salted hashes (org + kind + value), so a
card means nothing at another school and cannot be read back; QR content is shown once for printing. Two-way
readers without a direction button alternate entry/exit. A same-direction scan within the school's duplicate
window (default 120 s) is kept but marked duplicate; a re-sent device event id is a replay. Batches are processed
in event-time order; events that arrive more than 2 hours late are stored but do not trigger "live" guardian
alerts. A last entry with no exit after closing time (default 22:00) shows as "exit missing". Corrections void the
original (never edit or delete) and send a correction notice to every guardian alert that went out. The
"entered but not confirmed" alert fires once per class and child after the grace period (default 20 min), only if
the child entered that campus, did not leave before, and has no present/late confirmation; its wording says staff
are checking and does not call it an absence.

**D-023 Dashboard figures.** Each metric is one SQL aggregate over the records it names, returned with a link to
those records and the newest record time, so nobody has to trust an opaque number. Figures the viewer may not see
are returned as `null` with `no_permission` (never as 0). Academic performance is the average position of published grades on their scales (D-025). Attendance rate is in basis points of teacher-confirmed records only; schedules never count.

**D-024 Daily report and announcements.** The daily report is computed on request from the ledgers (no stored
copy); the worker only records that a child's report for a date was announced, once, at the school's local report
time, for children with a class or a gate event that day. The notification contains a link to the signed-in view,
not the content. "Unconfirmed" is used whenever no verified record exists, with a note that it does not mean the
event did not happen. Announcements to guardians go through the notification rules (`school_event`, `emergency`);
an emergency reaches each verified guardian once even with several children. Read confirmations and RSVPs are
stored per person; only publishers see counts and names.

**D-025 Grades, scales and publication.** A grade is stored on its assessment's own scale (numeric with step,
percentage or pass/fail; schools can add scales, and the built-in 1–5 scale with pass 2 is the default). Averages
convert each grade to its position on its scale (0–1), weight by the assessment weight, and are shown as a
percentage and on the default scale; with no published grade the average is "none yet", never 0. Rubric points and
quiz points convert to the scale the same way (pass/fail: half the points passes). Grades are drafts until the
teacher publishes them; drafts are invisible to students and guardians. A published grade is never edited: a
correction writes a new version with a reason (append-only `grade_versions`), and guardians get a correction
notice. Quiz marking is automatic only as a draft: choice questions are all-or-nothing, short-text answers that do
not match an accepted answer are flagged for review, and correct answers are never sent to students. Guardian
messages say a grade was published, not the grade itself (spec 12: sensitive details through authenticated views).
Certificate eligibility is shown (attendance at least 80% of teacher-confirmed records and a passing average);
issuing certificates is left for a later phase. Teachers manage only groups they teach (schedule series or
classes); students sign in with their own account linked to their student record.

**D-026 Read-only assistant.** The assistant reads data only through six named, parameterized queries; it cannot
write. Each query checks the person's permission in the API and runs in their tenant transaction with RLS, so a
model can never widen access. Every result carries its period, a plain-language method and the source records
(first 50, with the total count), and each question is logged (`assistant_queries`) and audited. The default
planner is offline keyword rules (Albanian and English), so the feature works with no external service and no
data leaves the platform. An optional Claude planner (`ASSISTANT_PROVIDER=anthropic`, model `claude-opus-5-5`,
server-side refusal fallback) chooses queries and writes the explanation; it receives figures and student numbers
but no student names, and if it is unreachable the offline planner answers and says so. Enabling it sends school
figures to Anthropic and is the school's decision (to record in its processing register); it stays off in the
pilot until approved. Answers are exported as CSV for spreadsheets; PDF reports, schedule drafts (which will need
explicit human confirmation before anything is saved) and tutoring for students are later work.

**D-027 Pay periods, statements and payments.** Each approved earning belongs to exactly one statement month
(`teaching_earnings.pay_month`). Finance locks a month only after it has ended; locking writes one snapshot
statement per teacher (`pay_statements`, append-only) and sends an in-app notice. A locked month never changes:
a record approved later is paid in the next open month at the rate in effect on the class date (and the approval
needs a note), and any other change is a documented adjustment posted to an open month with the month it relates
to. Approval and payment stay apart: payments (`pay_disbursements`) are recorded only for locked months, are
idempotent, cannot exceed the outstanding gross, and are reversed by a new negative row. The platform does not
calculate tax or contributions (no reviewed local rules yet); finance enters the amount withheld on each payment so
gross and take-home are both visible. Locking, approval and postings for one month are serialised with a
transaction-scoped advisory lock. PDF statements and the Excel export are generated in-process by small writers
(standard PDF fonts with WinAnsi encoding, uncompressed XLSX) to avoid new dependencies. `pnpm db:reset` now also
seeds last month's delivered classes for the two pilot teachers (`seed-history.ts`) so the pay screens have data;
the automated tests do not use that history.

**D-028 HR, leave ledger and substitution.** Leave is counted in minutes on each person's own work schedule
(`staff_profiles.work_schedule`, `day_minutes`), so partial days and part-time staff need no special cases; screens
show hours and days. Balances come only from an append-only ledger (`leave_ledger`: entitlement, carryover, used,
reversal, adjustment); approval posts one `used` row (unique per request and kind), and cancelling approved leave
posts a reversal instead of deleting anything. Available balance subtracts approved future leave, and pending
requests are shown as a projection. Sick-leave documents are readable only with `hr.medical`; disciplinary records
only with `hr.restricted`. Approving leave opens one substitution per affected class; candidates are ranked by
qualification, conflicts, travel between campuses, weekly load and cost, but the class teacher changes only when a
substitute accepts (the original teacher is kept on the occurrence and the change is in its history). Guardians
receive one notice per student per change and never the reason for the absence. Annual entitlements in
`pnpm db:reset` (20 days, plus 3 carried over for teachers) are demo data, not a statement of Kosovo labour law.

**D-029 Staff attendance and teaching overlap.** Shift events are append-only (`staff_shift_events`); a wrong
entry is voided by a new row, and every manual entry needs a note. Daily figures are derived, never stored, by
the shared `computeShiftDay`, so the API and screens agree. Breaks and personal exits are unpaid; official errands
count as work. Teaching that overlaps a shift is removed from shift time: it is paid through teaching pay, so it
can never be paid twice or become shift overtime. A shift without a checkout stays open and is flagged; nothing
is closed automatically. Overtime is a decision (approved or declined with a reason) by HR or the person's
manager, never by the person. Each profile records when tracking started (`shifts_from`) so earlier days are not
reported as absences. Teachers paid per class do not check in unless HR enables shifts for them.

**D-030 HR dashboard, reminders and monthly summary.** The dashboard separates a mutually exclusive headcount (one
bucket per person, adding up to all staff) from indicators that may overlap and are never summed. Reminders are
generated by the worker at most every ten minutes, stored once per subject and date (`hr_reminders`), and sent
in-app to HR and the manager only; messages carry names and dates, never a leave type, reason or medical detail.
The monthly summary for finance gives hours and days only (paid/unpaid leave without types) and approved
teaching pay; it does not calculate salary, tax or contributions.

**D-031 Self-service cases and the HR assistant.** One case model serves all twelve request types, with a number,
an owner chosen by type, a status, timestamps, attachments and an append-only history (`hr_case_events`, with an
ordering sequence). Concerns and resignations are restricted to the requester, the owner and people with
`hr.restricted`; managers see their team's other cases read-only. Closing a case never changes attendance or pay:
HR applies corrections through the attendance and payroll screens, which keep their own audit trail. The
assistant gains seven read-only HR queries; each checks its own permission in the API (a teacher may ask about
their own leave, not a colleague's), medical leave types stay hidden without `hr.medical`, and every answer says
that a person makes personnel decisions. The optional Claude planner receives the same rule in its instructions.


**D-032 Teaching-session verification.** Verification is off by default and chosen per school: mode `off`,
`flag` (a failed check marks the record for review) or `require` (a failed check blocks the action unless the
teacher writes a reason, which also flags it). Methods are a room code (printed as a QR sticker that opens the
teacher screen with the code filled in; codes can be rotated), a single browser location reading at the tap,
compared with the campus point and radius (a reading less precise than the radius does not pass), and the school
network (public IP or IPv4 CIDR; set `TRUST_PROXY` behind a reverse proxy). One passing method is enough. Only the
result is stored on the session event (method, pass/fail, distance rounded to 10 m): no coordinates, no IP, and
nothing is tracked between start and end. This checks presence at a moment; it is not proof against a determined
person sharing a code, which is why the default reaction is review, not a pay change.

**D-033 Exception workflow.** All thresholds (start window, late, missed, early finish, overtime, left open) are
school settings; "missed" must be at least "late". Detection only flags: pay is never deducted, and a class that
was never started gets no time record. Its review outcome (not held, excused, makeup planned, held but not
recorded) is a note; if a class was held without a record, pay is added as a documented payroll adjustment (D-027).
Teachers get one in-app reminder per class and kind (not started, left open, explanation requested) and add
explanations that are append-only. Teaching during the teacher's own approved leave is flagged as overlapping work
but not blocked, because the leave may have been taken back informally; a person decides.

**D-034 Course profitability basis.** The report is accrual-based and says so. An enrollment's invoice is earned
evenly over the group's planned (not cancelled) classes from the enrollment start, as each class is held; a course
with no planned classes earns nothing yet. Collections are payment allocations by received date (reversals are
negative). Teaching cost is approved teaching pay by class date (unapproved records are counted and shown, not
estimated). Room cost is booked hours of held classes times the room's hourly cost. Material and other costs are
append-only entries per group; overhead is entered per month for the school or a campus and split by held hours
with largest-remainder rounding, so the parts add up to the entry; overhead with no classes to carry it is shown
as unallocated. Receivable follows the brief (earned - collected; negative = prepaid). Margin is undefined at zero
revenue. Only invoices in the school currency are included; others are counted and left out (no conversion).
The report needs `finance.read` and `compensation.read_all`, because a group's teaching cost can reveal one
teacher's pay.

**D-035 Pay bases.** Bases split in two. Class bases (per 60 min, per 45 min, per session, per student present)
are valued once, when a class record is approved, and fixed in `teaching_earnings` (a per-student rate counts
students marked present or late). Period bases (per teaching day, monthly pay, base plus overtime, revenue share,
completed course) are valued per pay month from approved records: classes under them are listed at EUR 0 and the
month gets one line, so nothing is paid twice. Period versions start on the 1st of a month, so one version covers
a whole month; the version in effect at the month's end applies. Revenue share and completed course apply to one
group. Policy lives on each rate version: breaks paid or not, rounding applied once to a class's minutes, and late
cancellations (closure less than N hours before the class) paid at the planned minutes unless a makeup class
replaces it. Substitutes are paid at their own rate because a class is paid to the teacher who taught it.
Monthly lines appear live on an open month's statement and are frozen in the snapshot at lock.

**D-036 Admissions intake and dedupe.** Unauthenticated intake never trusts a tenant id from the payload: the web
form is routed by the school's form key (64 random hex characters, rotatable) and lead-ad/WhatsApp events by the
page id or number the school registered (unique per provider), through SECURITY DEFINER lookups that return only
the org id. Provider events are signed (HMAC-SHA256 of the raw body, as for payments) and recorded by event id,
so a replay returns the first result. A lead matches another by normalized email or phone (digits, Kosovo local
numbers get 383). Inquiries from the form or a provider join the open matching lead as a new history entry (a
lost lead reopens to new), because the same family often writes on several channels; staff entering a lead by
hand see the match and must confirm to create a second one (siblings share a parent's phone). Leads are assigned
to the active admissions person with the fewest open leads whose membership covers the lead's campus. Outbound
emails, WhatsApp and SMS logged on a lead are recorded as simulated; the pilot sends nothing. Conversion needs
`students.write` (and `enrollments.write` to enroll) on top of `admissions.manage`, and goes through the normal
student duplicate check. Acquisition cost uses spend entered per source, campaign and month (append-only, signed
corrections); leads count in the month they arrived in the campus time zone.

**D-037 Online enrollment trust and completion.** The applicant never has a staff session: the form key chooses
the school when an application starts, and afterwards a random 256-bit bearer token (stored hashed) identifies the
application and its school; the path id must match it. Recovery uses email plus a 10-character code shown once at
start (stored hashed, rate-limited); resuming rotates the token. A second start with the same email while a draft is
open is refused rather than handing out the draft. Electronic signing is a click-to-sign with the typed full name
of the right person (the named guardian under 18, the student from 18), stored with time, IP, user agent, contract
version and the SHA-256 of the exact text; it is evidence of agreement, not a qualified electronic signature, and
the contract text is a sample for the school's lawyer to replace. A clean submission completes automatically. The
guardian link is created verified only when the student record is created from this signed application (nobody
else can be linked to that new record); for an existing student the link stays pending for staff verification.
A possible existing student (same date of birth with the same name or contact) or a full group goes to review.
The same student and course in another open or completed application, or an active enrollment in the course, is
refused. Card payment is the sandbox provider only. Max 6 installments in the pilot.

**D-038 Timetable generator is a draft, not a writer.** The solver lives in `@edu/shared` (pure TypeScript, no
database) so it can be tested and benchmarked alone. It builds a weekly pattern (weekday + start time) on a
30-minute grid: each class gets a domain of (teacher, room, start) options filtered by every hard rule, the most
constrained class is placed first, conflicts are repaired by bounded backtracking with restarts, and a local
search improves the soft score until a time budget (default 3 s, max 20 s) runs out. A class with no option is
reported with the reasons that emptied its domain rather than forcing a broken placement. Existing classes in the
period are busy blocks; groups that already have classes in the period are skipped (reported) so the generator
never moves classes students already know about. The result is a draft that staff can edit; every edit is
re-validated with the same validator, and publishing is refused while any hard rule is broken. Publishing creates
ordinary class series, so attendance, payroll and notifications work unchanged. Teacher qualifications edited here
replace the teacher's program list. The solver is a heuristic, not an optimal solver: fast and explainable over
proven optimal.

**D-039 Group formation proposes, people decide.** Cohort proposals are computed by a pure function in
`@edu/shared` and stored as drafts; nothing is created until someone with groups.write approves (managers can
propose and edit but not approve). Pools never mix campuses or levels, and age bands (under 12, 12-17, 18+) only
when staff ask, because adult courses often mix ages. Seats go first to applicants who can attend a chosen slot,
then in waitlist order (first come, first served); a pool smaller than the minimum size waits rather than forming
an unviable group. Sizes are balanced rather than filling cohorts one after another, so 47 with three rooms of 16
gives 16/16/15. A partner who is not in the same cohort (including one left on the waitlist) is an unmet
preference, not a hard rule. Approval re-checks that every member is still in this proposal, so a withdrawal or a
competing proposal cannot be overwritten silently. Applicants who are not students yet are marked placed and their
lead moves to applied; creating the student record stays in admissions/online enrollment, which handle consent,
guardians and contracts.

**D-040 Student support is a prompt for a conversation.** Signals are simple, explainable rules with thresholds the
school sets, each kept as a separate flag with the records behind it; there is deliberately no combined risk
score, no ordering by severity (newest first), no ranking and no automatic contact with the student or guardian or
any effect on grades, access or enrollment. Only support.manage (school admin, manager) sees flags. Staff can
mark an evidence record as wrong with a reason (kept append-only); the rules then ignore that record. A flag that
nobody has acted on clears itself when the signal stops holding; once staff have recorded a meeting it stays until
they close it, with "no longer holds" shown. A dismissed or resolved flag is not reopened by the same evidence, only
by new records. Closed flags keep their evidence for 180 days, then are archived without evidence so they never
become a permanent label. The scan uses the UTC date; schools in other time zones see at most a few hours of shift.

**D-041 Certificates: snapshot, token, minimum disclosure.** An issued certificate stores what was printed
(title, holder name, rendered text, signatories), so later template edits or a student's name change do not alter
it; reissue or renew instead. The verification token is the certificate id plus a truncated HMAC-SHA256 under a
server secret (`CERTIFICATE_SECRET`), so it needs no stored secret per certificate, the PDF can be regenerated, and
an id alone or a forged token is indistinguishable from an unknown one. Rotating the secret invalidates all printed
QR codes, so it must be kept stable. The public endpoint crosses tenants only through a SECURITY DEFINER function
that returns the minimum fields; the holder's name is masked (first name and initials) unless the school chooses
the full name. Serials are global-unique and carry a mod-36 check character to catch typing errors. Signatures are
printed names with a statement that authenticity is confirmed by the QR code; this is not a qualified electronic
signature, and diplomas with legal standing may need the school's official process.

**D-042 Inventory history is append-only; quantities are derived.** Asset changes that matter for accountability
(moves, custodian, status, loans, returns, service) are written to `asset_events`, which the app role cannot update
or delete, so the history can be trusted in an audit. Consumable quantity is never stored: it is the sum of
`stock_movements`, and a stock count records the difference to the counted quantity, so every correction is
visible. QR labels encode a staff-app URL with the tag, not data about the asset: scanning without a session shows
nothing. Service due dates are computed from the last maintenance/inspection (or registration) plus the interval.

**D-043 Tasks are private to the people involved; reports are snapshots.** A task is visible to its assignee and
its creator; seeing or assigning everyone's tasks needs `tasks.manage`, so staff can keep personal to-dos without
exposing them, and a teacher cannot push work onto a colleague. Recurrence lives on the task: completing it creates
the next one from the previous due date (not the completion date), so a late week does not shift the schedule; a
partial unique index allows only one open task per series. Overdue reminders go to the assignee (or the creator if
nobody is assigned) at most every 3 days per task, to avoid daily noise. The weekly report for the previous ISO week
is computed in the campus time zone and stored once (`task_weekly_reports`), so later edits do not rewrite what
managers were told; the current week is computed live.

**D-044 Survey anonymity by separation and thresholds.** Whether a person answered (`survey_recipients.responded`)
and what was answered (`survey_responses`) are stored in separate tables with no link and no timestamp finer than a
day, so not even a database administrator can join them. Results, each question, comments and each campus cell are
shown only with at least the survey's threshold of answers (default 5, floor 3 enforced in shared code). This does
not defend against every differencing attack (for example comparing results before and after one more answer), so
results are not shown live per answer to teachers and the threshold cannot be lowered. Anonymous complaints store no
submitter at all, so they cannot be answered; named ones get replies, while internal notes stay internal.
Corrective actions reuse staff tasks (with a `source` link) so they appear in the assignee's task list, reminders and
weekly reports instead of a second tracker. End-of-course surveys are started by the worker from the timetable (last
class within 7 days) with built-in questions in the school language; schools can switch this off.

**D-045 Morning report: built per reader, delivered as counts.** The report is assembled separately for each reader
from the same permission checks as the rest of the API, so a manager without finance access gets no money section
(absent, not zero). The notification text contains only counts and the date; amounts, names and details are on the
signed-in page, which is the "secure link" (no bearer links that could be forwarded). Each reader's copy is stored so
the page shows exactly what was sent that morning; other days are computed live. Expenses are course costs until a
general expense ledger exists, and teaching pay approved yesterday is shown but not subtracted (it is paid monthly).

**D-046 Branch analytics reuse the profitability ledger.** Money per campus is computed from the same accrual figures
as course profitability (requirement 24), filtered by the campus's groups, instead of a second set of finance queries.
Every invoice, earning and cost already belongs to one group, so campuses add up to the school without double counting;
shared costs are split by classes held and any part with no classes is reported as unallocated. Students are counted
in each campus they study in, and once in the school total, with the overlap shown. Money columns need finance.read; a
manager with dashboard.read sees the operational comparison only. Rejected: a materialised analytics table (stale data
and a second truth for the pilot's volume).

**D-047 Subscriptions: illustrative until approved, entitlements stored, core never switched off.** The spec's example
prices seed the catalog with `pricing_status = illustrative`. Invoices issued from an illustrative price are
`illustrative`: visible for planning, never payable, never make a school past due. Only the platform owner's typed
approval ("APPROVE PRICING", audited in the platform log) makes a price commercial, and editing an approved price
resets it. Subscriptions snapshot prices when a plan is chosen. Enabled modules are stored on the subscription and
recomputed on every state change, so each gated request is one indexed lookup in `authenticate`. Trials include every
module; restricted (unpaid past grace) and cancelled subscriptions lose add-on modules only, never the core or the
school's records. Billing days are UTC dates; upgrades are prorated by whole days left (rounded down, in the school's
favour); downgrades wait for the period end. Payments are recorded manually by the owner (sandbox); there is no card
provider. The catalog is platform data guarded by a trigger (owner staff only; system may only add missing rows);
subscription rows are tenant data reached by the owner only through the school's tenant context after an owner check.
The demo pilot schools are `pilot` (no invoices); `pnpm db:reset` turns the second demo school into an active
Professional customer with illustrative invoices and an open request.

**D-048 Institution templates are configuration over one core.** A template is code-defined data (shared
`TEMPLATES`): terms, grading kind, year structure, billing model, guardianship rule, recommended modules and plan.
The school stores only its template code and overrides (`organizations.template_settings`), so templates can improve
without migrating schools. Applying a template is non-destructive: records, existing grades and invoices are untouched;
only the default grading scale for new assessments changes (and a 5-10 scale is created for universities). Terms reach
the interface through `/v1/me` labels that overlay translations. Only the professional academy is marked ready; the
others are previews until validated with a real school of that kind. Year structure and billing model are recorded for
the onboarding conversation and later automation; they do not yet change scheduling or invoicing.

**D-049 Transport: trip-scoped positions, driver-scoped operation, no fabricated connector.** Positions are stored on
trips (last position plus an append-only event log), never on people, and are shown to guardians only for their own
children's running trips within 30 minutes of departure/arrival. Drivers are ordinary staff accounts linked to a driver
record; they operate only their own routes, so no new role was added. Scans reuse campus credentials (QR/RFID) and are
idempotent by key and by (trip, student, kind), so retries and double taps never send a second alert. Estimates use the
delay seen at the last stop reached and never move earlier than the plan. Fares become ordinary school invoices (one
per rider and month) so payments, reminders and reversals reuse finance. The SCAN Ride & Delivery connector is not built
because no verified API was supplied; the trip and scan endpoints are the integration point when it is.

**D-050 Wallet: sandbox only, real money switched off in code.** The spec forbids real stored value until the provider
and legal requirements are verified, so `REAL_MONEY_ENABLED` is a constant, not a setting, and a school can choose only
`off` or `sandbox`. Every ledger row has `simulated = true` enforced by a CHECK, and every screen carries the simulation
notice. Top-ups are modelled as a partner report (pending, then confirmed) so a real adapter can replace the sandbox
without changing the ledger. Balances are sums of an append-only ledger; refunds are new entries linked to the purchase.
Purchases take a per-student advisory lock before reading the balance and limits, so concurrent tills cannot overspend.
Only guardians fund wallets (no staff top-ups, to avoid cash handling outside finance), and limits are the guardian's
decision; finance can also edit them for support cases, with an audit entry.

**D-051 Career center: employers are confined, students decide what is shared, guardians decide for minors.** Employers
are external people, so they get their own role whose only permission is `careers.employer`, and `authenticate()` also
refuses every path outside `/v1/careers/employer` (and account basics) for an employer-only account. That second gate
means a future route that forgets a permission check still cannot leak school data to an employer. An application
stores a frozen snapshot of what the student chose to send (CV, cover note, chosen certificates with public
verification links); employers read only that snapshot and there is no endpoint to list or search students. For students
under 18 the snapshot is created only when a verified guardian consents, so nothing reaches the employer before. Staff
register and verify employers (verification note required); contacts get an account invitation only after verification,
and school members cannot double as employer contacts. Skills matching is a simple share of the vacancy's skills,
shown to the student and, as a suggestion list, to staff only.

**D-052 Website builder: one draft document, frozen publications, live data at read time.** A school's whole site is
one validated JSON draft (settings, pages, staff, news, gallery), so preview and publish are atomic and simple to reason
about; publishing copies the draft and appends the snapshot to `site_publications`. Courses, fees and seats are not
copied: they are read from the school's groups when the page is served, so the site never shows a stale price. Public
requests resolve the school through `site_org()` (slug, or `~domain` for a verified domain, only for published sites of
active schools with the site_builder module) and then run under that school's RLS context; images are served only if the
published document references them. Custom domains need a TXT record (`_edu-verify.<domain>`) and are unique across the
platform; Next middleware maps a verified host to its site and unknown hosts get a 404. SVG uploads are refused because
they can carry script. Public pricing never shows a price the owner has not approved (D-047).


**D-053 Editing an assessment after creation.** Title, instructions, dates and the late policy can change at any time
before cancellation. Kind, scale, rubric and quiz questions stay fixed because grades depend on them; the weight is locked
once any grade is published, since changing it would silently move published averages. When a published assessment gets
a new date, families are notified again with a new deduplication key per change. A moved class (single-occurrence
reschedule) now alerts each enrolled child's guardians once per move with the new time and room; the internal reason is
not sent.

**D-054 Files on HR records.** HR record files use the same storage rules as leave documents (private object storage,
content sniffing, 5 MB). Reads are audited. Files on restricted kinds (disciplinary) answer 404, not 403, to anyone
without hr.restricted, including the person themselves, so their existence is not revealed. The file table is
append-only.
