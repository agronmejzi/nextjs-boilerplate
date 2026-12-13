/**
 * Group formation (requirement 37): the waitlist, cohort proposals, staff edits and approval. Proposing and
 * editing need admissions.manage; approval creates groups and enrollments, so it also needs groups.write (and
 * enrollments.write when a waitlisted person is already a student). Nothing is created before approval.
 */
import {
  proposeCohorts, unmetPreferences, ageOn,
  type Applicant, type Cohort, type ProposeCohortsInputT, type ProposalView, type Waitlisted, type WaitlistEntryInputT, type WaitlistRow,
} from '@edu/shared';
import type { z } from 'zod';
import type * as S from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { audit } from './audit';
import { enrollStudent } from './students';

const ENTRY_COLS = `w.id, w.program_id AS "programId", p.name AS "programName", w.campus_id AS "campusId", c.name AS "campusName", w.level,
  w.first_name AS "firstName", w.last_name AS "lastName", to_char(w.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth", w.email, w.phone,
  w.availability, w.together_with_id AS "togetherWithId", w.notes, w.student_id AS "studentId", w.lead_id AS "leadId", w.status,
  w.group_id AS "groupId", w.source, w.created_at AS "createdAt"`;
const ENTRY_FROM = `waitlist_entries w JOIN programs p ON p.id = w.program_id LEFT JOIN campuses c ON c.id = w.campus_id`;

function withAge(rows: Omit<WaitlistRow, 'age'>[], day: string): WaitlistRow[] {
  return rows.map((r) => ({ ...r, age: r.dateOfBirth ? ageOn(r.dateOfBirth, day) : null }));
}

export async function listWaitlist(db: Db, q: { programId?: string; status?: string }, today: string) {
  const rows = await many<Omit<WaitlistRow, 'age'>>(db,
    `SELECT ${ENTRY_COLS} FROM ${ENTRY_FROM}
     WHERE ($1::uuid IS NULL OR w.program_id = $1) AND ($2::text IS NULL OR w.status = $2)
     ORDER BY w.created_at, w.last_name`, [q.programId ?? null, q.status ?? null]);
  return withAge(rows, today);
}

async function checkRefs(db: Db, input: Partial<WaitlistEntryInputT>, selfId?: string) {
  if (input.togetherWithId) {
    if (input.togetherWithId === selfId) throw badRequest('together_with_self', 'An applicant cannot be paired with themselves');
    if (!(await maybeOne(db, `SELECT 1 FROM waitlist_entries WHERE id = $1`, [input.togetherWithId]))) throw notFound('Waitlist entry');
  }
}

export async function addEntry(db: Db, p: Principal, input: WaitlistEntryInputT, now: Date) {
  await checkRefs(db, input);
  if (input.studentId) {
    const dup = await maybeOne(db, `SELECT id FROM waitlist_entries WHERE student_id = $1 AND program_id = $2 AND status IN ('waiting','proposed')`, [input.studentId, input.programId]);
    if (dup) throw conflict('already_waiting', 'The student is already on the waitlist for this program');
  }
  const source = input.studentId ? 'student' : input.leadId ? 'lead' : 'manual';
  const row = await one<{ id: string }>(db,
    `INSERT INTO waitlist_entries (org_id, program_id, campus_id, level, first_name, last_name, date_of_birth, email, phone, availability,
       together_with_id, notes, student_id, lead_id, source, created_by, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$17) RETURNING id`,
    [p.orgId, input.programId, input.campusId, input.level, input.firstName, input.lastName, input.dateOfBirth, input.email, input.phone,
      JSON.stringify(input.availability), input.togetherWithId, input.notes, input.studentId, input.leadId, source, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'waitlist.added', 'waitlist_entry', row.id, { programId: input.programId, source });
  return row;
}

export async function updateEntry(db: Db, p: Principal, id: string, input: z.infer<typeof S.WaitlistEntryPatch>, now: Date) {
  const cur = await maybeOne(db, `SELECT status FROM waitlist_entries WHERE id = $1 FOR UPDATE`, [id]);
  if (!cur) throw notFound('Waitlist entry');
  if (cur.status === 'placed') throw conflict('already_placed', 'The applicant is already placed in a group');
  await checkRefs(db, input, id);
  const map: [keyof typeof input, string, (v: unknown) => unknown][] = [
    ['programId', 'program_id', (v) => v], ['campusId', 'campus_id', (v) => v], ['level', 'level', (v) => v],
    ['firstName', 'first_name', (v) => v], ['lastName', 'last_name', (v) => v], ['dateOfBirth', 'date_of_birth', (v) => v],
    ['email', 'email', (v) => v], ['phone', 'phone', (v) => v], ['availability', 'availability', (v) => JSON.stringify(v)],
    ['togetherWithId', 'together_with_id', (v) => v], ['notes', 'notes', (v) => v], ['status', 'status', (v) => v],
  ];
  const sets: string[] = []; const vals: unknown[] = [id];
  for (const [k, col, f] of map) if (input[k] !== undefined) { vals.push(f(input[k])); sets.push(`${col} = $${vals.length}`); }
  vals.push(now); sets.push(`updated_at = $${vals.length}`);
  await db.query(`UPDATE waitlist_entries SET ${sets.join(', ')} WHERE id = $1`, vals);
  await audit(db, p.orgId, p.userId, 'waitlist.updated', 'waitlist_entry', id, input);
  return { ok: true };
}

async function applicantsFor(db: Db, ids: string[] | null, programId: string, campusIds: string[], startDate: string) {
  const rows = await many(db,
    `SELECT w.*, to_char(w.date_of_birth, 'YYYY-MM-DD') AS dob FROM waitlist_entries w
     WHERE ${ids ? 'w.id = ANY($1::uuid[])' : `w.program_id = $1 AND w.status = 'waiting' AND ($2::uuid[] = '{}' OR w.campus_id IS NULL OR w.campus_id = ANY($2))`}
     ORDER BY w.created_at, w.id`, ids ? [ids] : [programId, campusIds]);
  return rows.map((r, i): Applicant & { studentId: string | null } => ({
    id: r.id, name: `${r.first_name} ${r.last_name}`, campusId: r.campus_id, level: r.level,
    age: r.dob ? ageOn(r.dob, startDate) : null, availability: r.availability, togetherWith: r.together_with_id, priority: i,
    studentId: r.student_id,
  }));
}

export async function propose(db: Db, p: Principal, input: ProposeCohortsInputT, now: Date) {
  const list = await applicantsFor(db, null, input.programId, input.campusIds, input.startDate);
  if (!list.length) throw conflict('no_applicants', 'Nobody is waiting for this program');
  const campuses = await many(db, `SELECT id FROM campuses ORDER BY name`);
  const result = proposeCohorts(list, {
    capacity: input.capacity, maxCohorts: input.maxCohorts, minSize: input.minSize, ageBands: input.ageBands, slots: input.slots,
    defaultCampusId: input.campusIds[0] ?? campuses[0]?.id ?? null,
  });
  const row = await one<{ id: string }>(db,
    `INSERT INTO cohort_proposals (org_id, program_id, params, cohorts, waitlisted, entry_ids, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [p.orgId, input.programId, JSON.stringify(input), JSON.stringify(result.cohorts), JSON.stringify(result.waitlisted), list.map((a) => a.id), p.userId, now]);
  await db.query(`UPDATE waitlist_entries SET status = 'proposed', proposal_id = $2, updated_at = $3 WHERE id = ANY($1::uuid[])`,
    [result.cohorts.flatMap((c) => c.members), row.id, now]);
  await audit(db, p.orgId, p.userId, 'cohorts.proposed', 'cohort_proposal', row.id,
    { programId: input.programId, sizes: result.cohorts.map((c) => c.members.length), waitlisted: result.waitlisted.length });
  return row;
}

export async function listProposals(db: Db) {
  return many(db,
    `SELECT x.id, x.status, p.name AS "programName", x.created_at AS "createdAt", u.full_name AS "createdBy",
            (SELECT array_agg(jsonb_array_length(c->'members')) FROM jsonb_array_elements(x.cohorts) c) AS sizes,
            jsonb_array_length(x.waitlisted) AS waitlisted
     FROM cohort_proposals x JOIN programs p ON p.id = x.program_id JOIN users u ON u.id = x.created_by
     ORDER BY x.created_at DESC LIMIT 50`);
}

const cohortName = (prefix: string, i: number) => `${prefix} ${String.fromCharCode(65 + (i % 26))}${i >= 26 ? Math.floor(i / 26) : ''}`;

export async function getProposal(db: Db, id: string): Promise<ProposalView> {
  const x = await maybeOne(db,
    `SELECT x.*, p.name AS program_name, u.full_name AS created_by_name, r.full_name AS reviewed_by_name
     FROM cohort_proposals x JOIN programs p ON p.id = x.program_id JOIN users u ON u.id = x.created_by LEFT JOIN users r ON r.id = x.reviewed_by
     WHERE x.id = $1`, [id]);
  if (!x) throw notFound('Proposal');
  const params = x.params as ProposeCohortsInputT;
  const list = await applicantsFor(db, x.entry_ids, x.program_id, [], params.startDate);
  const byId = new Map(list.map((a) => [a.id, a]));
  const campuses = new Map((await many(db, `SELECT id, name FROM campuses`)).map((c) => [c.id as string, c.name as string]));
  const cohorts = x.cohorts as Cohort[];
  return {
    id: x.id, status: x.status, programId: x.program_id, programName: x.program_name, params,
    cohorts: cohorts.map((c, i) => ({ ...c, name: cohortName(params.namePrefix, i), campusName: campuses.get(c.campusId) ?? '', groupId: x.group_ids?.[i] ?? null })),
    waitlisted: x.waitlisted, unmet: unmetPreferences(cohorts, byId),
    applicants: Object.fromEntries(list.map((a) => [a.id, { name: a.name, age: a.age, level: a.level, studentId: a.studentId, availability: a.availability }])),
    createdBy: x.created_by_name, createdAt: x.created_at, reviewedBy: x.reviewed_by_name, reviewedAt: x.reviewed_at,
  };
}

export async function moveApplicant(db: Db, p: Principal, id: string, input: z.infer<typeof S.MoveApplicantInput>, now: Date) {
  const x = await maybeOne(db, `SELECT status, cohorts, waitlisted, entry_ids FROM cohort_proposals WHERE id = $1 FOR UPDATE`, [id]);
  if (!x) throw notFound('Proposal');
  if (x.status !== 'draft') throw conflict('not_draft', 'Only a draft proposal can be changed');
  if (!x.entry_ids.includes(input.applicantId)) throw notFound('Applicant in this proposal');
  const cohorts = x.cohorts as Cohort[];
  let waitlisted = x.waitlisted as Waitlisted[];
  if (input.cohort !== null) {
    const target = cohorts[input.cohort];
    if (!target) throw badRequest('unknown_cohort', 'No such cohort');
    if (target.members.includes(input.applicantId)) return { ok: true };
    if (target.members.length >= target.capacity) throw conflict('cohort_full', `The cohort is full (${target.members.length}/${target.capacity})`);
  }
  for (const c of cohorts) c.members = c.members.filter((m) => m !== input.applicantId);
  waitlisted = waitlisted.filter((w) => w.applicantId !== input.applicantId);
  if (input.cohort === null) waitlisted.push({ applicantId: input.applicantId, reason: 'manual' });
  else cohorts[input.cohort]!.members.push(input.applicantId);
  await db.query(`UPDATE cohort_proposals SET cohorts = $2, waitlisted = $3, edits = edits + 1 WHERE id = $1`, [id, JSON.stringify(cohorts), JSON.stringify(waitlisted)]);
  await db.query(`UPDATE waitlist_entries SET status = $2, proposal_id = $3, updated_at = $4 WHERE id = $1`,
    [input.applicantId, input.cohort === null ? 'waiting' : 'proposed', input.cohort === null ? null : id, now]);
  await audit(db, p.orgId, p.userId, 'cohorts.edited', 'cohort_proposal', id, input);
  return { ok: true };
}

/**
 * Staff review: creates one group per non-empty cohort (capacity, fee, preferred window from the slot so the
 * timetable generator can use it), enrolls waitlisted people who are already students, and marks the others as
 * placed so admissions can finish their enrollment. Refused if anyone in the proposal changed since.
 */
export async function approve(db: Db, p: Principal, id: string, input: z.infer<typeof S.ApproveProposalInput>, now: Date, today: string) {
  const x = await maybeOne(db, `SELECT * FROM cohort_proposals WHERE id = $1 FOR UPDATE`, [id]);
  if (!x) throw notFound('Proposal');
  if (x.status !== 'draft') throw conflict('not_draft', 'The proposal was already reviewed');
  const params = x.params as ProposeCohortsInputT;
  const cohorts = (x.cohorts as Cohort[]);
  const members = cohorts.flatMap((c) => c.members);
  const entries = await many(db, `SELECT id, status, proposal_id, student_id, lead_id FROM waitlist_entries WHERE id = ANY($1::uuid[]) FOR UPDATE`, [members]);
  const stale = entries.filter((e) => e.status !== 'proposed' || e.proposal_id !== id);
  if (stale.length || entries.length !== members.length) throw conflict('stale_proposal', 'Some applicants changed since the proposal was made. Generate a new proposal.');
  const students = entries.filter((e) => e.student_id);
  if (students.length && !hasPermission(p, 'enrollments.write')) throw forbidden('Enrolling existing students needs enrollments.write');
  const byId = new Map(entries.map((e) => [e.id as string, e]));
  const groupIds: (string | null)[] = [];
  let enrolled = 0;
  for (const [i, c] of cohorts.entries()) {
    if (!c.members.length) { groupIds.push(null); continue; }
    const name = input.names?.[i] ?? cohortName(params.namePrefix, i);
    const g = await one<{ id: string }>(db,
      `INSERT INTO groups (org_id, program_id, campus_id, name, capacity, fee_cents, preferred_windows) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
      [p.orgId, x.program_id, c.campusId, name, c.capacity, params.feeCents,
        JSON.stringify(c.slot ? [{ weekday: c.slot.weekday, from: c.slot.start, to: c.slot.end }] : [])]);
    groupIds.push(g.id);
    for (const m of c.members) {
      const e = byId.get(m)!;
      if (e.student_id) {
        await enrollStudent(db, p, e.student_id, { groupId: g.id, startDate: params.startDate, installments: 1 }, today);
        enrolled++;
      }
      if (e.lead_id) await db.query(`UPDATE leads SET stage = 'applied', updated_at = $2 WHERE id = $1 AND stage IN ('new','contacted','appointment')`, [e.lead_id, now]);
    }
    await db.query(`UPDATE waitlist_entries SET status = 'placed', group_id = $2, updated_at = $3 WHERE id = ANY($1::uuid[])`, [c.members, g.id, now]);
  }
  await db.query(`UPDATE cohort_proposals SET status = 'approved', reviewed_by = $2, reviewed_at = $3, group_ids = $4 WHERE id = $1`, [id, p.userId, now, groupIds]);
  await audit(db, p.orgId, p.userId, 'cohorts.approved', 'cohort_proposal', id, { groupIds, enrolled });
  return { groupIds: groupIds.filter(Boolean), enrolled };
}

export async function discard(db: Db, p: Principal, id: string, now: Date) {
  const x = await maybeOne(db, `SELECT status FROM cohort_proposals WHERE id = $1 FOR UPDATE`, [id]);
  if (!x) throw notFound('Proposal');
  if (x.status !== 'draft') throw conflict('not_draft', 'The proposal was already reviewed');
  await db.query(`UPDATE cohort_proposals SET status = 'discarded', reviewed_by = $2, reviewed_at = $3 WHERE id = $1`, [id, p.userId, now]);
  await db.query(`UPDATE waitlist_entries SET status = 'waiting', proposal_id = NULL, updated_at = $2 WHERE proposal_id = $1 AND status = 'proposed'`, [id, now]);
  await audit(db, p.orgId, p.userId, 'cohorts.discarded', 'cohort_proposal', id, {});
  return { ok: true };
}

/** Programs and campuses (with their rooms) for the group formation screen. */
export async function formationOptions(db: Db) {
  return {
    programs: await many(db, `SELECT id, name FROM programs ORDER BY name`),
    campuses: await many(db,
      `SELECT c.id, c.name, count(r.id)::int AS rooms, coalesce(min(r.capacity), 0)::int AS "smallestRoom"
       FROM campuses c LEFT JOIN rooms r ON r.campus_id = c.id GROUP BY c.id ORDER BY c.name`),
  };
}
