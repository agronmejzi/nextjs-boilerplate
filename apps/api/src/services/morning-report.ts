/**
 * Director's morning report (requirement 46). At the school's configured local time (default 08:00) each reader in
 * the configured roles gets a report built with their own permissions: money only with finance.read, leave names
 * only with hr.read, admissions only with admissions.manage, and so on. A copy is stored per reader and day. The
 * notification carries counts only; amounts and names are behind the signed-in page (the secure link).
 */
import type { MorningReport, MorningReportSettingsT, Role } from '@edu/shared';
import { DEFAULT_MORNING_SETTINGS, suggestActions } from '@edu/shared';
import { campusSetting, many, maybeOne, one, type Database, type Db } from '../db';
import { campusScopeOf, hasPermission, type Principal } from '../auth';
import { enqueue } from './audit';
import { localDateIn } from './staff-attendance';

const TZ = 'Europe/Belgrade';
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const localTime = (at: Date) => new Intl.DateTimeFormat('en-GB', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(at);

type Reader = Pick<Principal, 'userId' | 'roles' | 'orgId'>;
const can = (r: Reader, perm: Parameters<typeof hasPermission>[1]) => hasPermission(r as Principal, perm);

export async function buildMorningReport(db: Db, reader: Reader, day: string, now: Date): Promise<MorningReport> {
  const y = addDays(day, -1);
  const n = (v: unknown) => Number(v ?? 0);

  let money: MorningReport['money'] = null;
  if (can(reader, 'finance.read')) {
    const currency = (await one(db, `SELECT currency FROM organizations WHERE id = $1`, [reader.orgId])).currency as string;
    const pay = await one(db,
      `SELECT COALESCE(sum(amount_cents) FILTER (WHERE kind = 'payment'), 0)::bigint AS receipts,
              COALESCE(sum(amount_cents) FILTER (WHERE kind = 'reversal'), 0)::bigint AS reversals
       FROM payments WHERE received_on = $1::date`, [y]);
    const costs = await one(db, `SELECT COALESCE(sum(amount_cents), 0)::bigint AS c FROM group_costs WHERE incurred_on = $1::date`, [y]);
    const pay2 = can(reader, 'compensation.read_all') ? await one(db,
      `SELECT COALESCE(sum(te.amount_cents), 0)::bigint AS c FROM teaching_earnings te WHERE (te.approved_at AT TIME ZONE $2)::date = $1::date`, [y, TZ]) : null;
    const od = await one(db,
      `SELECT COALESCE(sum(greatest(due.amount - COALESCE(paid.amount, 0), 0)), 0)::bigint AS overdue,
              count(*) FILTER (WHERE due.amount - COALESCE(paid.amount, 0) > 0)::int AS invoices
       FROM invoices i
       JOIN (SELECT invoice_id, sum(amount_cents) AS amount FROM invoice_installments WHERE due_date < $1::date GROUP BY invoice_id) due ON due.invoice_id = i.id
       LEFT JOIN (SELECT invoice_id, sum(amount_cents) AS amount FROM payment_allocations GROUP BY invoice_id) paid ON paid.invoice_id = i.id`, [day]);
    const expenses = n(costs.c);
    money = {
      receiptsCents: n(pay.receipts), reversalsCents: n(pay.reversals), expensesCents: expenses, teachingPayCents: pay2 ? n(pay2.c) : null,
      netCents: n(pay.receipts) - n(pay.reversals) - expenses, overdueCents: n(od.overdue), overdueInvoices: od.invoices, currency,
    };
  }

  const st = await one(db,
    `SELECT (SELECT count(DISTINCT e.student_id) FROM enrollments e JOIN students s ON s.id = e.student_id
              WHERE e.status = 'active' AND s.status = 'active' AND e.start_date <= $1::date AND (e.end_date IS NULL OR e.end_date >= $1::date))::int AS active,
            (SELECT count(*) FROM enrollments WHERE (created_at AT TIME ZONE $3)::date = $2::date)::int AS new,
            (SELECT count(*) FROM enrollments WHERE status = 'withdrawn' AND end_date = $2::date)::int AS withdrawn`, [day, y, TZ]);

  let admissions: MorningReport['admissions'] = null;
  if (can(reader, 'admissions.manage')) {
    const a = await one(db,
      `SELECT (SELECT count(*) FROM leads WHERE (created_at AT TIME ZONE $3)::date = $2::date)::int AS new,
              (SELECT count(*) FROM leads WHERE stage IN ('new','contacted','appointment'))::int AS open,
              (SELECT count(*) FROM lead_tasks WHERE done_at IS NULL AND (due_at AT TIME ZONE $3)::date <= $1::date)::int AS follow,
              (SELECT count(*) FROM enrollment_applications WHERE status = 'review')::int AS apps`, [day, y, TZ]);
    admissions = { newLeads: a.new, openLeads: a.open, followUpsToday: a.follow, applicationsToReview: a.apps };
  }

  const today = await one(db,
    `SELECT count(*) FILTER (WHERE o.status <> 'cancelled')::int AS classes, count(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled,
            to_char(min(o.starts_at) FILTER (WHERE o.status <> 'cancelled') AT TIME ZONE $2, 'HH24:MI') AS first,
            to_char(max(o.ends_at) FILTER (WHERE o.status <> 'cancelled') AT TIME ZONE $2, 'HH24:MI') AS last,
            (SELECT count(*) FROM substitutions s JOIN occurrences x ON x.id = s.occurrence_id
              WHERE x.local_date = $1::date AND s.status IN ('open','proposed','declined','uncovered'))::int AS uncovered
     FROM occurrences o WHERE o.local_date = $1::date`, [day, TZ]);

  let staffing: MorningReport['staffing'] = null;
  if (can(reader, 'hr.read') || can(reader, 'substitution.manage')) {
    const leave = await many(db,
      `SELECT DISTINCT u.full_name FROM leave_requests l JOIN users u ON u.id = l.user_id
       WHERE l.status = 'approved' AND l.start_date <= $1::date AND l.end_date >= $1::date ORDER BY 1`, [day]);
    const subs = await one(db, `SELECT count(*)::int AS c FROM substitutions s JOIN occurrences o ON o.id = s.occurrence_id
                                WHERE o.local_date >= $1::date AND s.status IN ('open','proposed','declined','uncovered')`, [day]);
    staffing = { onLeave: leave.length, onLeaveNames: can(reader, 'hr.read') ? leave.map((l) => l.full_name) : null, openSubstitutions: subs.c };
  }

  const count = async (perm: Parameters<typeof hasPermission>[1], sql: string, params: unknown[] = []) =>
    can(reader, perm) ? (await one(db, sql, params)).c as number : null;
  const pending = {
    teachingApprovals: await count('teaching.approve', `SELECT count(*)::int AS c FROM teaching_sessions WHERE approval_status IN ('pending','needs_review')`),
    leaveRequests: await count('hr.read', `SELECT count(*)::int AS c FROM leave_requests WHERE status IN ('pending','info_requested')`),
    hrCases: await count('hr.read', `SELECT count(*)::int AS c FROM hr_cases WHERE status IN ('open','in_progress')`),
    feedback: await count('quality.manage', `SELECT count(*)::int AS c FROM feedback_items WHERE status = 'new'`),
    supportFlags: await count('support.manage', `SELECT count(*)::int AS c FROM support_flags WHERE status = 'open'`),
    overdueTasks: await count('tasks.manage', `SELECT count(*)::int AS c FROM tasks WHERE status <> 'done' AND due_on < $1::date`, [day]),
  };

  const base = {
    day, yesterday: y, generatedAt: now.toISOString(), money,
    students: { active: st.active, newEnrollments: st.new, withdrawals: st.withdrawn },
    admissions, today: { classes: today.classes, firstStart: today.first, lastEnd: today.last, cancelled: today.cancelled, uncovered: today.uncovered },
    staffing, pending,
  };
  return { ...base, actions: suggestActions(base) };
}

export async function getSettings(db: Db): Promise<MorningReportSettingsT> {
  const r = await one(db, `SELECT morning_report FROM organizations WHERE id = current_setting('app.org_id')::uuid`);
  return { ...DEFAULT_MORNING_SETTINGS, ...(r.morning_report as object) };
}

export async function saveSettings(db: Db, s: MorningReportSettingsT) {
  await db.query(`UPDATE organizations SET morning_report = $1 WHERE id = current_setting('app.org_id')::uuid`, [JSON.stringify(s)]);
  return s;
}

/** Stored copy for the reader and day, or a fresh one (stored copies are what was sent that morning). */
export async function reportFor(db: Db, p: Principal, day: string, now: Date) {
  const stored = await maybeOne(db, `SELECT data FROM morning_reports WHERE user_id = $1 AND day = $2`, [p.userId, day]);
  if (stored) return { stored: true, report: stored.data as MorningReport };
  return { stored: false, report: await buildMorningReport(db, p, day, now) };
}

export async function history(db: Db, p: Principal) {
  return many(db, `SELECT to_char(day, 'YYYY-MM-DD') AS day FROM morning_reports WHERE user_id = $1 ORDER BY day DESC LIMIT 60`, [p.userId]);
}

/** Worker: once the local send time has passed, build and store each reader's report and notify them (counts only). */
export async function runMorningReports(database: Database, now: Date) {
  const day = localDateIn(now, TZ);
  const hm = localTime(now);
  const orgs = await database.withUser(null, (db) => many<{ id: string; settings: MorningReportSettingsT }>(db, `SELECT * FROM orgs_due_morning_report($1)`, [day]));
  let sent = 0;
  for (const o of orgs) {
    const settings = { ...DEFAULT_MORNING_SETTINGS, ...o.settings };
    if (hm < settings.time) continue;
    await database.withTenant({ orgId: o.id, userId: null }, async (db) => {
      const claimed = await db.query(`UPDATE organizations SET morning_report_sent_on = $2 WHERE id = $1 AND (morning_report_sent_on IS NULL OR morning_report_sent_on < $2)`, [o.id, day]);
      if (!claimed.rowCount) return;
      const readers = await many<{ user_id: string; roles: Role[] }>(db,
        `SELECT user_id, array_agg(role) AS roles FROM memberships WHERE status = 'active' GROUP BY user_id HAVING array_agg(role) && $1::text[]`, [settings.roles]);
      for (const r of readers) {
        const reader = { userId: r.user_id, roles: r.roles, orgId: o.id };
        if (!can(reader, 'dashboard.read') && !can(reader, 'finance.read')) continue;
        // Each reader's report is built under their own campus scope (DEF-02), then the scope is cleared again.
        await db.query(`SELECT set_config('app.campus_ids', '', true)`);
        const scope = await campusScopeOf(db, o.id, r.user_id, r.roles);
        await db.query(`SELECT set_config('app.campus_ids', $1, true), set_config('app.user_id', $2, true)`, [campusSetting(scope), r.user_id]);
        const report = await buildMorningReport(db, reader, day, now);
        await db.query(`SELECT set_config('app.campus_ids', '', true), set_config('app.user_id', '', true)`);
        await db.query(`INSERT INTO morning_reports (org_id, user_id, day, data, created_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,
          [o.id, r.user_id, day, JSON.stringify(report), now]);
        const asks = report.actions.reduce((a, x) => a + x.count, 0);
        await enqueue(db, o.id, 'morning_report', `morning_report:${day}:${r.user_id}`, {
          recipientUserId: r.user_id, title: day.split('-').reverse().join('.'), reason: `${report.today.classes} / ${report.students.newEnrollments} / ${asks}`,
        });
        sent++;
      }
    });
  }
  return sent;
}
