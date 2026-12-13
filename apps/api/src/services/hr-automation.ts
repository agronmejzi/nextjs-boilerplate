/**
 * HR automation (requirement 31): reminders for contracts, credentials, probation reviews, missing
 * documentation, leave conflicts and recurring lateness, and a monthly summary for finance.
 *
 * Every reminder is stored once (dedupe key) and sent in-app to HR and, where it concerns one person,
 * to that person's manager. Messages carry names and dates only: never a leave type, a reason or a
 * medical detail (the dashboards stay the place for details, behind permissions).
 */
import { ROLE_PERMISSIONS, leaveMinutes, type Role } from '@edu/shared';
import { many, maybeOne, one, type Database, type Db } from '../db';
import { forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { enqueue } from './audit';
import { renderXlsx } from '../docs/xlsx';
import { localDateIn, reportFor, staffDay } from './staff-attendance';

const TZ = 'Europe/Belgrade';
const rolesWith = (perm: string) => (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((r) => (ROLE_PERMISSIONS[r] as readonly string[]).includes(perm));
const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};
const dmy = (d: string) => `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}`;

export type ReminderKind = 'contract_expiring' | 'probation_review' | 'credential_expiring' | 'missing_documents' | 'leave_conflict' | 'recurring_lateness' | 'monthly_summary';

/** Plain-language text per locale. Only names, dates and counts. */
function describe(kind: ReminderKind, d: Record<string, any>, locale: 'sq' | 'en'): { title: string; reason: string } {
  const sq = locale === 'sq';
  switch (kind) {
    case 'contract_expiring':
      return { title: d.name, reason: sq ? `Kontrata e ${d.name} mbaron më ${dmy(d.date)}.` : `${d.name}'s contract ends on ${dmy(d.date)}.` };
    case 'probation_review':
      return { title: d.name, reason: sq ? `Periudha provuese e ${d.name} mbaron më ${dmy(d.date)}: planifikoni vlerësimin.` : `${d.name}'s probation ends on ${dmy(d.date)}: plan the review.` };
    case 'credential_expiring':
      return { title: d.name, reason: sq ? `Certifikata "${d.record}" e ${d.name} skadon më ${dmy(d.date)}.` : `${d.name}'s certificate "${d.record}" expires on ${dmy(d.date)}.` };
    case 'missing_documents':
      return { title: d.name, reason: sq ? `Dosjes së ${d.name} i mungojnë: ${d.missing.map((m: string) => MISSING_SQ[m] ?? m).join(', ')}.` : `${d.name}'s file is missing: ${d.missing.join(', ')}.` };
    case 'leave_conflict':
      return { title: d.department ?? '', reason: sq ? `${d.names.join(' dhe ')} mungojnë njëkohësisht më ${dmy(d.date)}${d.department ? ` (${d.department})` : ''}.` : `${d.names.join(' and ')} are away at the same time on ${dmy(d.date)}${d.department ? ` (${d.department})` : ''}.` };
    case 'recurring_lateness':
      return { title: d.name, reason: sq ? `${d.name} ka ardhur me vonesë ${d.days} ditë në 30 ditët e fundit.` : `${d.name} was late on ${d.days} days in the last 30 days.` };
    case 'monthly_summary':
      return { title: d.month, reason: sq ? `Përmbledhja mujore e stafit për ${d.month} është gati për financat.` : `The monthly staff summary for ${d.month} is ready for finance.` };
  }
}
const MISSING_SQ: Record<string, string> = { contract_type: 'lloji i kontratës', employment_start: 'data e fillimit', contract_record: 'dokumenti i kontratës' };

async function recipientsFor(db: Db, kind: ReminderKind, subjectUserId: string | null) {
  const perm = kind === 'monthly_summary' ? 'payroll.manage' : 'hr.manage';
  const people = await many<{ id: string; locale: string }>(
    db,
    `SELECT DISTINCT u.id, u.locale FROM memberships m JOIN users u ON u.id = m.user_id WHERE m.status = 'active' AND m.role = ANY($1)`,
    [rolesWith(perm)],
  );
  if (subjectUserId && kind !== 'missing_documents') {
    const mgr = await maybeOne(db, `SELECT u.id, u.locale FROM staff_profiles sp JOIN users u ON u.id = sp.manager_user_id WHERE sp.user_id = $1`, [subjectUserId]);
    if (mgr && !people.some((x) => x.id === mgr.id)) people.push(mgr);
  }
  // The person concerned is never told about their own HR reminder by this channel.
  return people.filter((x) => x.id !== subjectUserId);
}

async function remind(db: Db, orgId: string, kind: ReminderKind, dedupeKey: string, subjectUserId: string | null, dueOn: string | null, details: Record<string, unknown>, now: Date) {
  const ins = await db.query(
    `INSERT INTO hr_reminders (org_id, kind, subject_user_id, dedupe_key, due_on, details, created_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (org_id, dedupe_key) DO NOTHING RETURNING id`,
    [orgId, kind, subjectUserId, dedupeKey, dueOn, JSON.stringify(details), now],
  );
  if (!ins.rowCount) return 0;
  const id = ins.rows[0].id as string;
  for (const r of await recipientsFor(db, kind, subjectUserId)) {
    const text = describe(kind, details, r.locale === 'en' ? 'en' : 'sq');
    await enqueue(db, orgId, 'hr_reminder', `hr_reminder:${id}:${r.id}`, { recipientUserId: r.id, title: text.title, reason: text.reason });
  }
  return 1;
}

/** Runs every rule for one school. Safe to repeat: each reminder is created once. */
export async function hrReminderScanOrg(db: Db, orgId: string, now: Date): Promise<number> {
  const today = localDateIn(now, TZ);
  let n = 0;
  const in30 = addDays(today, 30);
  const in14 = addDays(today, 14);

  for (const r of await many(db, `SELECT sp.user_id, u.full_name, to_char(sp.contract_end, 'YYYY-MM-DD') AS d FROM staff_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.contract_end BETWEEN $1 AND $2`, [today, in30])) {
    n += await remind(db, orgId, 'contract_expiring', `contract:${r.user_id}:${r.d}`, r.user_id, r.d, { name: r.full_name, date: r.d }, now);
  }
  for (const r of await many(db, `SELECT sp.user_id, u.full_name, to_char(sp.probation_end, 'YYYY-MM-DD') AS d FROM staff_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.probation_end BETWEEN $1 AND $2`, [today, in14])) {
    n += await remind(db, orgId, 'probation_review', `probation:${r.user_id}:${r.d}`, r.user_id, r.d, { name: r.full_name, date: r.d }, now);
  }
  for (const r of await many(db, `SELECT r.id, r.user_id, r.title, u.full_name, to_char(r.valid_until, 'YYYY-MM-DD') AS d FROM staff_records r JOIN users u ON u.id = r.user_id WHERE r.kind = 'credential' AND r.valid_until BETWEEN $1 AND $2`, [today, in30])) {
    n += await remind(db, orgId, 'credential_expiring', `credential:${r.id}:${r.d}`, r.user_id, r.d, { name: r.full_name, record: r.title, date: r.d }, now);
  }
  // Missing documentation: checked once a month per person.
  const month = today.slice(0, 7);
  for (const r of await many(
    db,
    `SELECT sp.user_id, u.full_name, sp.contract_type IS NULL AS no_type, sp.employment_start IS NULL AS no_start,
            NOT EXISTS (SELECT 1 FROM staff_records x WHERE x.user_id = sp.user_id AND x.kind = 'contract') AS no_contract
     FROM staff_profiles sp JOIN users u ON u.id = sp.user_id
     JOIN memberships m ON m.user_id = sp.user_id AND m.status = 'active' AND m.role IN ('teacher','manager','finance')
     GROUP BY sp.user_id, u.full_name, sp.contract_type, sp.employment_start`,
  )) {
    const missing = [r.no_type && 'contract_type', r.no_start && 'employment_start', r.no_contract && 'contract_record'].filter(Boolean);
    if (missing.length) n += await remind(db, orgId, 'missing_documents', `missing:${r.user_id}:${month}`, r.user_id, null, { name: r.full_name, missing }, now);
  }
  // Leave conflicts: two or more people of the same department away on the same day in the next 30 days.
  for (const r of await many(
    db,
    `SELECT to_char(d::date, 'YYYY-MM-DD') AS day, sp.department, array_agg(DISTINCT u.full_name ORDER BY u.full_name) AS names, array_agg(DISTINCT lr.id::text ORDER BY lr.id::text) AS ids
     FROM leave_requests lr JOIN staff_profiles sp ON sp.user_id = lr.user_id JOIN users u ON u.id = lr.user_id,
          generate_series(GREATEST(lr.start_date, $1::date), LEAST(lr.end_date, $2::date), interval '1 day') d
     WHERE lr.status IN ('approved','pending','info_requested') AND lr.end_date >= $1 AND lr.start_date <= $2 AND extract(isodow FROM d) < 6
     GROUP BY d, sp.department HAVING count(DISTINCT lr.user_id) >= 2 ORDER BY d`,
    [today, in30],
  )) {
    // One reminder per set of requests (not per day), dated at the first shared day.
    n += await remind(db, orgId, 'leave_conflict', `conflict:${r.ids.join(',')}`, null, r.day, { names: r.names, date: r.day, department: r.department }, now);
  }
  // Recurring lateness: three or more late days in the last 30 days, at most once a month per person.
  const profiles = await many(
    db,
    `SELECT sp.user_id, sp.manager_user_id, sp.tracks_shifts, sp.shift_times, sp.late_grace_minutes, sp.work_schedule, to_char(sp.shifts_from, 'YYYY-MM-DD') AS shifts_from, u.full_name, COALESCE(c.timezone, $1) AS timezone
     FROM staff_profiles sp JOIN users u ON u.id = sp.user_id LEFT JOIN campuses c ON c.id = sp.campus_id WHERE sp.tracks_shifts`,
    [TZ],
  );
  for (const prof of profiles) {
    const dates = await many(db, `SELECT DISTINCT to_char(work_date, 'YYYY-MM-DD') AS d FROM staff_shift_events WHERE user_id = $1 AND work_date BETWEEN $2 AND $3`, [prof.user_id, addDays(today, -30), today]);
    let late = 0;
    for (const { d } of dates) if ((await staffDay(db, prof, d, now)).lateMinutes > 0) late++;
    if (late >= 3) n += await remind(db, orgId, 'recurring_lateness', `late:${prof.user_id}:${month}`, prof.user_id, null, { name: prof.full_name, days: late }, now);
  }
  // Monthly finance summary for the previous month, from the 1st of the month.
  const prev = addDays(`${month}-01`, -1).slice(0, 7);
  n += await remind(db, orgId, 'monthly_summary', `summary:${prev}`, null, null, { month: prev }, now);
  return n;
}

const lastRun = new WeakMap<Database, string>();

/** Runs at most once per ten minutes per database (the rules are date-based; the worker ticks every minute). */
export async function runHrReminders(database: Database, now: Date): Promise<number> {
  const slot = `${now.toISOString().slice(0, 15)}`; // YYYY-MM-DDTHH:M (ten-minute slot)
  if (lastRun.get(database) === slot) return 0;
  lastRun.set(database, slot);
  const orgs = await database.withUser(null, (db) => many<{ id: string }>(db, `SELECT id FROM active_org_ids()`));
  let n = 0;
  for (const o of orgs) n += await database.withTenant({ orgId: o.id, userId: null }, (db) => hrReminderScanOrg(db, o.id, now));
  return n;
}

export async function listReminders(db: Db, p: Principal, status: string | undefined, locale: 'sq' | 'en') {
  if (!hasPermission(p, 'hr.read') && !hasPermission(p, 'payroll.manage')) throw forbidden('HR reminders need HR access');
  const rows = await many(
    db,
    `SELECT r.id, r.kind, r.subject_user_id AS "subjectUserId", to_char(r.due_on, 'YYYY-MM-DD') AS "dueOn", r.details, r.status, r.created_at AS "createdAt",
            u.full_name AS "closedBy", r.closed_at AS "closedAt"
     FROM hr_reminders r LEFT JOIN users u ON u.id = r.closed_by WHERE ($1::text IS NULL OR r.status = $1) ORDER BY r.status, r.due_on NULLS LAST, r.created_at DESC`,
    [status ?? null],
  );
  const finance = !hasPermission(p, 'hr.read');
  return rows
    .filter((r) => !finance || r.kind === 'monthly_summary')
    .map(({ details, ...r }) => ({ ...r, text: describe(r.kind, details, locale).reason }));
}

export async function closeReminder(db: Db, p: Principal, id: string, now: Date) {
  if (!hasPermission(p, 'hr.manage') && !hasPermission(p, 'payroll.manage')) throw forbidden();
  const r = await maybeOne(db, `SELECT id, kind FROM hr_reminders WHERE id = $1`, [id]);
  if (!r) throw notFound('Reminder');
  if (r.kind !== 'monthly_summary' && !hasPermission(p, 'hr.manage')) throw forbidden();
  await db.query(`UPDATE hr_reminders SET status = 'done', closed_by = $2, closed_at = $3 WHERE id = $1 AND status = 'open'`, [id, p.userId, now]);
  return { ok: true };
}

// ------------------------------------------------------------------ monthly summary for finance

export async function monthlySummary(db: Db, p: Principal, month: string, now: Date) {
  if (!hasPermission(p, 'payroll.manage') && !hasPermission(p, 'hr.read')) throw forbidden('The monthly summary is for finance and HR');
  const from = `${month}-01`;
  const to = addDays(addDays(from, 32).slice(0, 7) + '-01', -1);
  const staff = await many(
    db,
    `SELECT DISTINCT ON (u.id) u.id AS user_id, u.full_name, m.role, sp.department, sp.tracks_shifts, t.id AS teacher_id
     FROM memberships m JOIN users u ON u.id = m.user_id LEFT JOIN staff_profiles sp ON sp.user_id = u.id LEFT JOIN teachers t ON t.user_id = u.id
     WHERE m.status = 'active' AND m.role IN ('org_admin','manager','teacher','finance') ORDER BY u.id, m.role`,
  );
  const rows = [];
  for (const s of staff) {
    // Paid / unpaid leave minutes inside the month on the person's schedule (types are not named: medical stays private).
    const leave = { paid: 0, unpaid: 0 };
    for (const l of await many(
      db,
      `SELECT to_char(GREATEST(lr.start_date, $2::date), 'YYYY-MM-DD') AS s, to_char(LEAST(lr.end_date, $3::date), 'YYYY-MM-DD') AS e,
              to_char(lr.start_time, 'HH24:MI') AS st, to_char(lr.end_time, 'HH24:MI') AS et, lt.paid, sp.work_schedule
       FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id JOIN staff_profiles sp ON sp.user_id = lr.user_id
       WHERE lr.user_id = $1 AND lr.status = 'approved' AND lr.start_date <= $3 AND lr.end_date >= $2`,
      [s.user_id, from, to],
    )) {
      const m = leaveMinutes({ startDate: l.s, endDate: l.e, startTime: l.st, endTime: l.et }, l.work_schedule);
      if (l.paid) leave.paid += m; else leave.unpaid += m;
    }
    const teaching = s.teacher_id
      ? await one(db, `SELECT COALESCE(sum(payable_minutes), 0)::int AS minutes, COALESCE(sum(amount_cents), 0)::bigint AS cents FROM teaching_earnings WHERE teacher_id = $1 AND pay_month = $2`, [s.teacher_id, from])
      : { minutes: 0, cents: 0 };
    let shift = { contracted: 0, worked: 0, overtimeApproved: 0, late: 0, absent: 0 };
    if (s.tracks_shifts) {
      const r = await reportFor(db, p.orgId, s.user_id, from, to, now);
      shift = { contracted: r.totals.contractedMinutes, worked: r.totals.shiftMinutes, overtimeApproved: r.totals.approvedOvertimeMinutes, late: r.totals.lateDays, absent: r.totals.absentDays };
    }
    rows.push({
      userId: s.user_id, fullName: s.full_name, role: s.role, department: s.department,
      contractedMinutes: shift.contracted, shiftMinutes: shift.worked, approvedOvertimeMinutes: shift.overtimeApproved,
      lateDays: shift.late, absentDays: shift.absent,
      paidLeaveMinutes: leave.paid, unpaidLeaveMinutes: leave.unpaid,
      teachingMinutes: teaching.minutes, teachingGrossCents: Number(teaching.cents),
    });
  }
  return { month, from, to, rows: rows.sort((a, b) => a.fullName.localeCompare(b.fullName)) };
}

export async function monthlySummaryXlsx(db: Db, p: Principal, month: string, now: Date) {
  const s = await monthlySummary(db, p, month, now);
  const sq = p.locale !== 'en';
  const h = (m: number) => Math.round((m / 60) * 100) / 100;
  const head = sq
    ? ['Punonjësi', 'Roli', 'Departamenti', 'Orë sipas kontratës', 'Orë turni', 'Orë shtesë të miratuara', 'Ditë me vonesë', 'Ditë mungese', 'Leje me pagesë (orë)', 'Leje pa pagesë (orë)', 'Orë mësimi të miratuara', 'Mësimi bruto (EUR)']
    : ['Employee', 'Role', 'Department', 'Contracted hours', 'Shift hours', 'Approved overtime hours', 'Late days', 'Absent days', 'Paid leave (h)', 'Unpaid leave (h)', 'Approved teaching hours', 'Teaching gross (EUR)'];
  return renderXlsx([{
    name: sq ? `Stafi ${month}` : `Staff ${month}`,
    rows: [
      head,
      ...s.rows.map((r) => [r.fullName, r.role, r.department ?? '', h(r.contractedMinutes), h(r.shiftMinutes), h(r.approvedOvertimeMinutes), r.lateDays, r.absentDays,
        h(r.paidLeaveMinutes), h(r.unpaidLeaveMinutes), h(r.teachingMinutes), r.teachingGrossCents / 100]),
      [sq ? 'Orët e turnit nuk përfshijnë mësimin brenda turnit; mësimi paguhet veçmas.' : 'Shift hours exclude teaching inside the shift; teaching is paid separately.'],
    ],
  }]);
}
