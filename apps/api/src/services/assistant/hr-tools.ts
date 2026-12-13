/**
 * HR questions for the read-only assistant (requirement 33): remaining leave, upcoming absences,
 * expiring contracts, overtime, teaching costs, coverage, and the staffing consequences of a
 * proposed leave. The assistant never decides personnel matters: every HR answer says that a
 * person decides, and the assistant has no tool that changes anything.
 */
import { z } from 'zod';
import { minutesToDays, type AssistantResult, type Permission } from '@edu/shared';
import { many, maybeOne, type Db } from '../../db';
import { hasPermission, type Principal } from '../../auth';
import { balances, candidateFacts } from '../hr';
import { pendingOvertime, reportFor } from '../staff-attendance';
import { addDays, monthStart } from './dates';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const HUMAN = {
  sq: ' Asistenti vetëm informon: vendimet për stafin (leje, orë shtesë, kontrata) i merr një person në ekranin përkatës.',
  en: ' The assistant only informs: staff decisions (leave, overtime, contracts) are made by a person on the relevant screen.',
};
const SRC_LIMIT = 50;
type Run = (db: Db, input: any, today: string, p: Principal, now: Date) => Promise<Omit<AssistantResult, 'tool' | 'input' | 'sourceCount'> & { sourceCount?: number }>;
export interface HrToolDef { name: string; permission: Permission; description: string; input: z.ZodTypeAny; jsonSchema: Record<string, unknown>; run: Run }

/** Finds a staff member by (part of) their name. Returns null when none or several match. */
async function findPerson(db: Db, name: string | undefined) {
  if (!name) return null;
  // Albanian names are declined ("Arbenit", "Vesës"): try each word, then shorter stems of it.
  const tries: string[] = [name.trim()];
  for (const w of name.trim().split(/\s+/)) for (let cut = 0; cut <= 3 && w.length - cut >= 3; cut++) tries.push(w.slice(0, w.length - cut));
  for (const t of [...new Set(tries)]) {
    const rows = await many(
      db,
      `SELECT DISTINCT u.id, u.full_name FROM users u JOIN memberships m ON m.user_id = u.id
       WHERE m.status = 'active' AND m.role IN ('org_admin','manager','teacher','finance') AND u.full_name ILIKE '%' || $1 || '%'`,
      [t],
    );
    if (rows.length === 1) return rows[0] as { id: string; full_name: string };
  }
  return null;
}

const leaveBalances: HrToolDef = {
  name: 'leave_balances',
  permission: 'leave.request',
  description: "Remaining leave this year per leave type. Without a person: the asker's own balance. Another person's balance needs HR access.",
  input: z.object({ person: z.string().max(80).optional() }),
  jsonSchema: { type: 'object', properties: { person: { type: 'string', description: 'Part of the staff member name' } }, additionalProperties: false },
  async run(db, input, today, p) {
    const person = input.person ? await findPerson(db, input.person) : null;
    if (input.person && !person) {
      return { range: { from: null, to: today }, method: { sq: `Nuk gjeta saktësisht një punonjës me emrin "${input.person}".`, en: `No single staff member matches "${input.person}".` }, columns: [], rows: [], sources: [] };
    }
    const userId = person?.id ?? p.userId;
    if (userId !== p.userId && !hasPermission(p, 'hr.read')) throw Object.assign(new Error('no_permission'), { noPermission: true });
    const list = await balances(db, p, userId, Number(today.slice(0, 4)), today);
    const name = person?.full_name ?? p.fullName;
    return {
      range: { from: `${today.slice(0, 4)}-01-01`, to: today },
      method: {
        sq: 'Nga libri i lejeve: e drejta + bartja + korrigjimet − e përdorura − e miratuara për më vonë; "pas kërkesave" zbret edhe kërkesat në pritje. Ditët llogariten mbi orarin e punonjësit.' + HUMAN.sq,
        en: 'From the leave ledger: entitlement + carry-over + adjustments − used − approved future; "after requests" also subtracts pending requests. Days follow the person\'s own schedule.' + HUMAN.en,
      },
      columns: [
        { key: 'person', label: { sq: 'Punonjësi', en: 'Staff member' }, type: 'text' },
        { key: 'type', label: { sq: 'Lloji', en: 'Type' }, type: 'text' },
        { key: 'available', label: { sq: 'Ditë në dispozicion', en: 'Days available' }, type: 'text' },
        { key: 'projected', label: { sq: 'Pas kërkesave', en: 'After requests' }, type: 'text' },
      ],
      rows: list.filter((b) => b.tracked).map((b) => ({
        person: name, type: b.name,
        available: String(minutesToDays(b.availableMinutes, b.dayMinutes)), projected: String(minutesToDays(b.projectedMinutes, b.dayMinutes)),
      })),
      totals: { days: list.find((b) => b.code === 'annual') ? minutesToDays(list.find((b) => b.code === 'annual')!.availableMinutes, list.find((b) => b.code === 'annual')!.dayMinutes) : 0 },
      sources: [{ type: 'staff', id: userId, label: name, link: userId === p.userId ? '/app/leave' : `/app/staff?user=${userId}` }],
    };
  },
};

const upcomingAbsences: HrToolDef = {
  name: 'upcoming_absences',
  permission: 'hr.read',
  description: 'Staff with approved or pending leave in the coming days (default 14). Medical leave types are shown only to people with medical access.',
  input: z.object({ days: z.number().int().min(1).max(120).default(14) }),
  jsonSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1 } }, additionalProperties: false },
  async run(db, input, today, p) {
    const to = addDays(today, input.days);
    const rows = await many(
      db,
      `SELECT lr.id, lr.number, u.full_name AS person, to_char(lr.start_date, 'YYYY-MM-DD') AS "from", to_char(lr.end_date, 'YYYY-MM-DD') AS "to",
              lr.status, lt.name_sq, lt.name_en, lt.medical, sp.department
       FROM leave_requests lr JOIN users u ON u.id = lr.user_id JOIN leave_types lt ON lt.id = lr.leave_type_id LEFT JOIN staff_profiles sp ON sp.user_id = lr.user_id
       WHERE lr.status IN ('approved','pending','info_requested') AND lr.start_date <= $2 AND lr.end_date >= $1 ORDER BY lr.start_date, u.full_name`,
      [today, to],
    );
    const med = hasPermission(p, 'hr.medical');
    const sq = p.locale !== 'en';
    return {
      range: { from: today, to },
      method: {
        sq: 'Kërkesat e miratuara dhe ato në pritje që prekin periudhën. Lloji mjekësor shfaqet vetëm për ata me qasje mjekësore; arsyet nuk shfaqen kurrë.' + HUMAN.sq,
        en: 'Approved and pending requests that touch the period. Medical types are shown only with medical access; reasons are never shown.' + HUMAN.en,
      },
      columns: [
        { key: 'person', label: { sq: 'Punonjësi', en: 'Staff member' }, type: 'text' },
        { key: 'department', label: { sq: 'Departamenti', en: 'Department' }, type: 'text' },
        { key: 'from', label: { sq: 'Nga', en: 'From' }, type: 'date' },
        { key: 'to', label: { sq: 'Deri', en: 'To' }, type: 'date' },
        { key: 'type', label: { sq: 'Lloji', en: 'Type' }, type: 'text' },
        { key: 'status', label: { sq: 'Gjendja', en: 'Status' }, type: 'text' },
      ],
      rows: rows.map((r) => ({
        person: r.person, department: r.department, from: r.from, to: r.to,
        type: r.medical && !med ? (sq ? 'Leje' : 'Leave') : sq ? r.name_sq : r.name_en, status: r.status,
      })),
      totals: { people: new Set(rows.map((r) => r.person)).size, requests: rows.length },
      sources: rows.slice(0, SRC_LIMIT).map((r) => ({ type: 'leave_request', id: r.id, label: r.number, link: '/app/leave' })),
      sourceCount: rows.length,
    };
  },
};

const expiringContracts: HrToolDef = {
  name: 'expiring_contracts',
  permission: 'hr.read',
  description: 'Contracts, probation periods and certificates ending in the coming days (default 60).',
  input: z.object({ days: z.number().int().min(1).max(365).default(60) }),
  jsonSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1 } }, additionalProperties: false },
  async run(db, input, today) {
    const to = addDays(today, input.days);
    const rows = await many(
      db,
      `SELECT sp.user_id AS id, u.full_name AS person, 'contract' AS kind, to_char(sp.contract_end, 'YYYY-MM-DD') AS date FROM staff_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.contract_end BETWEEN $1 AND $2
       UNION ALL SELECT sp.user_id, u.full_name, 'probation', to_char(sp.probation_end, 'YYYY-MM-DD') FROM staff_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.probation_end BETWEEN $1 AND $2
       UNION ALL SELECT r.user_id, u.full_name, 'credential: ' || r.title, to_char(r.valid_until, 'YYYY-MM-DD') FROM staff_records r JOIN users u ON u.id = r.user_id WHERE r.kind = 'credential' AND r.valid_until BETWEEN $1 AND $2
       ORDER BY 4`,
      [today, to],
    );
    return {
      range: { from: today, to },
      method: { sq: 'Datat e mbarimit në profilet e stafit (kontrata, periudha provuese) dhe afatet e certifikatave.' + HUMAN.sq, en: 'End dates on staff profiles (contract, probation) and certificate expiry dates.' + HUMAN.en },
      columns: [
        { key: 'person', label: { sq: 'Punonjësi', en: 'Staff member' }, type: 'text' },
        { key: 'kind', label: { sq: 'Çfarë', en: 'What' }, type: 'text' },
        { key: 'date', label: { sq: 'Data', en: 'Date' }, type: 'date' },
      ],
      rows: rows.map(({ id: _id, ...r }) => r),
      totals: { items: rows.length },
      sources: rows.slice(0, SRC_LIMIT).map((r) => ({ type: 'staff', id: r.id, label: r.person, link: `/app/staff?user=${r.id}` })),
      sourceCount: rows.length,
    };
  },
};

const overtime: HrToolDef = {
  name: 'staff_overtime',
  permission: 'hr.read',
  description: 'Shift overtime per staff member in a period (default this month): total, approved and waiting for a decision. Teaching inside a shift is not counted as overtime.',
  input: z.object({ from: isoDate.optional(), to: isoDate.optional() }),
  jsonSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, additionalProperties: false },
  async run(db, input, today, p, now) {
    const to = input.to ?? today;
    const from = input.from ?? monthStart(to);
    const people = await many(db, `SELECT sp.user_id, u.full_name FROM staff_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.tracks_shifts ORDER BY u.full_name`);
    const pending = await pendingOvertime(db, p, from, to, now);
    const rows = [];
    for (const x of people) {
      const r = await reportFor(db, p.orgId, x.user_id, from, to, now);
      if (r.totals.overtimeMinutes === 0) continue;
      rows.push({
        id: x.user_id, person: x.full_name, overtime: Math.round(r.totals.overtimeMinutes), approved: r.totals.approvedOvertimeMinutes,
        waiting: pending.filter((o) => o.userId === x.user_id).reduce((a, o) => a + o.overtimeMinutes, 0),
      });
    }
    return {
      range: { from, to },
      method: {
        sq: 'Minutat e turnit mbi orarin e kontratës për ditët e mbyllura; mësimi brenda turnit hiqet (paguhet si mësim). "Në pritje" janë ditët pa vendim.' + HUMAN.sq,
        en: 'Shift minutes above the contracted time on closed days; teaching inside a shift is removed (it is paid as teaching). "Waiting" are days without a decision.' + HUMAN.en,
      },
      columns: [
        { key: 'person', label: { sq: 'Punonjësi', en: 'Staff member' }, type: 'text' },
        { key: 'overtime', label: { sq: 'Minuta shtesë', en: 'Overtime minutes' }, type: 'int' },
        { key: 'approved', label: { sq: 'Të miratuara', en: 'Approved' }, type: 'int' },
        { key: 'waiting', label: { sq: 'Në pritje', en: 'Waiting' }, type: 'int' },
      ],
      rows: rows.map(({ id: _id, ...r }) => r),
      totals: { minutes: rows.reduce((a, r) => a + r.overtime, 0), waiting: rows.reduce((a, r) => a + r.waiting, 0) },
      sources: rows.map((r) => ({ type: 'staff', id: r.id, label: r.person, link: '/app/staff-attendance' })),
    };
  },
};

const teachingCosts: HrToolDef = {
  name: 'teaching_costs',
  permission: 'compensation.read_all',
  description: 'Approved teaching pay (gross) per statement month and teacher in a period (default last 3 months).',
  input: z.object({ from: isoDate.optional(), to: isoDate.optional() }),
  jsonSchema: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' } }, additionalProperties: false },
  async run(db, input, today) {
    const to = input.to ?? today;
    const from = input.from ?? monthStart(to, 2);
    const rows = await many(
      db,
      `SELECT to_char(te.pay_month, 'YYYY-MM') AS month, t.id, t.display_name AS teacher, sum(te.payable_minutes)::int AS minutes, sum(te.amount_cents)::bigint AS gross, count(*)::int AS classes
       FROM teaching_earnings te JOIN teachers t ON t.id = te.teacher_id
       WHERE te.pay_month BETWEEN date_trunc('month', $1::date) AND $2::date GROUP BY 1, t.id ORDER BY 1, 3`,
      [from, to],
    );
    return {
      range: { from, to },
      method: { sq: 'Fitimet e miratuara sipas muajit të pasqyrës, bruto (pa tatime e kontribute, që platforma nuk i llogarit).', en: 'Approved earnings by statement month, gross (taxes and contributions are not calculated by the platform).' },
      columns: [
        { key: 'month', label: { sq: 'Muaji', en: 'Month' }, type: 'month' },
        { key: 'teacher', label: { sq: 'Mësuesi', en: 'Teacher' }, type: 'text' },
        { key: 'classes', label: { sq: 'Orë', en: 'Classes' }, type: 'int' },
        { key: 'minutes', label: { sq: 'Minuta', en: 'Minutes' }, type: 'int' },
        { key: 'gross', label: { sq: 'Bruto', en: 'Gross' }, type: 'money' },
      ],
      rows: rows.map((r) => ({ month: r.month, teacher: r.teacher, classes: r.classes, minutes: r.minutes, gross: Number(r.gross) })),
      totals: { gross: rows.reduce((a, r) => a + Number(r.gross), 0) },
      sources: [...new Map(rows.map((r) => [r.month, r])).values()].map((r) => ({ type: 'pay_period', id: r.month, label: r.month, link: `/app/payroll?month=${r.month}` })),
    };
  },
};

const coverage: HrToolDef = {
  name: 'coverage',
  permission: 'substitution.manage',
  description: 'Classes in the coming days (default 14) whose teacher is away: covered, offered, or still without cover.',
  input: z.object({ days: z.number().int().min(1).max(60).default(14) }),
  jsonSchema: { type: 'object', properties: { days: { type: 'integer', minimum: 1 } }, additionalProperties: false },
  async run(db, input, today) {
    const to = addDays(today, input.days);
    const rows = await many(
      db,
      `SELECT s.id, to_char(o.local_date, 'YYYY-MM-DD') AS date, g.name AS "group", ot.display_name AS teacher, s.status, st.display_name AS substitute
       FROM substitutions s JOIN occurrences o ON o.id = s.occurrence_id JOIN groups g ON g.id = o.group_id JOIN teachers ot ON ot.id = s.original_teacher_id
       LEFT JOIN teachers st ON st.id = s.substitute_teacher_id
       WHERE s.status NOT IN ('withdrawn','declined') AND o.local_date BETWEEN $1 AND $2 ORDER BY o.starts_at`,
      [today, to],
    );
    return {
      range: { from: today, to },
      method: { sq: 'Rastet e zëvendësimit për orët e planifikuara; "pa mbulim" janë rastet e hapura ose të shënuara pa zëvendësues.' + HUMAN.sq, en: 'Substitution cases for scheduled classes; "without cover" are open cases or those marked uncovered.' + HUMAN.en },
      columns: [
        { key: 'date', label: { sq: 'Data', en: 'Date' }, type: 'date' },
        { key: 'group', label: { sq: 'Grupi', en: 'Group' }, type: 'text' },
        { key: 'teacher', label: { sq: 'Mësuesi', en: 'Teacher' }, type: 'text' },
        { key: 'status', label: { sq: 'Gjendja', en: 'Status' }, type: 'text' },
        { key: 'substitute', label: { sq: 'Zëvendësuesi', en: 'Substitute' }, type: 'text' },
      ],
      rows: rows.map(({ id: _id, ...r }) => r),
      totals: { classes: rows.length, covered: rows.filter((r) => r.status === 'confirmed').length, uncovered: rows.filter((r) => ['open', 'uncovered'].includes(r.status)).length },
      sources: rows.slice(0, SRC_LIMIT).map((r) => ({ type: 'substitution', id: r.id, label: `${r.date} ${r.group}`, link: '/app/substitutions' })),
      sourceCount: rows.length,
    };
  },
};

const leaveImpact: HrToolDef = {
  name: 'leave_impact',
  permission: 'hr.read',
  description: 'Staffing consequences if a named staff member took leave between two dates: their classes, groups, students, available qualified substitutes, and colleagues already away. A forecast only; a person decides.',
  input: z.object({ person: z.string().max(80), from: isoDate, to: isoDate }),
  jsonSchema: { type: 'object', properties: { person: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } }, required: ['person', 'from', 'to'], additionalProperties: false },
  async run(db, input, today) {
    const person = await findPerson(db, input.person);
    const base = { range: { from: input.from, to: input.to } };
    if (!person) return { ...base, method: { sq: `Nuk gjeta saktësisht një punonjës me emrin "${input.person}".`, en: `No single staff member matches "${input.person}".` }, columns: [], rows: [], sources: [] };
    const teacher = await maybeOne(db, `SELECT id FROM teachers WHERE user_id = $1`, [person.id]);
    const classes = teacher ? await many(
      db,
      `SELECT o.id, to_char(o.local_date, 'YYYY-MM-DD') AS date, g.name AS "group", g.id AS group_id,
              (SELECT count(*) FROM enrollments e WHERE e.group_id = g.id AND e.status = 'active')::int AS students
       FROM occurrences o JOIN groups g ON g.id = o.group_id WHERE o.teacher_id = $1 AND o.status = 'scheduled' AND o.local_date BETWEEN $2 AND $3 ORDER BY o.starts_at`,
      [teacher.id, input.from, input.to],
    ) : [];
    const rows = [];
    for (const c of classes) {
      const cands = (await candidateFacts(db, c.id, teacher!.id)).filter((x) => x.qualified);
      rows.push({ date: c.date, group: c.group, students: c.students, substitutes: cands.length, best: cands[0]?.name ?? '' });
    }
    const dept = await maybeOne(db, `SELECT department FROM staff_profiles WHERE user_id = $1`, [person.id]);
    const away = await many(
      db,
      `SELECT DISTINCT u.full_name FROM leave_requests lr JOIN users u ON u.id = lr.user_id LEFT JOIN staff_profiles sp ON sp.user_id = lr.user_id
       WHERE lr.user_id <> $1 AND lr.status IN ('approved','pending','info_requested') AND lr.start_date <= $3 AND lr.end_date >= $2
         AND sp.department IS NOT DISTINCT FROM $4`,
      [person.id, input.from, input.to, dept?.department ?? null],
    );
    const noCover = rows.filter((r) => r.substitutes === 0).length;
    return {
      ...base,
      method: {
        sq: `Parashikim për ${person.full_name}: orët e planifikuara në periudhë, studentët aktivë në grup dhe mësuesit e kualifikuar pa përplasje orari ose leje. Kolegë nga i njëjti departament që mungojnë njëkohësisht: ${away.map((a) => a.full_name).join(', ') || 'asnjë'}.` + HUMAN.sq,
        en: `Forecast for ${person.full_name}: scheduled classes in the period, active students in each group, and qualified teachers with no clash or leave. Same-department colleagues away at the same time: ${away.map((a) => a.full_name).join(', ') || 'none'}.` + HUMAN.en,
      },
      columns: [
        { key: 'date', label: { sq: 'Data', en: 'Date' }, type: 'date' },
        { key: 'group', label: { sq: 'Grupi', en: 'Group' }, type: 'text' },
        { key: 'students', label: { sq: 'Studentë', en: 'Students' }, type: 'int' },
        { key: 'substitutes', label: { sq: 'Zëvendësues të mundshëm', en: 'Possible substitutes' }, type: 'int' },
        { key: 'best', label: { sq: 'I pari në listë', en: 'First in list' }, type: 'text' },
      ],
      rows,
      totals: { classes: rows.length, groups: new Set(rows.map((r) => r.group)).size, students: [...new Map(classes.map((c) => [c.group_id, c.students])).values()].reduce((a, b) => a + b, 0), withoutCover: noCover, colleaguesAway: away.length },
      sources: [{ type: 'staff', id: person.id, label: person.full_name, link: `/app/staff?user=${person.id}` }],
    };
  },
};

export const HR_TOOLS: Record<string, HrToolDef> = {
  leave_balances: leaveBalances,
  upcoming_absences: upcomingAbsences,
  expiring_contracts: expiringContracts,
  staff_overtime: overtime,
  teaching_costs: teachingCosts,
  coverage,
  leave_impact: leaveImpact,
};
