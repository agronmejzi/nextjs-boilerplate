/**
 * Scoped queries for the read-only assistant (requirement 11). These are the
 * only way the assistant reads school data: each one checks the person's own
 * permission (outside any model), runs inside their tenant transaction (RLS),
 * and returns its period, calculation method and the records behind it.
 */
import { z } from 'zod';
import type { AssistantResult, AssistantTool, Permission } from '@edu/shared';
import { many, type Db } from '../../db';
import { hasPermission, type Principal } from '../../auth';
import { HR_TOOLS } from './hr-tools';
import { addDays, monthStart } from './dates';

export { addDays, monthStart };

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

interface ToolDef<I extends z.ZodTypeAny> {
  name: AssistantTool;
  permission: Permission;
  /** For the model: when to use the tool. */
  description: string;
  input: I;
  /** JSON schema for the model (kept by hand next to the zod schema; the zod schema is what is enforced). */
  jsonSchema: Record<string, unknown>;
  run: (db: Db, input: z.infer<I>, today: string, p: Principal, now: Date) => Promise<Omit<AssistantResult, 'tool' | 'input' | 'sourceCount'> & { sourceCount?: number }>;
}

const range = (from: string | null, to: string) => ({ from, to });
const SRC_LIMIT = 50;

const monthlyCollections: ToolDef<any> = {
  name: 'monthly_collections',
  permission: 'finance.read',
  description: 'Money collected per calendar month (payments minus reversals) between two dates. Defaults to the last 6 months.',
  input: z.object({ from: isoDate.optional(), to: isoDate.optional() }),
  jsonSchema: { type: 'object', properties: { from: { type: 'string', description: 'YYYY-MM-DD' }, to: { type: 'string', description: 'YYYY-MM-DD' } }, additionalProperties: false },
  async run(db, input, today) {
    const from = input.from ?? monthStart(today, 5);
    const to = input.to ?? today;
    const rows = await many(
      db,
      `SELECT to_char(received_on, 'YYYY-MM') AS month,
              sum(CASE WHEN kind = 'payment' THEN amount_cents ELSE 0 END)::bigint AS received,
              sum(CASE WHEN kind = 'reversal' THEN amount_cents ELSE 0 END)::bigint AS reversed,
              sum(CASE WHEN kind = 'payment' THEN amount_cents ELSE -amount_cents END)::bigint AS net,
              count(*) FILTER (WHERE kind = 'payment')::int AS payments
       FROM payments WHERE received_on BETWEEN $1::date AND $2::date GROUP BY 1 ORDER BY 1`,
      [from, to],
    );
    const src = await many(db, `SELECT p.id, p.kind, p.amount_cents, to_char(p.received_on, 'YYYY-MM-DD') AS d, s.student_number FROM payments p JOIN students s ON s.id = p.student_id
       WHERE p.received_on BETWEEN $1::date AND $2::date ORDER BY p.received_on DESC LIMIT ${SRC_LIMIT}`, [from, to]);
    const count = (await many(db, `SELECT count(*)::int AS n FROM payments WHERE received_on BETWEEN $1::date AND $2::date`, [from, to]))[0].n;
    return {
      range: range(from, to),
      method: {
        sq: 'Shuma e pagesave të regjistruara sipas datës së pranimit, minus kthimet (reversal) në të njëjtin muaj. Pagesat e simuluara me kartë përfshihen vetëm pasi ofruesi i konfirmon.',
        en: 'Sum of recorded payments by date received, minus reversals in the same month. Sandbox card payments count only once the provider confirmed them.',
      },
      columns: [
        { key: 'month', label: { sq: 'Muaji', en: 'Month' }, type: 'month' },
        { key: 'received', label: { sq: 'Arkëtuar', en: 'Received' }, type: 'money' },
        { key: 'reversed', label: { sq: 'Kthyer', en: 'Reversed' }, type: 'money' },
        { key: 'net', label: { sq: 'Neto', en: 'Net' }, type: 'money' },
        { key: 'payments', label: { sq: 'Pagesa', en: 'Payments' }, type: 'int' },
      ],
      rows: rows.map((r) => ({ ...r, received: Number(r.received), reversed: Number(r.reversed), net: Number(r.net) })),
      totals: { net: rows.reduce((s, r) => s + Number(r.net), 0) },
      sources: src.map((p) => ({ type: p.kind, id: p.id, label: `${p.d} · ${p.student_number} · ${(Number(p.amount_cents) / 100).toFixed(2)}`, link: '/app/finance' })),
      sourceCount: count,
    };
  },
};

const overdueDebts: ToolDef<any> = {
  name: 'overdue_debts',
  permission: 'finance.read',
  description: 'Unpaid amounts whose installment due date is more than N days ago (default 30), per student invoice, as of a date (default today).',
  input: z.object({ olderThanDays: z.number().int().min(0).max(3650).default(30), asOf: isoDate.optional() }),
  jsonSchema: { type: 'object', properties: { olderThanDays: { type: 'integer', minimum: 0 }, asOf: { type: 'string', description: 'YYYY-MM-DD' } }, additionalProperties: false },
  async run(db, input, today) {
    const asOf = input.asOf ?? today;
    const cutoff = addDays(asOf, -input.olderThanDays);
    // Payments settle the earliest installments first, so the old part is what was due by the cutoff minus everything paid.
    const rows = await many(
      db,
      `SELECT i.id, i.number, s.student_number AS "studentNumber", s.first_name || ' ' || s.last_name AS student,
              to_char(min(ii.due_date), 'YYYY-MM-DD') AS "oldestDue",
              greatest(sum(ii.amount_cents) - COALESCE((SELECT sum(pa.amount_cents) FROM payment_allocations pa WHERE pa.invoice_id = i.id), 0), 0)::bigint AS overdue
       FROM invoices i JOIN students s ON s.id = i.student_id JOIN invoice_installments ii ON ii.invoice_id = i.id AND ii.due_date < $1::date
       GROUP BY i.id, s.id HAVING sum(ii.amount_cents) - COALESCE((SELECT sum(pa.amount_cents) FROM payment_allocations pa WHERE pa.invoice_id = i.id), 0) > 0
       ORDER BY overdue DESC`,
      [cutoff],
    );
    return {
      range: range(null, asOf),
      method: {
        sq: `Për çdo faturë: shuma e kësteve me afat para ${cutoff} (më shumë se ${input.olderThanDays} ditë para ${asOf}) minus të gjitha pagesat e alokuara në faturë (pagesat mbulojnë fillimisht këstet më të vjetra). Llogaritet nga regjistrat, jo nga një shifër e ruajtur.`,
        en: `Per invoice: installments due before ${cutoff} (more than ${input.olderThanDays} days before ${asOf}) minus all payments allocated to the invoice (payments cover the oldest installments first). Computed from the records, not a stored figure.`,
      },
      columns: [
        { key: 'student', label: { sq: 'Studenti', en: 'Student' }, type: 'text' },
        { key: 'studentNumber', label: { sq: 'Nr.', en: 'No.' }, type: 'text' },
        { key: 'number', label: { sq: 'Fatura', en: 'Invoice' }, type: 'text' },
        { key: 'oldestDue', label: { sq: 'Afati më i vjetër', en: 'Oldest due' }, type: 'date' },
        { key: 'overdue', label: { sq: 'E papaguar', en: 'Unpaid' }, type: 'money' },
      ],
      rows: rows.map(({ id: _id, ...r }) => ({ ...r, overdue: Number(r.overdue) })),
      totals: { overdue: rows.reduce((s, r) => s + Number(r.overdue), 0), invoices: rows.length },
      sources: rows.slice(0, SRC_LIMIT).map((r) => ({ type: 'invoice', id: r.id, label: `${r.number} · ${r.studentNumber}`, link: '/app/finance' })),
      sourceCount: rows.length,
    };
  },
};

const enrollmentTrend: ToolDef<any> = {
  name: 'enrollment_trend',
  permission: 'students.read',
  description: 'New enrollments and withdrawals per month between two dates (default: last 6 months), with active enrollments at the end of each month.',
  input: z.object({ from: isoDate.optional(), to: isoDate.optional() }),
  jsonSchema: monthlyCollections.jsonSchema,
  async run(db, input, today) {
    const from = input.from ?? monthStart(today, 5);
    const to = input.to ?? today;
    const rows = await many(
      db,
      `SELECT to_char(m, 'YYYY-MM') AS month,
              (SELECT count(*) FROM enrollments e WHERE date_trunc('month', e.start_date) = m)::int AS new,
              (SELECT count(*) FROM enrollments e WHERE e.status = 'withdrawn' AND date_trunc('month', e.end_date) = m)::int AS withdrawn,
              (SELECT count(*) FROM enrollments e WHERE e.start_date < m + interval '1 month'
                 AND (e.end_date IS NULL OR e.end_date >= m + interval '1 month'))::int AS active
       FROM generate_series(date_trunc('month', $1::date), date_trunc('month', $2::date), interval '1 month') m ORDER BY m`,
      [from, to],
    );
    const src = await many(db, `SELECT e.id, s.student_number, g.name, to_char(e.start_date, 'YYYY-MM-DD') AS d FROM enrollments e JOIN students s ON s.id = e.student_id JOIN groups g ON g.id = e.group_id
       WHERE e.start_date BETWEEN $1::date AND $2::date ORDER BY e.start_date DESC LIMIT ${SRC_LIMIT}`, [from, to]);
    return {
      range: range(from, to),
      method: {
        sq: 'Regjistrime të reja sipas muajit të datës së fillimit; tërheqje sipas muajit të datës së mbarimit; aktive = regjistrime që kanë filluar dhe nuk kanë mbaruar në fund të muajit.',
        en: 'New enrollments by month of start date; withdrawals by month of end date; active = enrollments started and not ended at the end of the month.',
      },
      columns: [
        { key: 'month', label: { sq: 'Muaji', en: 'Month' }, type: 'month' },
        { key: 'new', label: { sq: 'Të reja', en: 'New' }, type: 'int' },
        { key: 'withdrawn', label: { sq: 'Tërhequr', en: 'Withdrawn' }, type: 'int' },
        { key: 'active', label: { sq: 'Aktive në fund', en: 'Active at month end' }, type: 'int' },
      ],
      rows,
      totals: { new: rows.reduce((s, r) => s + r.new, 0), withdrawn: rows.reduce((s, r) => s + r.withdrawn, 0) },
      sources: src.map((e) => ({ type: 'enrollment', id: e.id, label: `${e.d} · ${e.student_number} · ${e.name}`, link: '/app/students' })),
      sourceCount: rows.reduce((s, r) => s + r.new, 0),
    };
  },
};

const cancellations: ToolDef<any> = {
  name: 'cancellations',
  permission: 'schedule.read',
  description: 'Cancelled classes between two dates (default: this month so far), per group, with the recorded reasons.',
  input: z.object({ from: isoDate.optional(), to: isoDate.optional() }),
  jsonSchema: monthlyCollections.jsonSchema,
  async run(db, input, today) {
    const from = input.from ?? monthStart(today);
    const to = input.to ?? today;
    const occ = await many(
      db,
      `SELECT o.id, to_char(o.local_date, 'YYYY-MM-DD') AS date, g.name AS "group", t.display_name AS teacher, o.cancel_reason AS reason
       FROM occurrences o JOIN groups g ON g.id = o.group_id JOIN teachers t ON t.id = o.teacher_id
       WHERE o.status = 'cancelled' AND o.local_date BETWEEN $1::date AND $2::date ORDER BY o.local_date`,
      [from, to],
    );
    const total = (await many(db, `SELECT count(*)::int AS n FROM occurrences WHERE local_date BETWEEN $1::date AND $2::date`, [from, to]))[0].n;
    return {
      range: range(from, to),
      method: {
        sq: `Orët me status "anuluar" me datë mësimi në periudhë (${occ.length} nga ${total} orë të planifikuara). Orët e zhvendosura nuk llogariten si anulime.`,
        en: `Classes with status "cancelled" dated in the period (${occ.length} of ${total} planned classes). Moved classes are not counted as cancellations.`,
      },
      columns: [
        { key: 'date', label: { sq: 'Data', en: 'Date' }, type: 'date' },
        { key: 'group', label: { sq: 'Grupi', en: 'Group' }, type: 'text' },
        { key: 'teacher', label: { sq: 'Mësuesi', en: 'Teacher' }, type: 'text' },
        { key: 'reason', label: { sq: 'Arsyeja', en: 'Reason' }, type: 'text' },
      ],
      rows: occ.map(({ id: _id, ...r }) => r),
      totals: { cancelled: occ.length, planned: total },
      sources: occ.slice(0, SRC_LIMIT).map((o) => ({ type: 'occurrence', id: o.id, label: `${o.date} · ${o.group}`, link: '/app/schedule' })),
      sourceCount: occ.length,
    };
  },
};

const roomAvailability: ToolDef<any> = {
  name: 'room_availability',
  permission: 'schedule.read',
  description: 'Rooms that are free (no class that is not cancelled) on a date between two local times, optionally on one campus.',
  input: z.object({ date: isoDate, start: hhmm, end: hhmm, campusId: z.string().uuid().optional() }).refine((v) => v.start < v.end, 'end must be after start'),
  jsonSchema: { type: 'object', required: ['date', 'start', 'end'], properties: { date: { type: 'string', description: 'YYYY-MM-DD' }, start: { type: 'string', description: 'HH:MM local' }, end: { type: 'string', description: 'HH:MM local' }, campusId: { type: 'string' } }, additionalProperties: false },
  async run(db, input) {
    const rooms = await many(
      db,
      `SELECT r.id, r.name, r.capacity, c.name AS campus,
              (SELECT string_agg(g.name || ' ' || to_char(o.starts_at AT TIME ZONE c.timezone, 'HH24:MI') || '–' || to_char(o.ends_at AT TIME ZONE c.timezone, 'HH24:MI'), ', ' ORDER BY o.starts_at)
               FROM occurrences o JOIN groups g ON g.id = o.group_id
               WHERE o.room_id = r.id AND o.status <> 'cancelled'
                 AND tstzrange(o.starts_at, o.ends_at) && tstzrange(($1::date + $2::time) AT TIME ZONE c.timezone, ($1::date + $3::time) AT TIME ZONE c.timezone)) AS busy
       FROM rooms r JOIN campuses c ON c.id = r.campus_id WHERE ($4::uuid IS NULL OR r.campus_id = $4) ORDER BY c.name, r.name`,
      [input.date, input.start, input.end, input.campusId ?? null],
    );
    const free = rooms.filter((r) => !r.busy);
    return {
      range: range(input.date, input.date),
      method: {
        sq: `Një sallë është e lirë nëse nuk ka asnjë orë të paanuluar që mbivendoset me ${input.start}–${input.end} (ora lokale e kampusit) më ${input.date}. Mbyllja e kampusit dhe eventet nuk kontrollohen këtu.`,
        en: `A room is free if no non-cancelled class overlaps ${input.start}–${input.end} (campus local time) on ${input.date}. Campus closures and events are not checked here.`,
      },
      columns: [
        { key: 'room', label: { sq: 'Salla', en: 'Room' }, type: 'text' },
        { key: 'campus', label: { sq: 'Kampusi', en: 'Campus' }, type: 'text' },
        { key: 'capacity', label: { sq: 'Kapaciteti', en: 'Capacity' }, type: 'int' },
        { key: 'status', label: { sq: 'Gjendja', en: 'Status' }, type: 'text' },
      ],
      rows: rooms.map((r) => ({ room: r.name, campus: r.campus, capacity: r.capacity, status: r.busy ? `busy: ${r.busy}` : 'free' })),
      totals: { free: free.length, rooms: rooms.length },
      sources: rooms.map((r) => ({ type: 'room', id: r.id, label: r.name, link: '/app/schedule' })),
      sourceCount: rooms.length,
    };
  },
};

const repeatedAbsences: ToolDef<any> = {
  name: 'repeated_absences',
  permission: 'students.read',
  description: 'Students with at least N teacher-confirmed absences (default 3) between two dates (default: last 30 days), for supportive follow-up.',
  input: z.object({ from: isoDate.optional(), to: isoDate.optional(), minAbsences: z.number().int().min(1).max(100).default(3) }),
  jsonSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, minAbsences: { type: 'integer', minimum: 1 } }, additionalProperties: false },
  async run(db, input, today) {
    const to = input.to ?? today;
    const from = input.from ?? addDays(to, -29);
    const rows = await many(
      db,
      `SELECT s.id, s.student_number AS "studentNumber", s.first_name || ' ' || s.last_name AS student,
              count(*) FILTER (WHERE a.status = 'absent')::int AS absences,
              count(*) FILTER (WHERE a.status = 'late')::int AS late, count(*)::int AS confirmed,
              to_char(max(o.local_date) FILTER (WHERE a.status = 'absent'), 'YYYY-MM-DD') AS "lastAbsence"
       FROM attendance_records a JOIN occurrences o ON o.id = a.occurrence_id JOIN students s ON s.id = a.student_id
       WHERE o.local_date BETWEEN $1::date AND $2::date GROUP BY s.id
       HAVING count(*) FILTER (WHERE a.status = 'absent') >= $3 ORDER BY absences DESC, student`,
      [from, to, input.minAbsences],
    );
    return {
      range: range(from, to),
      method: {
        sq: `Vetëm mungesat e konfirmuara nga mësuesi (orari nuk llogaritet si mungesë), të paktën ${input.minAbsences} në periudhë. Lista është për ndjekje mbështetëse, jo për ndëshkim apo renditje.`,
        en: `Teacher-confirmed absences only (a schedule never counts as an absence), at least ${input.minAbsences} in the period. The list is for supportive follow-up, not for sanctions or rankings.`,
      },
      columns: [
        { key: 'student', label: { sq: 'Studenti', en: 'Student' }, type: 'text' },
        { key: 'studentNumber', label: { sq: 'Nr.', en: 'No.' }, type: 'text' },
        { key: 'absences', label: { sq: 'Mungesa', en: 'Absences' }, type: 'int' },
        { key: 'late', label: { sq: 'Vonesa', en: 'Late' }, type: 'int' },
        { key: 'confirmed', label: { sq: 'Orë të konfirmuara', en: 'Confirmed classes' }, type: 'int' },
        { key: 'lastAbsence', label: { sq: 'Mungesa e fundit', en: 'Last absence' }, type: 'date' },
      ],
      rows: rows.map(({ id: _id, ...r }) => r),
      totals: { students: rows.length },
      sources: rows.slice(0, SRC_LIMIT).map((r) => ({ type: 'student', id: r.id, label: r.studentNumber, link: `/app/students/${r.id}` })),
      sourceCount: rows.length,
    };
  },
};

export const TOOLS: Record<AssistantTool, ToolDef<any>> = {
  ...(HR_TOOLS as unknown as Record<Exclude<AssistantTool, 'monthly_collections'>, ToolDef<any>>),
  monthly_collections: monthlyCollections,
  overdue_debts: overdueDebts,
  enrollment_trend: enrollmentTrend,
  cancellations,
  room_availability: roomAvailability,
  repeated_absences: repeatedAbsences,
};

/** Runs one tool for this person. Permission is checked here, never left to the planner or model. */
export async function runTool(db: Db, p: Principal, tool: AssistantTool, rawInput: unknown, today: string, now: Date = new Date()): Promise<AssistantResult> {
  const def = TOOLS[tool];
  const input = def.input.parse(rawInput ?? {});
  const denied = { tool, input, range: { from: null, to: today }, method: { sq: '', en: '' }, columns: [], rows: [], sources: [], sourceCount: 0, unavailable: 'no_permission' as const };
  if (!hasPermission(p, def.permission)) return denied;
  let r;
  try {
    r = await def.run(db, input, today, p, now);
  } catch (err) {
    // A tool may find that the record asked about is outside the person's access (e.g. someone else's leave).
    if ((err as { noPermission?: boolean }).noPermission || (err as { status?: number }).status === 403) return denied;
    throw err;
  }
  return { tool, input, ...r, sourceCount: r.sourceCount ?? r.sources.length };
}

export { iso };
