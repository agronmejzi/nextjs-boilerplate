# API v1 (summary)

Base URL `http://localhost:4000`. JSON. Auth: `Authorization: Bearer <token>` from `POST /v1/auth/login`.
Users with several institutions send `X-Org-Id`; the server accepts it only with an active membership.
Request schemas: `packages/shared/src/schemas.ts`. Response types: `packages/shared/src/contract.ts`.
Errors: `{ "error": { "code", "message", "details?" } }` with 400 validation, 401, 403, 404, 409 conflicts.

| Method | Path | Purpose | Permission |
|---|---|---|---|
| POST | /v1/auth/login, /v1/auth/logout | Session (rate limited: 10/min) | none |
| GET | /v1/me | User and memberships | signed in |
| GET | /v1/catalog | Campuses, rooms, teachers, groups | groups.read or students.read |
| GET/POST | /v1/students | List / create (409 `possible_duplicate` unless `confirmDuplicate`) | students.read / write |
| GET | /v1/students/:id | Detail with guardians and enrollments | students.read or verified guardian |
| POST | /v1/students/:id/guardians | Add pending guardian link | students.write |
| POST | /v1/guardian-links/:id/verify, /revoke | Verify / revoke | guardians.verify |
| GET/POST | /v1/students/:id/documents | List / upload (JSON: kind, filename, contentType, dataBase64; JPEG/PNG/PDF, 5 MB) | students.read / write (+ students.documents.sensitive for medical) |
| POST | /v1/documents/:id/link | 5-minute signed download link | students.read |
| GET | /v1/files/:token | Download through a signed link (no session needed) | signed link |
| GET/POST | /v1/students/:id/contacts | Emergency contacts | students.read / write |
| POST | /v1/students/import/preview | CSV preview: per-row status, errors, duplicates, `errorCsv` | students.write |
| POST | /v1/students/import/commit | Create valid rows (duplicates only with `includeDuplicates`) | students.write |
| POST | /v1/students/:id/enrollments | Enroll; issues invoice + installments | enrollments.write |
| GET | /v1/students/:id/timeline | Child event timeline | verified guardian or students.read |
| GET | /v1/guardian/children | Verified children of the caller | timeline.read_linked |
| POST | /v1/schedule/series/preview | Dates + conflicts, writes nothing | schedule.write |
| POST | /v1/schedule/series | Publish (409 `schedule_conflict` with details) | schedule.write |
| GET | /v1/schedule/series, /v1/occurrences?from&to&groupId | Read schedule (teachers: own only) | schedule.read |
| GET | /v1/teacher/me, /v1/teacher/today?date | Teacher's own record / classes | sessions.operate_own |
| POST | /v1/occurrences/:id/session-actions | `start/pause/resume/end` + `idempotencyKey` (+ `manualExceptionReason`) | assigned teacher |
| GET | /v1/occurrences/:id/roster | Roster with attendance | assigned teacher or sessions.read_all |
| POST | /v1/occurrences/:id/attendance | Confirm present/late/absent (after start) | assigned teacher |
| GET | /v1/approvals/teaching?status | Records with computed amounts | teaching.approve |
| POST | /v1/approvals/teaching/:id/approve, /reject | Idempotent approve; note required for exceptions | teaching.approve, not own |
| POST | /v1/compensation/rates | New rate version | compensation.rates.write |
| GET | /v1/teachers/:id/compensation, /rates | Earnings / rates | own record or compensation.read_all |
| GET | /v1/finance/overview | Receivables and teacher payables, separately | finance.read |
| GET | /v1/invoices, /v1/invoices/:id | Invoices with installments and payments | finance.read |
| POST | /v1/payments | Cash/bank payment (`idempotencyKey`) | finance.write |
| POST | /v1/payments/:id/reverse | Reversal (`idempotencyKey`, reason) | finance.write |
| POST | /v1/webhooks/sandbox-payments | Sandbox card provider, HMAC-SHA256 in `x-sandbox-signature` | signature |
| GET | /v1/notifications[?scope=all] | Inbox (own; staff can see all incl. suppressed) | signed in / notifications.read_all |
| POST | /v1/notifications/:id/read | Mark own notification read (stops escalation) | recipient |
| GET/POST | /v1/me/notification-preferences | Own channel preferences (email, WhatsApp on; SMS off by default) | signed in |
| GET/POST | /v1/notification-rules | Rule matrix (defaults merged with school changes) / change one event | notifications.read_all / manage |
| GET/POST | /v1/notification-templates | Effective templates / save a school template (placeholders checked) | notifications.read_all / manage |
| POST | /v1/notification-templates/reset | Back to the built-in template | notifications.manage |
| GET | /v1/notifications/log[?status&channel] | Delivery log with attempts, errors, cost | notifications.read_all |
| GET | /v1/notifications/summary[?from&to] | Counts and sandbox cost by channel and status | notifications.read_all |
| POST | /v1/notifications/:id/retry | Requeue a failed delivery | notifications.manage |
| POST | /v1/notifications/:id/correction | Correction notice to the same person and channel | notifications.manage |
| POST | /v1/webhooks/sandbox-messaging | Signed provider status callback (delivered/read/failed) | HMAC signature |
| GET | /v1/audit | Latest audit events | audit.read |
| POST | /v1/auth/mfa/verify | Second sign-in step (`code`) | pending session |
| POST | /v1/auth/mfa/enroll, /v1/auth/mfa/activate | Start TOTP enrollment / confirm with a code | signed in |
| GET | /v1/auth/sessions; POST /v1/auth/sessions/:id/revoke | Own sessions | signed in |
| GET | /v1/calendar/closures | Closures | schedule.read |
| POST | /v1/calendar/closures/preview, /v1/calendar/closures | Impact preview / apply closure | schedule.write |
| POST | /v1/occurrences/:id/reschedule | Move one class (409 with explanation on conflict) | schedule.write |
| GET/POST | /v1/occurrences/:id/makeup-options, /v1/occurrences/:id/makeup | Makeup proposals / create | schedule.write |
| GET | /v1/occurrences/:id/history | Change history | schedule.read |
| GET/POST | /v1/platform/organizations; POST .../:id/suspend, .../reactivate | Institutions (aggregate) | platform admin + MFA |
| POST | /v1/platform/support-requests; GET /v1/platform/audit | Request support access / platform audit | platform admin + MFA |
| GET | /v1/support-requests; POST .../:id/approve, .../revoke | School controls support access | support.approve |

## Campus presence (requirement 13)

| Method | Path | Purpose | Access |
|---|---|---|---|
| POST | /v1/devices/scans | Scanner / access-system events `{events:[{deviceEventId, credential, direction?, occurredAt}]}`; per-event result: accepted, duplicate, replayed, unknown_credential, rejected_future_time | `X-Device-Key: <deviceId>.<secret>` |
| GET/POST | /v1/campus/devices | List / register a device (key returned once) | campus.attendance / campus.devices |
| POST | /v1/campus/devices/:id/deactivate | Disable a device key | campus.devices |
| GET/POST | /v1/students/:id/credentials | List (no values) / issue QR (value returned once) or add an RFID/NFC card | campus.devices |
| POST | /v1/credentials/:id/revoke | Disable a card or QR | campus.devices |
| GET | /v1/campus/presence?campusId&date | Per-student state (on campus, left, exit missing) with all events | campus.attendance |
| POST | /v1/campus/presence/manual | Manual entry/exit, optionally back-dated | campus.attendance |
| POST | /v1/campus/presence/:id/void | Correct a wrong event; alerted guardians get a correction | campus.attendance |

## Information centers, announcements, daily report, dashboard (requirements 06, 14, 15, 17)

| Method | Path | Purpose | Access |
|---|---|---|---|
| GET | /v1/students/:id/info-center | Current/next lesson (countdown), coming days, holidays, attendance, issued certificates | verified guardian or students.read |
| GET | /v1/students/:id/daily-report[?date] | Campus entry/exit, lessons, unconfirmed items, tomorrow | verified guardian or students.read |
| GET | /v1/teacher/info-center?from&to | Own schedule, days without classes, changes, announcements, own leave, substitutions given/covering | sessions.operate_own |
| GET/POST | /v1/announcements[?all=1] | Visible announcements with own response / publish (guardian ones notify) | signed in / announcements.write |
| POST | /v1/announcements/:id/respond | `{acknowledge?, rsvp?}` | audience member |
| GET | /v1/announcements/:id/responses | Who confirmed / RSVP | announcements.write |
| GET | /v1/dashboard?from&to&campusId&programId | Metrics with links and newest record time (incl. other_costs with finance.read) | dashboard.read |

## Learning and assessment (requirement 07)

Teachers act only on groups they teach (a schedule series or class in the group); school admins on every group
(`learning.manage_all`); managers read everything (`learning.read_all`). Students and verified guardians see
published lessons and assessments and **published** grades only; quiz answers never reach them.

| Method | Path | Purpose | Access |
|---|---|---|---|
| GET/POST | /v1/grading-scales | List (built-in 1–5, 0–100, pass/fail created on first use) / add a scale | learning staff / learning.manage_all |
| GET | /v1/learning/groups | Groups I can teach (or all, for admins/managers) with draft-grade counts | learning staff |
| GET | /v1/groups/:id/learning | Lessons and assessments with submission and marking counts | teaches group or learning.read_all |
| POST | /v1/groups/:id/lessons | `{title, body, occurrenceId?, publish}` | teaches group |
| POST | /v1/lessons/:id/publish | Make a lesson visible | teaches group |
| POST | /v1/lessons/:id/files, /v1/assessments/:id/files | Attach PDF/JPEG/PNG (signature checked, 5 MB) | teaches group |
| POST | /v1/groups/:id/assessments | `{kind, title, instructions, scaleId?, weight, scheduledAt?, dueAt?, acceptsSubmissions, allowLate, rubric?, questions?, publish}` | teaches group |
| PATCH | /v1/assessments/:id | Edit title, instructions, scheduledAt/dueAt (null clears), allowLate, weight (409 grades_published once grades are out); a new date on a published item re-notifies families | teaches group |
| POST | /v1/assessments/:id/publish, /cancel | Publish (notifies guardians: homework_assigned / test_scheduled) / cancel (not after grades are published) | teaches group |
| GET | /v1/assessments/:id/gradebook | Roster, submissions, answers, current grades, version history | teaches group or learning.read_all |
| POST | /v1/assessments/:id/grades | Draft grades `{grades: [{studentId, score? \| rubricScores?, excused, feedback}]}`; 409 if already published | teaches group |
| POST | /v1/assessments/:id/grades/publish | Publish drafts (all or `studentIds`); notifies grade_published (no score in the message) | teaches group |
| POST | /v1/grades/:id/correction | New version of a published grade with `reason`; notifies grade_corrected | teaches group |
| GET/POST | /v1/question-bank[?programId] | Questions per program with correct answers / add | learning.teach or manage_all |
| POST | /v1/question-bank/:id/archive | Retire a question | learning.teach or manage_all |
| GET | /v1/me/student | The signed-in student's record id | signed in |
| GET | /v1/students/:id/learning | Subjects with weighted averages, progress, attendance, certificate eligibility; assessments with own status and published grades; materials | the student, verified guardian, teacher of the student's group, learning.read_all |
| GET | /v1/assessments/:id/quiz | Quiz questions without answers | learning.submit (own enrolled student) |
| POST | /v1/assessments/:id/submissions | `{body, answers?, files[]}`; late flag; quizzes are auto-marked into a draft grade | learning.submit |
| POST | /v1/learning-files/:id/link | 5-minute signed link after the access check | per owner record |

The daily report (`/v1/students/:id/daily-report`) now includes `grades` (published or corrected that day) and
`homework` (set that day or due the next day); the dashboard's `academic_performance` is the average position of
published grades on their scales, in basis points.

## Read-only assistant (requirement 11)

| Method | Path | Purpose | Access |
|---|---|---|---|
| GET | /v1/assistant | Provider in use (`rules` or `claude`), example questions, own last 20 questions | assistant.use |
| POST | /v1/assistant/questions | `{question}` → `{answer, provider, results[{tool, input, range, method{sq,en}, columns, rows, sources, sourceCount, totals, unavailable?}], needsDetails?}` (30/min) | assistant.use; each query also needs its data permission (finance.read for money, students.read, schedule.read) |
| GET | /v1/assistant/questions/:id/results/:index/csv | CSV of one result with question, period and method (UTF-8 with BOM, formula-safe) | the person who asked |

Queries: `monthly_collections`, `overdue_debts`, `enrollment_trend`, `cancellations`, `room_availability`, `repeated_absences`.
A query the person may not run returns `unavailable: "no_permission"` and no rows. There are no tools that change data.

## Teacher pay periods, statements and payments (requirements 20, 21, 22)

| Method | Path | Purpose | Access |
|---|---|---|---|
| GET | /v1/approvals/teaching?status&teacherId&groupId&month=YYYY-MM | Teaching records to review, filtered | teaching.approve |
| POST | /v1/approvals/teaching/bulk-approve | `{sessionIds[]}` → `{approved, skipped, results[{teachingSessionId, ok, amountCents?, replayed?, code?}]}`; rows with exceptions are skipped (`note_required`) | teaching.approve |
| POST | /v1/approvals/teaching/:id/approve | Now also returns `payMonth`. If the class month is locked: 409 `period_locked` without a note; with a note the amount goes to the next open month | teaching.approve |
| GET | /v1/pay-periods/:month | Lock status, unreviewed records, open corrections, per-teacher totals | compensation.read_all |
| POST | /v1/pay-periods/:month/lock | `{acknowledgeUnreviewed?, note?}`; only after the month ends (409 `month_not_over`); 409 `unreviewed_records` unless acknowledged with a note; repeat → `replayed` | payroll.manage |
| GET | /v1/pay-periods/:month/export.xlsx | Excel: summary, approved classes, adjustments, payments | payroll.manage |
| POST | /v1/pay-adjustments | `{teacherId, payMonth, relatesToMonth?, teachingSessionId?, amountCents (±), minutes, reason}`; payMonth must be open | payroll.manage |
| POST | /v1/pay-disbursements | `{teacherId, month, grossCents, withheldCents, paidOn, method, reference?, idempotencyKey}`; month must be locked; cannot exceed outstanding | payroll.manage |
| POST | /v1/pay-disbursements/:id/reverse | `{reason}`; adds a negative row; repeat → `replayed` | payroll.manage |
| GET | /v1/teachers/:id/pay-dashboard?year= | Monthly planned/delivered/approved/pending/disputed/overtime minutes and money figures, with year totals | own (compensation.read_own) or compensation.read_all |
| GET | /v1/teachers/:id/statements/:month | Statement (snapshot when locked, live draft otherwise) with lines, adjustments, payments, balance | same |
| GET | /v1/teachers/:id/statements/:month/pdf | PDF statement (Albanian or English by the reader's language) | same |
| GET/POST | /v1/pay-corrections | List (own, or all with read_all; `?status&month&teacherId`) / create `{month, teachingSessionId?, message}` | compensation.read_own to create |
| POST | /v1/pay-corrections/:id/answer | `{status: resolved/declined, resolution}`; the teacher gets an in-app notice | payroll.manage |

## HR, leave and substitution (requirements 25 to 28)

| Method | Path | Purpose | Access |
|---|---|---|---|
| GET | /v1/staff | Staff list with profiles | hr.read |
| GET | /v1/staff/:id | Profile, records (disciplinary only with hr.restricted), qualifications | hr.read |
| POST | /v1/staff/:id/profile | Job, contract, work schedule, daily minutes, manager | hr.manage |
| POST | /v1/staff/:id/records | Add a record (contract, certificate, training, evaluation, disciplinary) | hr.manage (+ hr.restricted for disciplinary) |
| POST | /v1/staff-records/:id/files | Attach a PDF/JPEG/PNG (≤5 MB, content-checked) to a record | hr.manage (+ hr.restricted for restricted kinds) |
| GET | /v1/staff-record-files/:id | Download (audited); 404 for restricted kinds without hr.restricted | the person or hr.read |
| POST | /v1/teachers/:id/qualifications | Subjects a teacher may cover | hr.manage |
| GET/POST | /v1/leave-types | Leave types (defaults created on first use) | leave.request / hr.manage |
| GET/POST | /v1/leave-requests?scope=mine\|to_decide\|all | List or create a request (optional document) | leave.request |
| GET | /v1/leave-requests/:id, /:id/impact | Detail with events; classes and groups affected | requester, approver, hr.read |
| POST | /v1/leave-requests/:id/decision | approve, decline, request_info, suggest_dates, escalate | approver at the current level or delegate |
| POST | /v1/leave-requests/:id/respond, /withdraw, /cancel | Requester answers, withdraws; HR cancels approved leave (ledger reversal) | requester / hr.manage |
| GET | /v1/leave-documents/:id | Supporting document (medical only with hr.medical) | requester, hr.medical |
| POST | /v1/leave-delegations | Delegate approvals for a period | leave approver |
| GET | /v1/staff/:id/leave-balances?year, /leave-ledger | Balances and ledger rows | own, hr.read |
| POST | /v1/leave-ledger | Entitlement, carryover or documented adjustment | hr.manage |
| GET | /v1/substitutions?status | Open, offered, covered, uncovered | substitution.manage |
| GET | /v1/substitutions/:id/candidates | Ranked candidates with reasons | substitution.manage |
| POST | /v1/substitutions/:id/propose, /uncovered | Offer to a teacher; mark for manual decision | substitution.manage |
| POST | /v1/substitutions/:id/respond | Offered teacher accepts or declines | offered teacher |
| GET | /v1/me/substitution-offers | My open offers | any teacher |

## Staff attendance, HR dashboard and automation (requirements 29 to 31)

| Method | Path | Purpose | Access |
|---|---|---|---|
| GET | /v1/me/shift | Today's shift, figures and allowed actions | any staff member |
| POST | /v1/me/shift-events | check_in, break_start, break_end, exit_personal, exit_errand, return, check_out (server time, idempotency key) | own, shift tracking enabled |
| GET | /v1/staff-attendance/day?date | Board of tracked staff for one date | hr.read or manager (own team) |
| GET | /v1/staff/:id/attendance?from&to | Daily rows and totals (max 62 days) | own, hr.read, manager |
| POST | /v1/staff/:id/shift-settings | Track shifts, planned times per weekday, lateness grace | hr.manage |
| POST | /v1/staff/:id/shift-events | Manual entry with note (not for oneself) | hr.manage or manager |
| POST | /v1/shift-events/:id/void | Void an entry with note | hr.manage or manager |
| GET | /v1/overtime/pending?from&to | Closed days with overtime and no decision | hr.manage or manager |
| POST | /v1/overtime/decisions | Approve or decline (reason required) one day | hr.manage or manager, not self |
| GET | /v1/hr/dashboard?date | Exclusive headcount, overlapping indicators, leave by type | hr.read |
| GET | /v1/hr/reminders?status | Reminders (finance sees the monthly summary only) | hr.read, payroll.manage |
| POST | /v1/hr/reminders/:id/done | Mark handled | hr.manage (payroll.manage for summaries) |
| GET | /v1/hr/monthly-summary/:month(/export.xlsx) | Staff hours, leave, approved teaching for finance | payroll.manage, hr.read |

## Employee self-service (requirement 32)

| Method | Path | Purpose | Access |
|---|---|---|---|
| POST | /v1/hr-cases | Create a request (type, subject, details, colleague/date, amount, attachment) | leave.request |
| GET | /v1/hr-cases?scope=mine\|assigned\|all&status | Lists | per case access |
| GET | /v1/hr-cases/:id | Detail with history (internal notes only for owner/HR) | requester, owner, HR, manager (non-sensitive), colleague (swap summary) |
| POST | /v1/hr-cases/:id/comments | Comment or internal note, optional attachment | requester, owner, HR |
| POST | /v1/hr-cases/:id/status | in_progress, waiting_requester, resolved, rejected (note required except in_progress) | owner or HR, not the requester |
| POST | /v1/hr-cases/:id/assign | Change owner (sensitive cases only to hr.restricted holders) | hr.manage |
| POST | /v1/hr-cases/:id/withdraw | Withdraw | requester |
| POST | /v1/hr-cases/:id/counterpart | Colleague accepts or declines a shift swap | named colleague |
| GET | /v1/hr-case-attachments/:id | Attachment download (audited) | as the case |
| GET | /v1/hr-cases/:id/letter.pdf | Employment confirmation after resolution | requester, owner, HR |
| GET | /v1/colleagues | Staff names for a swap | leave.request |

HR assistant questions (requirement 33) use the existing `POST /v1/assistant/questions`; new read-only tools:
`leave_balances`, `upcoming_absences`, `expiring_contracts`, `staff_overtime`, `teaching_costs`, `coverage`, `leave_impact`.

## Session verification (requirement 19)

`POST /v1/occurrences/:id/session-actions` accepts an optional `verification: { roomCode?, location?: { lat, lng, accuracy? } }`.
When the school's mode is not `off` and the action is checked, the event gets `verification: { verified, results[] }`.
In `require` mode a failed check returns `409 verification_failed` (details: `results`) unless `manualExceptionReason` is given.

| Method | Path | Purpose | Access |
|---|---|---|---|
| GET | /v1/me/verification-policy | Mode, methods and checked actions (no codes or coordinates) | sessions.operate_own |
| GET | /v1/verification/settings | Policy, campus points/networks, room codes | schedule.write |
| PUT | /v1/verification/settings | `{ mode, methods, checkAt }` | schedule.write |
| PUT | /v1/campuses/:id/verification | `{ latitude, longitude, radiusM, networks }` | schedule.write |
| POST | /v1/rooms/:id/qr-code | Issue a new room code (old stickers stop working) | schedule.write |

## Exceptions (requirement 23)

| Method | Path | Purpose | Access |
|---|---|---|---|
| GET | /v1/exceptions/settings | Thresholds in minutes | schedule.write |
| PUT | /v1/exceptions/settings | `{ startWindowBeforeMin, lateStartThresholdMin, missedStartAfterMin, earlyFinishThresholdMin, overtimeThresholdMin, forgottenStopAfterMin }` | schedule.write |
| GET | /v1/exceptions?from&to&open=1&teacherId | Classes with exceptions and never-started classes, with explanations and review | teaching.approve (all) or sessions.operate_own (own) |
| POST | /v1/occurrences/:id/explanations | `{ body }`, append-only | assigned teacher |
| POST | /v1/occurrences/:id/missed-review | `{ outcome: not_taught/excused/makeup_planned/taught_unrecorded, note }`, once | teaching.approve, not own class |

Notification event `teaching_reminder` (staff, in-app) reaches the teacher once per class and kind.

## Course profitability (requirement 24)

| Method | Path | Purpose | Access |
|---|---|---|---|
| GET | /v1/profitability?from=YYYY-MM&to=YYYY-MM | Groups, branches, totals; `basis: "accrual"`; margins in basis points (null = undefined) | finance.read + compensation.read_all |
| GET | /v1/profitability/costs?from&to | Cost entries in the period and room hourly costs | finance.read + compensation.read_all |
| POST | /v1/groups/:id/costs | `{ kind: material/other, amountCents (signed), incurredOn, note }` | finance.write |
| POST | /v1/overhead-costs | `{ month, campusId (null = school), amountCents (signed), note }` | finance.write |
| PUT | /v1/rooms/:id/cost | `{ hourlyCostCents }` | finance.write |

## Admissions CRM (requirement 34)

| Method | Path | Purpose | Access |
|---|---|---|---|
| POST | /v1/public/leads | `{ formKey, firstName, lastName?, email?, phone?, programId?, campusId?, campaign?, message?, consentContact: true, website (honeypot) }` -> 202 | public, 20/min |
| POST | /v1/webhooks/sandbox-leads/:provider | facebook/instagram/whatsapp `{ eventId, externalId, fullName, email?, phone?, campaign?, message? }`, `x-sandbox-signature` | signed |
| GET | /v1/leads?stage&source&q&mine=1 | Pipeline rows with next follow-up | admissions.manage |
| POST | /v1/leads | Manual lead; `409 possible_duplicate` unless `confirmDuplicate` | admissions.manage |
| GET / PATCH | /v1/leads/:id | Detail with history, tasks, matching students / `{ stage, lostReason, assignedUserId, programId, campusId }` | admissions.manage |
| POST | /v1/leads/:id/activities | `{ kind: note/call/email/whatsapp/sms/meeting, body, outbound }` (outbound simulated) | admissions.manage |
| POST | /v1/leads/:id/tasks, /v1/lead-tasks/:id/done | `{ kind: reminder/appointment, title, dueAt, assignedUserId?, campusId? }` | admissions.manage |
| POST | /v1/leads/:id/convert | `{ firstName?, lastName?, dateOfBirth, campusId, groupId?, startDate?, installments, confirmDuplicate? }` | + students.write (+ enrollments.write) |
| GET | /v1/leads/my-tasks, /v1/leads/staff | Own open follow-ups; assignable people | admissions.manage |
| GET | /v1/admissions/report?from&to | Pipeline, rows by source/campaign, cost per lead/enrollment | admissions.manage |
| GET / POST | /v1/admissions/costs | Marketing spend `{ source, campaign?, month, amountCents (signed), note }` | admissions.manage |
| GET | /v1/admissions/intake, POST .../rotate-key | Form key and registered pages/numbers | admissions.manage |
| POST / DELETE | /v1/admissions/sources(/:id) | `{ provider, externalId, label }` | admissions.manage |

Notification events `lead_assigned` and `lead_task_due` (staff, in-app).

## Online enrollment (requirement 35)

Applicant calls send `x-application-token` (from start or resume). All `/v1/public/enrollment/...`.

| Method | Path | Purpose |
|---|---|---|
| GET | /options?k=formKey | School, programs, campuses, open groups (slots, seats, fee), contract version, max installments |
| POST | /applications | `{ formKey, email, phone?, consentContact: true }` -> `{ token, code, application }`; `409 draft_exists` |
| POST | /resume | `{ formKey, email, code }` -> new `{ token, application }` |
| GET / PATCH | /applications/:id | View / autosave `{ step, student, guardian, preferences { programId, campusId, groupId, availability[], notes }, installments }` |
| POST / DELETE | /applications/:id/documents(/:docId) | `{ kind: id_document/photo/other, filename, contentType, dataBase64 }` |
| GET | /applications/:id/contract | `{ version, title, text, sha256, minor }` |
| POST | /applications/:id/sign | `{ signerName, relationship, agree: true, contractSha256 }` |
| POST | /applications/:id/submit | `{ paymentChoice: card_sandbox/at_school }` -> completed or review; `409 duplicate_application/already_enrolled/contract_changed` |
| POST | /applications/:id/pay-sandbox | Sandbox payment of the next installment |

Staff (admissions.manage): `GET /v1/applications?status`, `GET /v1/applications/:id` (events, candidates, contract),
`POST /v1/applications/:id/complete { groupId?, existingStudentId?, confirmDuplicate? }` (+ students.write, enrollments.write),
`POST /v1/applications/:id/reject { reason }`, `GET/POST /v1/contract-templates { title, body }` (publish needs students.write).
Notification events `enrollment_confirmed` (account holder, in-app + email) and `application_review` (managers).

## Schedule generator (requirement 36)

All need `schedule.write`.

| Method | Path | Purpose |
|---|---|---|
| GET | /v1/schedule/generator/resources | Settings, rooms (equipment), teachers (programs, availability, max minutes, avoided days), groups (sessions per week, minutes, equipment, preferred window, fixed teacher, has upcoming classes) |
| PUT | /v1/schedule/generator/settings | `{ days[1-7], dayStart, dayEnd, travelMinutes }` |
| PUT | /v1/rooms/:id/scheduling | `{ equipment[] }` |
| PUT | /v1/teachers/:id/scheduling | `{ programIds[], availability { weekday: [{from,to}] }, maxWeeklyMinutes?, avoidWeekdays[] }` |
| PUT | /v1/groups/:id/scheduling | `{ sessionsPerWeek, sessionMinutes, requiredEquipment[], preferredWindows[], teacherId? }` |
| GET / POST | /v1/schedule/drafts | List / generate `{ name, effectiveFrom, effectiveTo, groupIds[], timeBudgetMs? }` |
| GET | /v1/schedule/drafts/:id | Draft with placements, unscheduled (reasons), skipped groups, violations, score, names |
| PUT | /v1/schedule/drafts/:id/placements/:index | `{ weekday, start, teacherId, roomId }` (re-validated) |
| POST | /v1/schedule/drafts/:id/publish | Creates class series; `409 draft_has_violations` |
| POST | /v1/schedule/drafts/:id/discard | Discards the draft |

## Group formation (requirement 37)

All need `admissions.manage`; approve also needs `groups.write` (and `enrollments.write` when the cohort holds existing students).

| Method | Path | Purpose |
|---|---|---|
| GET | /v1/group-formation/options | Programs; campuses with room count and smallest room |
| GET / POST | /v1/waitlist | List `?programId&status` (with age) / add `{ programId, campusId?, level?, firstName, lastName, dateOfBirth?, email?, phone?, availability[], togetherWithId?, notes?, studentId?, leadId? }`; `409 already_waiting` |
| PATCH | /v1/waitlist/:id | Change fields or `status: withdrawn/waiting`; `409 already_placed` |
| GET / POST | /v1/cohort-proposals | List / propose `{ programId, campusIds[], capacity, maxCohorts, minSize, ageBands, slots[{weekday,start,end}], startDate, namePrefix, feeCents }`; `409 no_applicants` |
| GET | /v1/cohort-proposals/:id | Cohorts (name, campus, slot, members), waitlisted with reasons, unmet preferences, applicants |
| POST | /v1/cohort-proposals/:id/move | `{ applicantId, cohort: index or null (waitlist) }`; `409 cohort_full` |
| POST | /v1/cohort-proposals/:id/approve | `{ names? }` -> `{ groupIds, enrolled }`; `409 stale_proposal/not_draft` |
| POST | /v1/cohort-proposals/:id/discard | Applicants return to waiting |

## Student support (requirement 38)

All need `support.manage`.

| Method | Path | Purpose |
|---|---|---|
| GET | /v1/support/flags | `?status=active` (default) or `closed`, `?studentId` |
| GET / PATCH | /v1/support/flags/:id | Detail (evidence, corrections, notes) / `{ status?: in_follow_up/resolved/dismissed, reason?, assignedUserId? }`; closing needs `reason` |
| POST | /v1/support/flags/:id/notes | `{ kind: meeting/note/follow_up, at, participants, summary, nextStep, followUpOn?, outcome? }` |
| POST | /v1/support/flags/:id/corrections | `{ type, recordId, reason }` (record must be in the evidence; rescans the student) |
| POST | /v1/support/scan | Scan the school now -> `{ students, flagged, archived }` |
| GET / PUT | /v1/support/settings | Thresholds `{ windowDays, minAbsences, resultDropPoints, minMissing, minLate }` (+ staff list on GET) |

## Certificates (requirement 39)

Staff need `certificates.manage`.

| Method | Path | Purpose |
|---|---|---|
| GET / POST | /v1/certificate-templates | List / create `{ name, kind: certificate/diploma, title, body ({{student}} {{program}} {{group}} {{issued}} {{expires}} {{school}} {{hours}}), signatories[1-3], validityMonths?, programId?, active }` |
| PUT | /v1/certificate-templates/:id | Update (issued certificates keep their snapshot) |
| POST | /v1/certificates/issue | `{ templateId, groupId? or studentIds[], issuedOn, hours? }` -> `{ issued[{id, serial}], skipped[] }` |
| GET | /v1/certificates | `?q` (name or serial), `?studentId`; rows include `verifyUrl` |
| POST | /v1/certificates/:id/revoke | `{ reason }`; `409 not_valid` |
| POST | /v1/certificates/:id/renew | `{ issuedOn }` -> new certificate; the old one is superseded |
| GET | /v1/certificates/:id/pdf | Staff, the holder, or a verified guardian |
| GET | /v1/students/:id/certificates | Holder, verified guardian, or staff |
| GET / PUT | /v1/certificates/settings | `{ prefix, brandColor, publicName: masked/full }` |
| GET | /v1/public/certificates/:token | No session; `{ valid, status, serial, kind, title, holder, school, issuedOn, expiresOn }` or 404 |

Notification event `certificate_expiring` (managers, in-app) 30 days before expiry.

## Assets and inventory (requirement 42)

All need `assets.manage`.

| Method | Path | Purpose |
|---|---|---|
| GET / POST | /v1/assets | List `?q&campusId&status&category&tag` / create `{ name, category, serialNumber?, campusId, roomId?, location?, custodianUserId?, purchaseDate?, purchasePriceCents?, warrantyUntil?, maintenanceEveryMonths?, notes? }` -> `{ id, tag }` |
| GET / PUT | /v1/assets/:id | Detail with history, loans and QR URL / update (moves and custodian changes are logged) |
| POST | /v1/assets/:id/status | `{ status: in_service/in_repair/retired/lost, note }`; `409 on_loan` |
| POST | /v1/assets/:id/events | `{ kind: maintenance/repair/inspection/note, on, note, costCents?, vendor? }` |
| POST | /v1/assets/:id/loan | `{ borrowerUserId? / borrowerStudentId? / borrowerName?, dueOn, conditionOut }`; `409 not_available` |
| POST | /v1/assets/:id/return | `{ conditionIn, damaged }` (damaged -> in_repair) |
| GET | /v1/assets/alerts | Overdue loans, warranties ending in 30 days, service due in 7 days, low stock |
| GET | /v1/assets/labels.pdf?ids=a,b | QR label sheet |
| GET / POST | /v1/stock-items | List with quantity / create `{ name, sku?, unit, campusId, reorderLevel }` |
| GET / POST | /v1/stock-items/:id/movements | History with running balance / `{ kind: in/out/adjust, quantity, reason, unitCostCents? }`; `409 insufficient_stock` |

Notification event `inventory_alerts` (managers, in-app), at most once a day.

## Staff tasks (requirement 43)

`tasks.use` for own tasks (assigned to or created by the caller); `tasks.manage` for everyone's, objectives and reports.

| Method | Path | Purpose |
|---|---|---|
| GET / POST | /v1/tasks | List `?scope=mine/all&status&assigneeUserId&objectiveId&q` (done tasks for 60 days) / create `{ title, description?, assigneeUserId?, priority, dueOn?, objectiveId?, recurrence?: { freq: daily/weekly/monthly, interval }, checklist?: [{ text, done }] }` -> `{ id, number }`; without tasks.manage the task is assigned to the caller |
| GET | /v1/tasks/options | Staff list and objectives for forms |
| GET / PATCH | /v1/tasks/:id | Detail with comments/activity and files / partial update incl. `status`, `progress`, `position`; completing a recurring task returns `next: { id, number }`; `403` on reassignment without tasks.manage; `409 series_open` when reopening a completed occurrence whose next one is open |
| POST | /v1/tasks/:id/comments | `{ body }`; notifies the assignee or creator |
| POST | /v1/tasks/:id/files | `{ filename, contentType, dataBase64 }` (PDF, JPEG, PNG, 5 MB) |
| GET | /v1/task-files/:id | Download (same visibility as the task) |
| GET / POST / PUT | /v1/objectives, /v1/objectives/:id | List with task counts / create, update `{ title, description, ownerUserId?, dueOn?, status: active/achieved/dropped }` (tasks.manage) |
| GET | /v1/task-reports | Stored weekly reports (last 26 weeks) |
| GET | /v1/task-reports/current | This week so far, computed live |

Notification events: `task_assigned`, `task_comment`, `task_overdue` (one person, in-app), `tasks_weekly_report` (managers, in-app).

## Quality assurance (requirement 44)

Participants need `quality.participate` (every role); the rest needs `quality.manage`.

| Method | Path | Purpose |
|---|---|---|
| GET | /v1/my/surveys | Open surveys waiting for the caller, with questions |
| POST | /v1/my/surveys/:id/response | `{ answers: { [questionId]: number or string } }`; `409 already_responded`, `409 survey_closed`, `400 invalid_answers` |
| POST | /v1/feedback | `{ kind: complaint/suggestion/compliment, category, campusId?, groupId?, subject, body, anonymous }` -> `{ id, number }` (20 per hour) |
| GET | /v1/my/feedback, /v1/my/feedback/options, /v1/my/instructor-feedback | Own named submissions with replies; campuses and groups to choose; a teacher's instructor results above the threshold |
| GET / POST | /v1/surveys | List with invited/responses / create `{ title, kind, audience: learners/guardians/staff, campusId?, groupId?, opensOn, closesOn, minResponses (>= 3), repeatEveryMonths?, questions[] }` -> `{ id, invited }` |
| GET | /v1/surveys/:id/results | Aggregates (null below threshold), per campus, actions |
| POST | /v1/surveys/:id/close | `{ status: closed/cancelled }` |
| POST | /v1/surveys/:id/actions, /v1/feedback/:id/actions | `{ title, description?, assigneeUserId, dueOn }` -> staff task with `source` |
| GET / PATCH | /v1/feedback, /v1/feedback/:id | Triage list `?status&kind&campusId` / detail; `{ status?, ownerUserId?, severity?, note?, reply? }` (closing needs a note or reply; no reply to anonymous) |
| GET | /v1/quality/actions, /v1/quality/trends?months=6, /v1/quality/options | Action tracker, branch trends, form options |

Notification events: `survey_open`, `feedback_update` (one person), `feedback_received` (managers; number only).

## Morning report (requirement 46)

| Method | Path | Purpose |
|---|---|---|
| GET | /v1/morning-report?date= | `{ stored, report }`: the copy sent that morning for the caller, or a live one (dashboard.read or finance.read) |
| GET | /v1/morning-report/history | Days with a stored copy |
| GET / PUT | /v1/morning-report/settings | `{ enabled, time: "HH:MM", roles: [org_admin, manager, finance] }`; PUT needs notifications.manage |

Notification event `morning_report` (one reader, in-app and email, counts only).

### Branch analytics (48)

| Method | Path | Notes |
|---|---|---|
| GET | /v1/analytics/branches?fromMonth=YYYY-MM&toMonth=YYYY-MM&campusId=&programId= | `{ period, financeVisible, branches[], total, trends[] }`; dashboard.read, money fields null without finance.read; `period` / `period_too_long` (over 24 months) errors |
| GET | /v1/analytics/branches.csv, /v1/analytics/branches.xlsx | Same filters, file download |

## Pay bases (requirement 20)

`POST /v1/compensation/rates` takes `{ teacherId, groupId?, basis, rateCents, effectiveFrom, breakPaid, rounding,
includedMinutes?, overtimeRateCents?, shareBasisPoints?, revenueBasis, lateCancelPaid, lateCancelHours }`.
Bases: `per_60_min`, `per_45_min`, `per_session`, `per_eligible_student` (valued at approval) and `per_day`,
`per_month`, `base_plus_overtime`, `revenue_share`, `per_completed_course` (valued per month; start on the 1st,
else `400 period_basis_month_start`). Statements gain `periodLines[]` (`kind: period | late_cancellation`).


### Subscriptions (49)

| Method | Path | Notes |
|---|---|---|
| GET | /v1/subscription | School view: subscription, plan, usage, invoices, requests, catalog (subscription.manage) |
| POST | /v1/subscription/requests | `{ planCode, interval, addons[], note? }`; one open request at a time |
| POST | /v1/subscription/requests/:id/withdraw | |
| GET | /v1/platform/billing/catalog | Plans and add-ons with pricing status (platform owner) |
| POST / PATCH | /v1/platform/billing/plans, /plans/:code | Price edits reset approval |
| PATCH | /v1/platform/billing/addons/:code | |
| POST | /v1/platform/billing/plans/:code/approve-pricing, /addons/:code/approve-pricing | `{ confirm: "APPROVE PRICING", note? }` |
| GET | /v1/platform/billing/subscriptions | One row per school |
| GET | /v1/platform/organizations/:id/subscription | Detail with events |
| POST | /v1/platform/organizations/:id/subscription/change | `{ planCode, interval, addons, when: now|period_end, graceDays?, requestId? }` -> `{ scheduled }` |
| POST | .../subscription/extend-trial, .../subscription/cancel, .../subscription/process | |
| POST | /v1/platform/organizations/:id/invoices/:invoiceId/payment, .../void | Sandbox payment `{ reference }`; illustrative invoices refuse payment |
| POST | /v1/platform/organizations/:id/subscription-requests/:requestId/decline | `{ reason }` |

Gated paths return 403 `module_not_enabled` (`/v1/assistant`, `/v1/pay-periods|pay-adjustments|pay-disbursements`, `/v1/analytics`, and future `/v1/transport`, `/v1/careers`, `/v1/site`). Limits return 409 `plan_limit`. `/v1/me` memberships carry `modules` and `subscriptionStatus`. Events `subscription_invoice`, `subscription_status` (school administrators).


### Institution templates (50)

| Method | Path | Notes |
|---|---|---|
| GET | /v1/templates | All templates (any signed-in member) |
| GET | /v1/organization/template | Effective template and overrides (organization.configure) |
| PUT | /v1/organization/template | `{ template, settings: { terms?: { sq?, en? }, period?, billing?, guardianship? }, applyGrading }` -> `{ template, gradingScale }` |

`/v1/me` memberships carry `template` and `labels.{sq,en}`; `/v1/students` rows carry `guardianMissing`. Platform onboarding accepts `template`.


### School transport (40)

| Method | Path | Notes |
|---|---|---|
| GET | /v1/transport/setup | Vehicles, drivers, routes with stops, assignments (transport.manage) |
| POST | /v1/transport/vehicles, /drivers, /routes, /assignments | Route body includes `stops[{ name, offsetMinutes, lat?, lng? }]` |
| POST | /v1/transport/assignments/:id/end | `{ validTo }` |
| POST | /v1/transport/fares | `{ month, dueDate }` -> `{ created }` (transport.manage + finance.write) |
| GET | /v1/transport/trips?date= | Manager: all; driver: own routes (others 403) |
| GET | /v1/transport/trips/:id | Stops with planned/estimated/arrived, roster with scans, last position |
| POST | /v1/transport/trips/:id/actions | `{ action: start|arrive_stop|end|cancel, stopId?, reason?, idempotencyKey }`; end returns `{ notAlighted }` |
| POST | /v1/transport/trips/:id/location | `{ lat, lng, at? }` while in progress |
| POST | /v1/transport/trips/:id/scans | `{ credential?|studentId?, kind: board|alight, source: qr|rfid|manual, stopId?, idempotencyKey }` -> `{ duplicate, studentId }` |
| GET | /v1/transport/my-children?date= | Guardian view; `location` null outside the window |

Events `transport_boarded`, `transport_dropped`, `transport_approaching`, `transport_cancelled` (guardians), `transport_not_alighted` (managers).

### Student wallet (41), sandbox only

| Method | Path | Notes |
|---|---|---|
| PUT | /v1/wallet/mode | `{ mode: off|sandbox }` (wallet.manage) -> `{ mode, realMoneyEnabled: false }` |
| GET | /v1/wallet/overview | Balances per active student (wallet.manage) |
| GET | /v1/wallet/reconciliation?date= | Partner top-ups vs ledger, totals by kind, unmatched, negative balances |
| POST | /v1/wallet/charges | `{ studentId?|credential?, source: manual|rfid|qr, amountCents, category, merchant, idempotencyKey }`; 409 `insufficient_balance|daily_limit|category_limit|category_blocked|wallet_off`, 404 `unknown_credential` |
| POST | /v1/wallet/entries/:id/refund | `{ amountCents, reason, idempotencyKey }`; 409 `refund_exceeds_purchase|not_a_purchase` |
| GET | /v1/wallets/mine | Guardian: one wallet view per verified child |
| GET | /v1/wallets/:studentId | Balance, limits, last 100 entries (guardian of the child or wallet.manage) |
| PUT | /v1/wallets/:studentId/limits | `{ dailyLimitCents|null, categoryLimits, blockedCategories, lowBalanceCents }` |
| POST | /v1/wallets/:studentId/topups | Guardian only: `{ amountCents, idempotencyKey }` -> `{ simulated: true, balanceCents }` |

Events `wallet_activity`, `wallet_low_balance` (guardians).

### Career center (45)

| Method | Path | Notes |
|---|---|---|
| GET, POST | /v1/careers/employers | careers.manage. POST `{ name, registrationNo, sector, website?, description, contactName, contactEmail }` (pending); 409 `employer_exists|contact_is_member|contact_in_use` |
| POST | /v1/careers/employers/:id/verify | `{ note }`: activates and invites the contact |
| POST | /v1/careers/employers/:id/suspend | `{ reason }`: closes vacancies, revokes employer memberships |
| GET | /v1/careers/admin/vacancies, /admin/applications | Oversight |
| GET | /v1/careers/admin/vacancies/:id/matches | Staff-only skills suggestions |
| POST | /v1/careers/admin/vacancies/:id/close | `{ reason }` |
| GET | /v1/careers/admin/placements?from=&to= | Totals and per-program placement report |
| GET | /v1/careers/employer | Employer: own profile and vacancies (the only area an employer account can reach) |
| POST | /v1/careers/employer/vacancies | `{ kind, title, description, location, skills[], minAge, closesOn, paid, hoursPerWeek? }`; 409 `employer_not_verified` |
| POST | /v1/careers/employer/vacancies/:id/close | |
| GET | /v1/careers/employer/vacancies/:id/applications | Snapshots only |
| POST | /v1/careers/employer/applications/:id/status | `{ status: reviewing|interview|offered|hired|rejected, note?, startDate? }`; 409 `invalid_transition` |
| GET, PUT | /v1/careers/profile | Student CV |
| GET | /v1/careers/vacancies | Student: open vacancies with `match`, `eligible`, `needsGuardian`, `myStatus` |
| GET | /v1/careers/credentials | Student's valid certificates with verification links |
| POST | /v1/careers/vacancies/:id/apply | `{ coverNote, credentialIds[] }` -> `{ status: submitted|awaiting_guardian }`; 409 `below_min_age|already_applied` |
| GET | /v1/careers/applications | Student's applications |
| POST | /v1/careers/applications/:id/withdraw | |
| GET | /v1/careers/consents | Guardian: pending consents for own children |
| POST | /v1/careers/consents/:id | `{ decision: approve|decline, note? }` |

Employer-only accounts get 403 `employer_scope` on every other path. Events `career_consent_needed` (guardians), `career_application` (employer contacts), `career_status` (the student).

### Website builder and white label (47)

| Method | Path | Notes |
|---|---|---|
| GET | /v1/site | Editor state: draft (a starter site the first time), published version, domains, assets, teachers, history (site.manage) |
| PUT | /v1/site/draft | Whole `SiteDoc`; 409 `unknown_asset|unknown_teacher` |
| GET | /v1/site/preview/:page | Draft rendered like the public page (`preview: true`, future news included) |
| POST | /v1/site/publish, /v1/site/unpublish | Publish returns `{ version }` |
| POST | /v1/site/assets | `{ mime: image/png|jpeg|webp, dataBase64, alt }`; 413 `asset_too_large`, 415 `not_an_image` |
| GET | /v1/site/assets/:id | Staff preview of any own image |
| POST | /v1/site/domains | `{ domain }` -> `{ txtHost, txtValue }`; 409 `domain_taken` |
| POST | /v1/site/domains/:id/verify | `{ verified, error }` (`token_not_found`, `dns_*`) |
| DELETE | /v1/site/domains/:id | |
| GET | /v1/public/sites/:ref/pages/:page | `ref` = slug or `~domain`; published content plus live courses/staff/news/gallery |
| GET | /v1/public/sites/:ref/assets/:id | Published, referenced images only |
| GET | /v1/public/sites/:ref/sitemap | Pages, last modified, indexing flag |
| GET | /v1/public/plans | Plans; `monthlyCents` null and `priceStatus: on_request` until pricing is approved |
| POST | /v1/public/demo-requests | `DemoRequestInput` (consent required, honeypot) -> 202 |
| GET | /v1/platform/demo-requests; POST /:id/status | Platform owner only |

Profitability export (24): `GET /v1/profitability.csv?from=&to=` and `GET /v1/profitability.xlsx?from=&to=` (finance.read + compensation.read_all), same figures as `/v1/profitability`.
