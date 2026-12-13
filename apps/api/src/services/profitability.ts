/**
 * Course profitability (requirement 24). Accrual basis:
 * - billed: invoices for enrollments in the group issued in the period;
 * - earned: each enrollment's fee spread evenly over its planned classes, counted as classes are held;
 * - collected: payment allocations (reversals negative) received in the period;
 * - costs: approved teaching pay by class date, room time at the room's hourly cost, material/other
 *   entries, and overhead shared by held hours.
 * Each amount has exactly one source, so nothing is counted twice: a student in two groups pays two
 * invoices, an invoice without an enrollment is reported apart, and overhead is split to the cent.
 */
import {
  allocateProportional, breakEvenStudents, profitability, recognizedCents,
  type CourseProfitRow,
  toCsv,
} from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { notFound } from '../errors';
import type { Principal } from '../auth';
import { audit } from './audit';
import { renderXlsx, type Cell } from '../docs/xlsx';

const monthEnd = (ym: string) => {
  const [y, m] = ym.split('-').map(Number) as [number, number];
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};

export async function courseProfitability(db: Db, fromMonth: string, toMonth: string) {
  const from = `${fromMonth}-01`;
  const to = monthEnd(toMonth);
  const org = await one(db, `SELECT currency FROM organizations WHERE id = current_setting('app.org_id')::uuid`);
  const currency: string = org.currency;

  const groups = await many(db,
    `SELECT g.id, g.name, g.capacity, g.campus_id, p.name AS program_name, c.name AS campus_name,
            (SELECT count(DISTINCT e.student_id)::int FROM enrollments e WHERE e.group_id = g.id AND e.start_date <= $2
               AND (e.end_date IS NULL OR e.end_date >= $1) AND NOT (e.status = 'withdrawn' AND e.end_date IS NULL)) AS students
     FROM groups g JOIN programs p ON p.id = g.program_id JOIN campuses c ON c.id = g.campus_id ORDER BY c.name, g.name`,
    [from, to]);

  // Held classes in the period, by group and month (for overhead weights) and their room cost.
  const held = await many(db,
    `SELECT o.group_id, to_char(o.local_date, 'YYYY-MM') AS month, count(*)::int AS classes,
            sum(extract(epoch FROM o.ends_at - o.starts_at) / 3600.0)::float8 AS hours,
            sum(extract(epoch FROM o.ends_at - o.starts_at) / 3600.0 * r.hourly_cost_cents)::float8 AS room_cents
     FROM occurrences o JOIN rooms r ON r.id = o.room_id
     WHERE o.status = 'completed' AND o.local_date BETWEEN $1 AND $2 GROUP BY o.group_id, 2`,
    [from, to]);

  const billed = await many(db,
    `SELECT e.group_id, sum(i.total_cents)::bigint AS cents FROM invoices i JOIN enrollments e ON e.id = i.enrollment_id
     WHERE i.issue_date BETWEEN $1 AND $2 AND i.currency = $3 GROUP BY e.group_id`, [from, to, currency]);

  // Every enrollment invoice issued up to the period end can earn income in the period.
  const earning = await many(db,
    `SELECT e.group_id, i.total_cents::bigint AS total,
            (SELECT count(*)::int FROM occurrences o WHERE o.group_id = e.group_id AND o.status <> 'cancelled'
               AND o.local_date >= e.start_date AND (e.end_date IS NULL OR o.local_date <= e.end_date)) AS planned,
            (SELECT count(*)::int FROM occurrences o WHERE o.group_id = e.group_id AND o.status = 'completed'
               AND o.local_date >= e.start_date AND (e.end_date IS NULL OR o.local_date <= e.end_date)
               AND o.local_date BETWEEN $1 AND $2) AS held
     FROM invoices i JOIN enrollments e ON e.id = i.enrollment_id
     WHERE i.issue_date <= $2 AND i.currency = $3`, [from, to, currency]);

  const collected = await many(db,
    `SELECT e.group_id, sum(pa.amount_cents)::bigint AS cents
     FROM payment_allocations pa JOIN payments p ON p.id = pa.payment_id JOIN invoices i ON i.id = pa.invoice_id
     JOIN enrollments e ON e.id = i.enrollment_id
     WHERE p.received_on BETWEEN $1 AND $2 AND i.currency = $3 GROUP BY e.group_id`, [from, to, currency]);

  const teaching = await many(db,
    `SELECT o.group_id, coalesce(sum(te.amount_cents), 0)::bigint AS cents,
            count(*) FILTER (WHERE te.id IS NULL AND ts.state = 'ended' AND ts.approval_status <> 'rejected')::int AS unapproved
     FROM teaching_sessions ts JOIN occurrences o ON o.id = ts.occurrence_id
     LEFT JOIN teaching_earnings te ON te.teaching_session_id = ts.id
     WHERE o.local_date BETWEEN $1 AND $2 GROUP BY o.group_id`, [from, to]);

  const materials = await many(db,
    `SELECT group_id, sum(amount_cents)::bigint AS cents FROM group_costs WHERE incurred_on BETWEEN $1 AND $2 GROUP BY group_id`, [from, to]);

  const overheads = await many(db,
    `SELECT to_char(month, 'YYYY-MM') AS month, campus_id, sum(amount_cents)::bigint AS cents FROM overhead_costs
     WHERE month BETWEEN $1 AND $2 GROUP BY 1, 2`, [from, to]);

  const sumBy = (rows: any[], key = 'cents') => {
    const m = new Map<string, number>();
    for (const r of rows) m.set(r.group_id, (m.get(r.group_id) ?? 0) + Number(r[key]));
    return m;
  };
  const billedBy = sumBy(billed);
  const collectedBy = sumBy(collected);
  const teachingBy = sumBy(teaching);
  const unapprovedBy = sumBy(teaching, 'unapproved');
  const materialBy = sumBy(materials);
  const classesBy = sumBy(held, 'classes');
  const hoursBy = sumBy(held, 'hours');
  const roomBy = sumBy(held, 'room_cents');
  const earnedBy = new Map<string, number>();
  for (const r of earning) earnedBy.set(r.group_id, (earnedBy.get(r.group_id) ?? 0) + recognizedCents(Number(r.total), r.held, r.planned));

  // Overhead: each month's entry is shared by held hours in that month (campus entries only among that campus's groups).
  const overheadBy = new Map<string, number>();
  let unallocatedOverhead = 0;
  for (const o of overheads) {
    const candidates = groups.filter((g) => !o.campus_id || g.campus_id === o.campus_id).map((g) => g.id as string);
    const weights = candidates.map((id) => held.filter((h) => h.group_id === id && h.month === o.month).reduce((a, h) => a + Number(h.hours), 0));
    const parts = allocateProportional(Number(o.cents), weights);
    const allocated = parts.reduce((a, b) => a + b, 0);
    unallocatedOverhead += Number(o.cents) - allocated;
    candidates.forEach((id, i) => overheadBy.set(id, (overheadBy.get(id) ?? 0) + parts[i]!));
  }

  const rows: CourseProfitRow[] = groups.map((g) => {
    const earnedCents = earnedBy.get(g.id) ?? 0;
    const teachingCents = teachingBy.get(g.id) ?? 0;
    const roomCents = Math.round(roomBy.get(g.id) ?? 0);
    const materialCents = materialBy.get(g.id) ?? 0;
    const overheadCents = overheadBy.get(g.id) ?? 0;
    const totalCostCents = teachingCents + roomCents + materialCents + overheadCents;
    const collectedCents = collectedBy.get(g.id) ?? 0;
    const pr = profitability({ earnedCents, receivedCents: collectedCents, costCents: totalCostCents });
    const students = g.students as number;
    return {
      groupId: g.id, groupName: g.name, programName: g.program_name, campusId: g.campus_id, campusName: g.campus_name,
      students, capacity: g.capacity,
      classesHeld: classesBy.get(g.id) ?? 0,
      heldHours: Math.round((hoursBy.get(g.id) ?? 0) * 100) / 100,
      billedCents: billedBy.get(g.id) ?? 0,
      earnedCents, collectedCents, receivableCents: pr.receivableCents,
      teachingCents, roomCents, materialCents, overheadCents, totalCostCents,
      estimatedProfitCents: pr.estimatedProfitCents, marginBasisPoints: pr.marginBasisPoints,
      costPerStudentCents: students > 0 ? Math.round(totalCostCents / students) : null,
      breakEvenStudents: students > 0 ? breakEvenStudents(totalCostCents, earnedCents / students) : null,
      unapprovedClasses: unapprovedBy.get(g.id) ?? 0,
    };
  });

  // Branch comparison: sums of the branch's groups (each group belongs to one campus), so nothing is counted twice.
  const keys = ['students', 'billedCents', 'earnedCents', 'collectedCents', 'teachingCents', 'roomCents', 'materialCents', 'overheadCents', 'totalCostCents'] as const;
  const total = (list: CourseProfitRow[]) => {
    const t = Object.fromEntries(keys.map((k) => [k, list.reduce((a, r) => a + r[k], 0)])) as Record<(typeof keys)[number], number>;
    const pr = profitability({ earnedCents: t.earnedCents, receivedCents: t.collectedCents, costCents: t.totalCostCents });
    return { ...t, receivableCents: pr.receivableCents, estimatedProfitCents: pr.estimatedProfitCents, marginBasisPoints: pr.marginBasisPoints };
  };
  const campuses = [...new Set(rows.map((r) => r.campusId))].map((id) => {
    const list = rows.filter((r) => r.campusId === id);
    return { campusId: id, campusName: list[0]!.campusName, groups: list.length, ...total(list) };
  });

  const unlinked = await one(db,
    `SELECT coalesce(sum(total_cents), 0)::bigint AS cents, count(*)::int AS n FROM invoices
     WHERE enrollment_id IS NULL AND issue_date BETWEEN $1 AND $2 AND currency = $3`, [from, to, currency]);
  const otherCurrency = await one(db,
    `SELECT count(*)::int AS n FROM invoices WHERE issue_date BETWEEN $1 AND $2 AND currency <> $3`, [from, to, currency]);
  return {
    basis: 'accrual' as const,
    period: { from, to },
    currency,
    groups: rows,
    campuses,
    totals: total(rows),
    unallocatedOverheadCents: unallocatedOverhead,
    unlinkedBilledCents: Number(unlinked.cents),
    unlinkedInvoices: unlinked.n as number,
    otherCurrencyInvoices: otherCurrency.n as number,
  };
}

// ------------------------------------------------------------------ cost entries

export async function listCosts(db: Db, fromMonth: string, toMonth: string) {
  const from = `${fromMonth}-01`;
  const to = monthEnd(toMonth);
  return {
    groupCosts: await many(db,
      `SELECT gc.id, gc.group_id AS "groupId", g.name AS "groupName", gc.kind, gc.amount_cents::int AS "amountCents",
              to_char(gc.incurred_on, 'YYYY-MM-DD') AS "incurredOn", gc.note, u.full_name AS "createdBy"
       FROM group_costs gc JOIN groups g ON g.id = gc.group_id JOIN users u ON u.id = gc.created_by
       WHERE gc.incurred_on BETWEEN $1 AND $2 ORDER BY gc.incurred_on DESC, gc.created_at DESC`, [from, to]),
    overheads: await many(db,
      `SELECT oc.id, to_char(oc.month, 'YYYY-MM') AS month, oc.campus_id AS "campusId", c.name AS "campusName",
              oc.amount_cents::int AS "amountCents", oc.note, u.full_name AS "createdBy"
       FROM overhead_costs oc LEFT JOIN campuses c ON c.id = oc.campus_id JOIN users u ON u.id = oc.created_by
       WHERE oc.month BETWEEN $1 AND $2 ORDER BY oc.month DESC, oc.created_at DESC`, [from, to]),
    rooms: await many(db,
      `SELECT r.id, r.name, c.name AS "campusName", r.hourly_cost_cents::int AS "hourlyCostCents"
       FROM rooms r JOIN campuses c ON c.id = r.campus_id ORDER BY c.name, r.name`),
  };
}

export async function addGroupCost(db: Db, p: Principal, groupId: string, input: { kind: string; amountCents: number; incurredOn: string; note: string }, now: Date) {
  if (!(await maybeOne(db, `SELECT id FROM groups WHERE id = $1`, [groupId]))) throw notFound('Group');
  const r = await one(db,
    `INSERT INTO group_costs (org_id, group_id, kind, amount_cents, incurred_on, note, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [p.orgId, groupId, input.kind, input.amountCents, input.incurredOn, input.note, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'cost.group_added', 'group', groupId, { costId: r.id, ...input });
  return { id: r.id as string };
}

export async function addOverhead(db: Db, p: Principal, input: { month: string; campusId: string | null; amountCents: number; note: string }, now: Date) {
  if (input.campusId && !(await maybeOne(db, `SELECT id FROM campuses WHERE id = $1`, [input.campusId]))) throw notFound('Campus');
  const r = await one(db,
    `INSERT INTO overhead_costs (org_id, month, campus_id, amount_cents, note, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [p.orgId, `${input.month}-01`, input.campusId, input.amountCents, input.note, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'cost.overhead_added', 'organization', p.orgId, { costId: r.id, ...input });
  return { id: r.id as string };
}

export async function setRoomCost(db: Db, p: Principal, roomId: string, hourlyCostCents: number) {
  const r = await maybeOne(db, `UPDATE rooms SET hourly_cost_cents = $2 WHERE id = $1 RETURNING id`, [roomId, hourlyCostCents]);
  if (!r) throw notFound('Room');
  await audit(db, p.orgId, p.userId, 'cost.room_rate_set', 'room', roomId, { hourlyCostCents });
  return { id: roomId, hourlyCostCents };
}

// ------------------------------------------------------------------ export (CSV and Excel)
type Report = Awaited<ReturnType<typeof courseProfitability>>;
const money = (c: number | null) => (c == null ? null : Math.round(c) / 100);
const margin = (b: number | null) => (b == null ? null : b / 100);

function groupRows(r: Report): Cell[][] {
  const c = r.currency;
  const head = ['Program', 'Group', 'Campus', 'Students', 'Capacity', 'Classes held', 'Hours held', `Billed (${c})`, `Earned (${c})`, `Collected (${c})`, `Receivable (${c})`,
    `Teaching (${c})`, `Rooms (${c})`, `Materials (${c})`, `Overhead (${c})`, `Total cost (${c})`, `Estimated profit (${c})`, 'Margin %', `Cost per student (${c})`, 'Break-even students', 'Unapproved classes'];
  return [head, ...r.groups.map((g) => [g.programName, g.groupName, g.campusName, g.students, g.capacity, g.classesHeld, g.heldHours, money(g.billedCents), money(g.earnedCents),
    money(g.collectedCents), money(g.receivableCents), money(g.teachingCents), money(g.roomCents), money(g.materialCents), money(g.overheadCents), money(g.totalCostCents),
    money(g.estimatedProfitCents), margin(g.marginBasisPoints), money(g.costPerStudentCents), g.breakEvenStudents, g.unapprovedClasses])];
}

export function profitabilityCsv(r: Report) {
  return toCsv(groupRows(r) as (string | number | null)[][]);
}

export function profitabilityXlsx(r: Report) {
  const c = r.currency;
  const branches: Cell[][] = [['Campus', 'Groups', 'Students', `Earned (${c})`, `Collected (${c})`, `Total cost (${c})`, `Estimated profit (${c})`, 'Margin %'],
    ...r.campuses.map((b) => [b.campusName, b.groups, b.students, money(b.earnedCents), money(b.collectedCents), money(b.totalCostCents), money(b.estimatedProfitCents), margin(b.marginBasisPoints)]),
    ['Total', r.groups.length, r.totals.students, money(r.totals.earnedCents), money(r.totals.collectedCents), money(r.totals.totalCostCents), money(r.totals.estimatedProfitCents), margin(r.totals.marginBasisPoints)]];
  const notes: Cell[][] = [['Basis', 'Accrual: profit = earned income - costs; receivable = earned - collected'], ['Period', `${r.period.from} - ${r.period.to}`],
    ['Overhead not allocated to any group', money(r.unallocatedOverheadCents)], ['Invoices not linked to a group', r.unlinkedInvoices], [`Their billed amount (${c})`, money(r.unlinkedBilledCents)],
    ['Invoices in another currency (not included)', r.otherCurrencyInvoices], ['Teaching cost of unapproved classes is not included', r.groups.reduce((a, g) => a + g.unapprovedClasses, 0)]];
  return renderXlsx([{ name: 'Groups', rows: groupRows(r) }, { name: 'Branches', rows: branches }, { name: 'Notes', rows: notes }]);
}
