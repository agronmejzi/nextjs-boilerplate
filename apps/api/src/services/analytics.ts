/**
 * Multi-branch analytics (requirement 48). Compares campuses on enrollment, capacity, attendance, sales (billed),
 * collections, costs, profit and margin, with monthly trends, filters (period, campus, program), drill-down links and
 * CSV/Excel export.
 *
 * No double counting: money comes from course profitability, where every amount belongs to exactly one group and
 * each group to one campus; shared (school-wide) overhead is spread by held hours there, and any overhead that could
 * not be spread is reported on its own line. Students are counted once per campus and once for the whole school, so a
 * student studying at two campuses appears in both campuses but only once in the total (reported as shared students).
 * Amounts are in the school's currency; invoices in another currency are counted and reported, never converted.
 */
import { toCsv } from '@edu/shared';
import { many, one, type Db } from '../db';
import { hasPermission, type Principal } from '../auth';
import { courseProfitability } from './profitability';
import { renderXlsx, type Cell } from '../docs/xlsx';

export interface AnalyticsQuery { fromMonth: string; toMonth: string; campusId?: string; programId?: string }

const monthEnd = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
const bp = (num: number, den: number) => (den > 0 ? Math.round((num / den) * 10000) : null);

export async function branchAnalytics(db: Db, p: Principal, q: AnalyticsQuery) {
  const from = `${q.fromMonth}-01`, to = monthEnd(q.toMonth);
  const finance = hasPermission(p, 'finance.read');
  const args = [from, to, q.campusId ?? null, q.programId ?? null];
  const gf = `($3::uuid IS NULL OR g.campus_id = $3) AND ($4::uuid IS NULL OR g.program_id = $4)`;

  const campuses = await many<{ id: string; name: string }>(db, `SELECT id, name FROM campuses WHERE ($1::uuid IS NULL OR id = $1) ORDER BY name`, [q.campusId ?? null]);

  const enr = await many(db,
    `SELECT g.campus_id, count(DISTINCT g.id)::int AS groups,
            count(e.id) FILTER (WHERE e.start_date <= $2::date AND (e.end_date IS NULL OR e.end_date >= $2::date) AND e.status <> 'withdrawn')::int AS active,
            count(DISTINCT e.student_id) FILTER (WHERE e.start_date <= $2::date AND (e.end_date IS NULL OR e.end_date >= $1::date) AND NOT (e.status = 'withdrawn' AND e.end_date IS NULL))::int AS students,
            count(e.id) FILTER (WHERE e.start_date BETWEEN $1::date AND $2::date)::int AS new,
            count(e.id) FILTER (WHERE e.status = 'withdrawn' AND e.end_date BETWEEN $1::date AND $2::date)::int AS withdrawn
     FROM groups g LEFT JOIN enrollments e ON e.group_id = g.id WHERE ${gf} GROUP BY g.campus_id`, args);
  const cap = await many(db, `SELECT g.campus_id, sum(g.capacity)::int AS capacity, count(*)::int AS groups FROM groups g WHERE ${gf.replace(/\$3/g, '$1').replace(/\$4/g, '$2')} GROUP BY g.campus_id`, [q.campusId ?? null, q.programId ?? null]);
  const att = await many(db,
    `SELECT g.campus_id, count(*) FILTER (WHERE a.status = 'present')::int AS present, count(*) FILTER (WHERE a.status = 'late')::int AS late,
            count(*) FILTER (WHERE a.status = 'absent')::int AS absent
     FROM attendance_records a JOIN occurrences o ON o.id = a.occurrence_id JOIN groups g ON g.id = o.group_id
     WHERE o.local_date BETWEEN $1::date AND $2::date AND ${gf} GROUP BY g.campus_id`, args);
  const held = await many(db,
    `SELECT g.campus_id, count(*) FILTER (WHERE ts.state = 'ended')::int AS held, count(*) FILTER (WHERE o.status = 'cancelled')::int AS cancelled
     FROM occurrences o JOIN groups g ON g.id = o.group_id LEFT JOIN teaching_sessions ts ON ts.occurrence_id = o.id
     WHERE o.local_date BETWEEN $1::date AND $2::date AND ${gf} GROUP BY g.campus_id`, args);
  const schoolStudents = await one(db,
    `SELECT count(DISTINCT e.student_id)::int AS n,
            (SELECT count(*)::int FROM (SELECT e2.student_id FROM enrollments e2 JOIN groups g2 ON g2.id = e2.group_id
               WHERE e2.start_date <= $2::date AND (e2.end_date IS NULL OR e2.end_date >= $1::date) AND NOT (e2.status = 'withdrawn' AND e2.end_date IS NULL)
                 AND ($3::uuid IS NULL OR g2.campus_id = $3) AND ($4::uuid IS NULL OR g2.program_id = $4)
               GROUP BY e2.student_id HAVING count(DISTINCT g2.campus_id) > 1) s) AS shared
     FROM enrollments e JOIN groups g ON g.id = e.group_id
     WHERE e.start_date <= $2::date AND (e.end_date IS NULL OR e.end_date >= $1::date) AND NOT (e.status = 'withdrawn' AND e.end_date IS NULL) AND ${gf}`, args);

  // Money: from course profitability, filtered to the same groups.
  let money: Awaited<ReturnType<typeof courseProfitability>> | null = null;
  let groupIds: Set<string> | null = null;
  if (finance) {
    money = await courseProfitability(db, q.fromMonth, q.toMonth);
    groupIds = new Set((await many(db, `SELECT g.id FROM groups g WHERE ${gf.replace(/\$3/g, '$1').replace(/\$4/g, '$2')}`, [q.campusId ?? null, q.programId ?? null])).map((g) => g.id as string));
  }
  const moneyFor = (campusId: string | null) => {
    if (!money || !groupIds) return null;
    const rows = money.groups.filter((g) => groupIds!.has(g.groupId) && (campusId === null || g.campusId === campusId));
    const sum = (k: 'billedCents' | 'earnedCents' | 'collectedCents' | 'totalCostCents' | 'teachingCents' | 'roomCents' | 'materialCents' | 'overheadCents') => rows.reduce((a, r) => a + r[k], 0);
    const earned = sum('earnedCents'), cost = sum('totalCostCents');
    return {
      billedCents: sum('billedCents'), earnedCents: earned, collectedCents: sum('collectedCents'), costCents: cost,
      costBreakdown: { teaching: sum('teachingCents'), rooms: sum('roomCents'), materials: sum('materialCents'), overhead: sum('overheadCents') },
      profitCents: earned - cost, marginBasisPoints: bp(earned - cost, earned),
    };
  };

  const by = <T extends { campus_id: string }>(list: T[], id: string | null) => list.find((x) => x.campus_id === id);
  const qs = (id: string) => new URLSearchParams({ campusId: id, from, to }).toString();
  const branches = campuses.map((c) => {
    const e = by(enr, c.id), k = by(cap, c.id), a = by(att, c.id), h = by(held, c.id);
    const recorded = (a?.present ?? 0) + (a?.late ?? 0) + (a?.absent ?? 0);
    const capacity = k?.capacity ?? 0;
    return {
      campusId: c.id, campusName: c.name, groups: k?.groups ?? 0, capacity,
      activeEnrollments: e?.active ?? 0, students: e?.students ?? 0, newEnrollments: e?.new ?? 0, withdrawals: e?.withdrawn ?? 0,
      utilizationBasisPoints: bp(e?.active ?? 0, capacity),
      attendance: { present: a?.present ?? 0, late: a?.late ?? 0, absent: a?.absent ?? 0, rateBasisPoints: bp((a?.present ?? 0) + (a?.late ?? 0), recorded) },
      classesHeld: h?.held ?? 0, classesCancelled: h?.cancelled ?? 0,
      money: moneyFor(c.id),
      links: { students: `/app/students?campusId=${c.id}`, schedule: `/app/schedule?${qs(c.id)}`, finance: `/app/finance?campusId=${c.id}`, profitability: `/app/profitability?campusId=${c.id}` },
    };
  });
  const tot = (k: 'groups' | 'capacity' | 'activeEnrollments' | 'newEnrollments' | 'withdrawals' | 'classesHeld' | 'classesCancelled') => branches.reduce((s, b) => s + b[k], 0);
  const attT = branches.reduce((s, b) => ({ present: s.present + b.attendance.present, late: s.late + b.attendance.late, absent: s.absent + b.attendance.absent }), { present: 0, late: 0, absent: 0 });
  const total = {
    groups: tot('groups'), capacity: tot('capacity'), activeEnrollments: tot('activeEnrollments'), newEnrollments: tot('newEnrollments'), withdrawals: tot('withdrawals'),
    students: schoolStudents.n as number, sharedStudents: schoolStudents.shared as number,
    utilizationBasisPoints: bp(tot('activeEnrollments'), tot('capacity')),
    attendance: { ...attT, rateBasisPoints: bp(attT.present + attT.late, attT.present + attT.late + attT.absent) },
    classesHeld: tot('classesHeld'), classesCancelled: tot('classesCancelled'),
    money: q.campusId ? moneyFor(q.campusId) : moneyFor(null),
  };

  // Monthly trends per campus.
  const trendRows = await many(db,
    `WITH months AS (SELECT to_char(m, 'YYYY-MM') AS month FROM generate_series($1::date, $2::date, interval '1 month') m)
     SELECT c.id AS campus_id, m.month,
       (SELECT count(*) FROM enrollments e JOIN groups g ON g.id = e.group_id WHERE g.campus_id = c.id AND ($4::uuid IS NULL OR g.program_id = $4) AND to_char(e.start_date, 'YYYY-MM') = m.month)::int AS new,
       (SELECT count(*) FILTER (WHERE a.status IN ('present','late'))::int || '/' || count(*)::int FROM attendance_records a JOIN occurrences o ON o.id = a.occurrence_id JOIN groups g ON g.id = o.group_id
          WHERE g.campus_id = c.id AND ($4::uuid IS NULL OR g.program_id = $4) AND to_char(o.local_date, 'YYYY-MM') = m.month) AS att,
       (SELECT coalesce(sum(pa.amount_cents), 0)::bigint FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id JOIN invoices i ON i.id = pa.invoice_id
          JOIN enrollments e ON e.id = i.enrollment_id JOIN groups g ON g.id = e.group_id
          WHERE g.campus_id = c.id AND ($4::uuid IS NULL OR g.program_id = $4) AND to_char(p.received_on, 'YYYY-MM') = m.month AND i.currency = $5) AS collected
     FROM campuses c CROSS JOIN months m WHERE ($3::uuid IS NULL OR c.id = $3) ORDER BY c.id, m.month`,
    [from, to, q.campusId ?? null, q.programId ?? null, money?.currency ?? (await one(db, `SELECT currency FROM organizations WHERE id = current_setting('app.org_id')::uuid`)).currency]);
  const months = [...new Set(trendRows.map((r) => r.month as string))];
  const trends = campuses.map((c) => ({
    campusId: c.id, campusName: c.name,
    points: months.map((m) => {
      const r = trendRows.find((x) => x.campus_id === c.id && x.month === m)!;
      const [ok, all] = String(r.att).split('/').map(Number) as [number, number];
      return { month: m, newEnrollments: r.new, attendanceRateBasisPoints: bp(ok, all), collectedCents: finance ? Number(r.collected) : null };
    }),
  }));

  return {
    period: { from, to, fromMonth: q.fromMonth, toMonth: q.toMonth }, filters: { campusId: q.campusId ?? null, programId: q.programId ?? null },
    currency: money?.currency ?? null, financeVisible: finance,
    branches, total, trends,
    unallocatedOverheadCents: money?.unallocatedOverheadCents ?? null,
    otherCurrencyInvoices: money?.otherCurrencyInvoices ?? null,
  };
}

type Analytics = Awaited<ReturnType<typeof branchAnalytics>>;
const eur = (c: number | null | undefined) => (c == null ? null : Math.round(c) / 100);
const pct = (b: number | null) => (b == null ? null : b / 100);

function tableRows(a: Analytics): Cell[][] {
  const head = ['Campus', 'Groups', 'Capacity', 'Active enrollments', 'Students', 'Utilization %', 'New enrollments', 'Withdrawals', 'Attendance %', 'Classes held', 'Classes cancelled'];
  const fin = a.financeVisible ? [`Billed (${a.currency})`, `Earned (${a.currency})`, `Collected (${a.currency})`, `Costs (${a.currency})`, `Profit (${a.currency})`, 'Margin %'] : [];
  const line = (name: string, b: Analytics['branches'][number] | Analytics['total']): Cell[] => [
    name, b.groups, b.capacity, b.activeEnrollments, b.students, pct(b.utilizationBasisPoints), b.newEnrollments, b.withdrawals, pct(b.attendance.rateBasisPoints), b.classesHeld, b.classesCancelled,
    ...(a.financeVisible ? [eur(b.money?.billedCents), eur(b.money?.earnedCents), eur(b.money?.collectedCents), eur(b.money?.costCents), eur(b.money?.profitCents), pct(b.money?.marginBasisPoints ?? null)] : []),
  ];
  return [[...head, ...fin], ...a.branches.map((b) => line(b.campusName, b)), line('Total (students counted once)', a.total)];
}

export function analyticsCsv(a: Analytics) {
  return toCsv(tableRows(a) as (string | number | null)[][]);
}

export function analyticsXlsx(a: Analytics) {
  const trend: Cell[][] = [['Campus', 'Month', 'New enrollments', 'Attendance %', ...(a.financeVisible ? [`Collected (${a.currency})`] : [])]];
  for (const t of a.trends) for (const p of t.points) trend.push([t.campusName, p.month, p.newEnrollments, pct(p.attendanceRateBasisPoints), ...(a.financeVisible ? [eur(p.collectedCents)] : [])]);
  const info: Cell[][] = [['Period', `${a.period.from} - ${a.period.to}`], ['Shared students (in more than one campus)', a.total.sharedStudents],
    ...(a.financeVisible ? [['Overhead not allocated to any group', eur(a.unallocatedOverheadCents)], ['Invoices in another currency (not included)', a.otherCurrencyInvoices]] as Cell[][] : [])];
  return renderXlsx([{ name: 'Branches', rows: tableRows(a) }, { name: 'Trends', rows: trend }, { name: 'Notes', rows: info }]);
}
