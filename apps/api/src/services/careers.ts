/**
 * Career center (requirement 45).
 * - Staff (careers.manage) verify employers, oversee vacancies and applications, and report placements.
 * - Employers (role 'employer', limited to /v1/careers/employer) manage their own vacancies and read only the snapshots
 *   that students chose to send them. There is no endpoint that lets an employer search or list students.
 * - Students build a career profile, see vacancies with a skills match, and choose which certificates to share.
 * - Applications of students under 18 wait for a guardian's consent; until then the employer sees nothing.
 */

import * as S from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import type { Principal } from '../auth';
import { conflict, forbidden, notFound } from '../errors';
import { audit, enqueue } from './audit';
import { inviteIfNoPassword } from './invitations';
import { verifyUrl } from './certificates';
import { localDateIn } from './staff-attendance';

const TZ = 'Europe/Belgrade';
const today = (now: Date) => localDateIn(now, TZ);

// ------------------------------------------------------------------ staff: employers
export async function listEmployers(db: Db) {
  return many(db, `SELECT e.id, e.name, e.registration_no AS "registrationNo", e.sector, e.website, e.description, e.status,
      e.verification_note AS "verificationNote", e.verified_at AS "verifiedAt", e.suspended_reason AS "suspendedReason",
      (SELECT string_agg(u.full_name || ' <' || u.email || '>', ', ') FROM career_employer_users eu JOIN users u ON u.id = eu.user_id WHERE eu.employer_id = e.id) AS contacts,
      (SELECT count(*)::int FROM career_vacancies v WHERE v.employer_id = e.id AND v.status = 'open') AS "openVacancies",
      (SELECT count(*)::int FROM career_placements pl WHERE pl.employer_id = e.id) AS placements
    FROM career_employers e ORDER BY e.status = 'pending' DESC, e.name`);
}

/** Registers an employer (pending) and its contact account. The contact is invited only once the employer is verified. */
export async function createEmployer(db: Db, p: Principal, input: ReturnType<typeof S.EmployerInput.parse>, now: Date) {
  if (await maybeOne(db, `SELECT 1 FROM career_employers WHERE registration_no = $1`, [input.registrationNo])) throw conflict('employer_exists', 'An employer with this registration number exists');
  const e = await one(db,
    `INSERT INTO career_employers (org_id, name, registration_no, sector, website, description, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
    [p.orgId, input.name, input.registrationNo, input.sector, input.website ?? null, input.description, p.userId, now]);
  const user = (await maybeOne(db, `SELECT id FROM users WHERE lower(email) = $1`, [input.contactEmail]))
    ?? await one(db, `INSERT INTO users (email, full_name) VALUES ($1, $2) RETURNING id`, [input.contactEmail, input.contactName]);
  // A school member (staff, guardian, student) cannot also be an employer contact: the roles would mix data access.
  if (await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND role <> 'employer'`, [user.id])) throw conflict('contact_is_member', 'This email already belongs to a school account');
  if (await maybeOne(db, `SELECT 1 FROM career_employer_users WHERE user_id = $1`, [user.id])) throw conflict('contact_in_use', 'This contact already represents another employer');
  await db.query(`INSERT INTO memberships (org_id, user_id, role, status) VALUES ($1, $2, 'employer', 'revoked') ON CONFLICT (org_id, user_id, role) DO NOTHING`, [p.orgId, user.id]);
  await db.query(`INSERT INTO career_employer_users (org_id, employer_id, user_id) VALUES ($1, $2, $3)`, [p.orgId, e.id, user.id]);
  await audit(db, p.orgId, p.userId, 'career.employer_created', 'career_employer', e.id, { name: input.name, registrationNo: input.registrationNo });
  return { id: e.id, status: 'pending' };
}

export async function verifyEmployer(db: Db, p: Principal, id: string, note: string, now: Date) {
  const e = await maybeOne(db, `UPDATE career_employers SET status = 'verified', verification_note = $2, verified_by = $3, verified_at = $4, suspended_reason = NULL
                                WHERE id = $1 AND status <> 'verified' RETURNING id`, [id, note, p.userId, now]);
  if (!e) throw conflict('not_pending', 'Employer not found or already verified');
  const users = await many(db, `SELECT user_id FROM career_employer_users WHERE employer_id = $1`, [id]);
  for (const u of users) {
    await db.query(`UPDATE memberships SET status = 'active' WHERE user_id = $1 AND role = 'employer'`, [u.user_id]);
    await inviteIfNoPassword(db, p.orgId, u.user_id, p.userId, now);
  }
  await audit(db, p.orgId, p.userId, 'career.employer_verified', 'career_employer', id, { note });
  return { ok: true };
}

/** Suspension closes open vacancies and blocks the employer's accounts; applications already received stay on record. */
export async function suspendEmployer(db: Db, p: Principal, id: string, reason: string) {
  const e = await maybeOne(db, `UPDATE career_employers SET status = 'suspended', suspended_reason = $2 WHERE id = $1 AND status <> 'suspended' RETURNING id`, [id, reason]);
  if (!e) throw conflict('already_suspended', 'Employer not found or already suspended');
  await db.query(`UPDATE career_vacancies SET status = 'closed', closed_reason = 'employer_suspended' WHERE employer_id = $1 AND status = 'open'`, [id]);
  await db.query(`UPDATE memberships SET status = 'revoked' WHERE role = 'employer' AND user_id IN (SELECT user_id FROM career_employer_users WHERE employer_id = $1)`, [id]);
  await db.query(`UPDATE auth_sessions SET revoked_at = now() WHERE revoked_at IS NULL AND user_id IN (SELECT user_id FROM career_employer_users WHERE employer_id = $1)
                  AND NOT EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = auth_sessions.user_id AND m.status = 'active')`, [id]);
  await audit(db, p.orgId, p.userId, 'career.employer_suspended', 'career_employer', id, { reason });
  return { ok: true };
}

// ------------------------------------------------------------------ vacancies
const VACANCY_COLS = `v.id, v.kind, v.title, v.description, v.location, v.skills, v.min_age AS "minAge", v.paid, v.hours_per_week AS "hoursPerWeek",
  v.status, v.closes_on AS "closesOn", v.created_at AS "createdAt", e.name AS "employerName", e.id AS "employerId"`;

async function employerOf(db: Db, p: Principal) {
  const e = await maybeOne(db, `SELECT e.* FROM career_employer_users eu JOIN career_employers e ON e.id = eu.employer_id WHERE eu.user_id = $1`, [p.userId]);
  if (!e) throw forbidden('Not an employer contact');
  return e;
}

export async function employerHome(db: Db, p: Principal) {
  const e = await employerOf(db, p);
  return {
    employer: { id: e.id, name: e.name, sector: e.sector, website: e.website, description: e.description, status: e.status },
    vacancies: await many(db, `SELECT ${VACANCY_COLS},
        (SELECT count(*)::int FROM career_applications a WHERE a.vacancy_id = v.id AND a.status = ANY($2)) AS applications
      FROM career_vacancies v JOIN career_employers e ON e.id = v.employer_id WHERE v.employer_id = $1 ORDER BY v.created_at DESC`, [e.id, S.EMPLOYER_VISIBLE]),
  };
}

export async function createVacancy(db: Db, p: Principal, input: ReturnType<typeof S.VacancyInput.parse>, now: Date) {
  const e = await employerOf(db, p);
  if (e.status !== 'verified') throw conflict('employer_not_verified', 'The school has not verified this employer yet');
  if (input.closesOn < today(now)) throw conflict('closes_in_past', 'The closing date is in the past');
  const v = await one(db,
    `INSERT INTO career_vacancies (org_id, employer_id, kind, title, description, location, skills, min_age, paid, hours_per_week, closes_on, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING id`,
    [p.orgId, e.id, input.kind, input.title, input.description, input.location, input.skills, input.minAge, input.paid, input.hoursPerWeek ?? null, input.closesOn, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'career.vacancy_created', 'career_vacancy', v.id, { title: input.title, minAge: input.minAge });
  return { id: v.id };
}

export async function closeVacancy(db: Db, p: Principal, id: string, asStaff: boolean, reason: string) {
  const own = asStaff ? null : (await employerOf(db, p)).id;
  const v = await maybeOne(db, `UPDATE career_vacancies SET status = 'closed', closed_reason = $3 WHERE id = $1 AND status = 'open' AND ($2::uuid IS NULL OR employer_id = $2) RETURNING id`, [id, own, reason]);
  if (!v) throw notFound('Open vacancy');
  await audit(db, p.orgId, p.userId, 'career.vacancy_closed', 'career_vacancy', id, { reason });
  return { ok: true };
}

export async function staffVacancies(db: Db) {
  return many(db, `SELECT ${VACANCY_COLS}, e.status AS "employerStatus",
      (SELECT count(*)::int FROM career_applications a WHERE a.vacancy_id = v.id) AS applications,
      (SELECT count(*)::int FROM career_applications a WHERE a.vacancy_id = v.id AND a.status = 'awaiting_guardian') AS "awaitingGuardian"
    FROM career_vacancies v JOIN career_employers e ON e.id = v.employer_id ORDER BY v.status, v.closes_on`);
}

/** Staff-only suggestions: students with a career profile ranked by skills match. Employers never get this list. */
export async function vacancyMatches(db: Db, id: string, now: Date) {
  const v = await maybeOne(db, `SELECT skills, min_age FROM career_vacancies WHERE id = $1`, [id]);
  if (!v) throw notFound('Vacancy');
  const rows = await many(db, `SELECT s.id, s.first_name || ' ' || s.last_name AS name, s.date_of_birth::text AS dob, cp.skills, cp.headline,
      EXISTS (SELECT 1 FROM career_applications a WHERE a.vacancy_id = $1 AND a.student_id = s.id) AS applied
    FROM career_profiles cp JOIN students s ON s.id = cp.student_id WHERE s.status = 'active'`, [id]);
  return rows.map((r) => ({ studentId: r.id, name: r.name, headline: r.headline, applied: r.applied, eligible: S.ageOn(r.dob, today(now)) >= v.min_age, ...S.matchScore(v.skills, r.skills) }))
    .filter((r) => r.score > 0).sort((a, b) => b.score - a.score || a.name.localeCompare(b.name));
}

// ------------------------------------------------------------------ students
async function myStudent(db: Db, p: Principal) {
  const s = await maybeOne(db, `SELECT id, first_name, last_name, date_of_birth::text AS dob FROM students WHERE user_id = $1 AND status = 'active'`, [p.userId]);
  if (!s) throw forbidden('No active student record for this account');
  return s;
}

const EMPTY_PROFILE = { headline: '', summary: '', skills: [] as string[], languages: [] as string[], experience: [] as unknown[], contactEmail: null as string | null };
async function profileOf(db: Db, studentId: string) {
  const r = await maybeOne(db, `SELECT headline, summary, skills, languages, experience, contact_email AS "contactEmail", updated_at AS "updatedAt" FROM career_profiles WHERE student_id = $1`, [studentId]);
  return r ?? { ...EMPTY_PROFILE, updatedAt: null };
}

export async function getProfile(db: Db, p: Principal) {
  const s = await myStudent(db, p);
  return profileOf(db, s.id);
}

export async function saveProfile(db: Db, p: Principal, input: S.ProfileInputT, now: Date) {
  const s = await myStudent(db, p);
  await db.query(
    `INSERT INTO career_profiles (org_id, student_id, headline, summary, skills, languages, experience, contact_email, updated_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
     ON CONFLICT (org_id, student_id) DO UPDATE SET headline = $3, summary = $4, skills = $5, languages = $6, experience = $7, contact_email = $8, updated_at = $9`,
    [p.orgId, s.id, input.headline, input.summary, input.skills, input.languages, JSON.stringify(input.experience), input.contactEmail ?? null, now]);
  return profileOf(db, s.id);
}

export async function studentVacancies(db: Db, p: Principal, now: Date) {
  const s = await myStudent(db, p);
  const prof = await profileOf(db, s.id);
  const age = S.ageOn(s.dob, today(now));
  const rows = await many(db, `SELECT ${VACANCY_COLS}, (SELECT a.status FROM career_applications a WHERE a.vacancy_id = v.id AND a.student_id = $1) AS "myStatus"
    FROM career_vacancies v JOIN career_employers e ON e.id = v.employer_id
    WHERE v.status = 'open' AND e.status = 'verified' AND v.closes_on >= $2 ORDER BY v.closes_on`, [s.id, today(now)]);
  return rows.map((v) => ({ ...v, eligible: age >= v.minAge, needsGuardian: age < S.ADULT_AGE, match: S.matchScore(v.skills, prof.skills) }))
    .sort((a, b) => b.match.score - a.match.score);
}

export async function myCredentials(db: Db, p: Principal, secret: string) {
  const s = await myStudent(db, p);
  const rows = await many(db, `SELECT id, serial, title, issued_on::text AS "issuedOn" FROM certificates WHERE student_id = $1 AND status = 'valid' ORDER BY issued_on DESC`, [s.id]);
  return rows.map((r) => ({ ...r, verifyUrl: verifyUrl(secret, r.id) }));
}

async function buildSnapshot(db: Db, studentId: string, credentialIds: string[], coverNote: string, minor: boolean, secret: string): Promise<S.CareerSnapshot> {
  const s = await one(db, `SELECT first_name || ' ' || last_name AS name FROM students WHERE id = $1`, [studentId]);
  const prof = await profileOf(db, studentId);
  const creds = credentialIds.length
    ? await many(db, `SELECT id, serial, title, issued_on::text AS "issuedOn" FROM certificates WHERE id = ANY($1) AND student_id = $2 AND status = 'valid'`, [credentialIds, studentId]) : [];
  return {
    name: s.name, minor, headline: prof.headline, summary: prof.summary, skills: prof.skills, languages: prof.languages,
    experience: prof.experience as S.CareerSnapshot['experience'], contactEmail: prof.contactEmail ?? null, coverNote,
    credentials: creds.map((c) => ({ serial: c.serial, title: c.title, issuedOn: c.issuedOn, verifyUrl: verifyUrl(secret, c.id) })),
  };
}

async function event(db: Db, orgId: string, applicationId: string, status: string, actor: string | null, now: Date, note?: string) {
  await db.query(`INSERT INTO career_application_events (org_id, application_id, status, note, actor_user_id, at) VALUES ($1,$2,$3,$4,$5,$6)`, [orgId, applicationId, status, note ?? null, actor, now]);
}

async function notifyEmployer(db: Db, orgId: string, applicationId: string) {
  const r = await many(db, `SELECT eu.user_id, v.title FROM career_applications a JOIN career_vacancies v ON v.id = a.vacancy_id
    JOIN career_employer_users eu ON eu.employer_id = v.employer_id WHERE a.id = $1`, [applicationId]);
  for (const u of r) await enqueue(db, orgId, 'career_application', `career_app:${applicationId}:${u.user_id}`, { recipientUserId: u.user_id, title: u.title });
}

export async function apply(db: Db, p: Principal, vacancyId: string, input: ReturnType<typeof S.ApplyInput.parse>, now: Date, secret: string) {
  const s = await myStudent(db, p);
  const v = await maybeOne(db, `SELECT v.*, e.status AS employer_status FROM career_vacancies v JOIN career_employers e ON e.id = v.employer_id WHERE v.id = $1`, [vacancyId]);
  if (!v || v.status !== 'open' || v.employer_status !== 'verified' || v.closes_on < today(now)) throw notFound('Open vacancy');
  const age = S.ageOn(s.dob, today(now));
  if (age < v.min_age) throw conflict('below_min_age', `This vacancy is open from age ${v.min_age}`);
  if (input.credentialIds.length) {
    const own = await one(db, `SELECT count(*)::int AS n FROM certificates WHERE id = ANY($1) AND student_id = $2 AND status = 'valid'`, [input.credentialIds, s.id]);
    if (own.n !== new Set(input.credentialIds).size) throw forbidden('You can share only your own valid certificates');
  }
  const prof = await profileOf(db, s.id);
  const minor = age < S.ADULT_AGE;
  const status = minor ? 'awaiting_guardian' : 'submitted';
  const snapshot = minor ? null : await buildSnapshot(db, s.id, input.credentialIds, input.coverNote, false, secret);
  const a = await maybeOne(db,
    `INSERT INTO career_applications (org_id, vacancy_id, student_id, status, cover_note, credential_ids, match_score, snapshot, minor, submitted_at, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$11) ON CONFLICT (org_id, vacancy_id, student_id) DO NOTHING RETURNING id`,
    [p.orgId, vacancyId, s.id, status, input.coverNote, input.credentialIds, S.matchScore(v.skills, prof.skills).score, snapshot && JSON.stringify(snapshot), minor, minor ? null : now, now]);
  if (!a) throw conflict('already_applied', 'You have already applied to this vacancy');
  await event(db, p.orgId, a.id, status, p.userId, now);
  if (minor) await enqueue(db, p.orgId, 'career_consent_needed', `career_consent:${a.id}`, { studentId: s.id, title: `${v.title}` });
  else await notifyEmployer(db, p.orgId, a.id);
  return { id: a.id, status };
}

export async function myApplications(db: Db, p: Principal) {
  const s = await myStudent(db, p);
  return many(db, `SELECT a.id, a.status, a.match_score AS "matchScore", a.created_at AS "createdAt", a.updated_at AS "updatedAt", v.title, v.kind, e.name AS "employerName",
      cardinality(a.credential_ids) AS "sharedCredentials"
    FROM career_applications a JOIN career_vacancies v ON v.id = a.vacancy_id JOIN career_employers e ON e.id = v.employer_id
    WHERE a.student_id = $1 ORDER BY a.created_at DESC`, [s.id]);
}

export async function withdraw(db: Db, p: Principal, id: string, now: Date) {
  const s = await myStudent(db, p);
  const a = await maybeOne(db, `UPDATE career_applications SET status = 'withdrawn', updated_at = $3 WHERE id = $1 AND student_id = $2
                                AND status IN ('awaiting_guardian','submitted','reviewing','interview','offered') RETURNING id`, [id, s.id, now]);
  if (!a) throw conflict('cannot_withdraw', 'This application can no longer be withdrawn');
  await event(db, p.orgId, id, 'withdrawn', p.userId, now);
  return { ok: true };
}

// ------------------------------------------------------------------ guardians
export async function pendingConsents(db: Db, p: Principal) {
  return many(db, `SELECT a.id, a.cover_note AS "coverNote", cardinality(a.credential_ids) AS "sharedCredentials", a.created_at AS "createdAt",
      s.first_name || ' ' || s.last_name AS child, v.title, v.kind, v.description, v.location, v.paid, v.hours_per_week AS "hoursPerWeek",
      e.name AS "employerName", e.sector, e.verified_at AS "employerVerifiedAt"
    FROM career_applications a JOIN students s ON s.id = a.student_id
    JOIN guardian_links g ON g.student_id = a.student_id AND g.guardian_user_id = $1 AND g.status = 'verified'
    JOIN career_vacancies v ON v.id = a.vacancy_id JOIN career_employers e ON e.id = v.employer_id
    WHERE a.status = 'awaiting_guardian' ORDER BY a.created_at`, [p.userId]);
}

export async function decideConsent(db: Db, p: Principal, id: string, input: ReturnType<typeof S.ConsentInput.parse>, now: Date, secret: string) {
  const a = await maybeOne(db, `SELECT a.* FROM career_applications a
    JOIN guardian_links g ON g.student_id = a.student_id AND g.guardian_user_id = $2 AND g.status = 'verified' WHERE a.id = $1`, [id, p.userId]);
  if (!a) throw notFound('Application');
  if (a.status !== 'awaiting_guardian') throw conflict('not_awaiting_consent', 'This application is not waiting for consent');
  if (input.decision === 'decline') {
    await db.query(`UPDATE career_applications SET status = 'consent_declined', consent_by = $2, consent_at = $3, updated_at = $3 WHERE id = $1`, [id, p.userId, now]);
    await event(db, p.orgId, id, 'consent_declined', p.userId, now, input.note);
  } else {
    const snap = await buildSnapshot(db, a.student_id, a.credential_ids, a.cover_note, true, secret);
    await db.query(`UPDATE career_applications SET status = 'submitted', snapshot = $2, consent_by = $3, consent_at = $4, submitted_at = $4, updated_at = $4 WHERE id = $1`,
      [id, JSON.stringify(snap), p.userId, now]);
    await event(db, p.orgId, id, 'submitted', p.userId, now, 'guardian consent');
    await notifyEmployer(db, p.orgId, id);
  }
  await audit(db, p.orgId, p.userId, `career.consent_${input.decision}`, 'career_application', id, { note: input.note ?? null });
  await notifyStudent(db, p.orgId, id, input.decision === 'approve' ? 'submitted' : 'consent_declined');
  return { ok: true };
}

async function notifyStudent(db: Db, orgId: string, id: string, status: string) {
  const r = await maybeOne(db, `SELECT s.user_id, v.title FROM career_applications a JOIN students s ON s.id = a.student_id JOIN career_vacancies v ON v.id = a.vacancy_id WHERE a.id = $1`, [id]);
  if (r?.user_id) await enqueue(db, orgId, 'career_status', `career_status:${id}:${status}`, { recipientUserId: r.user_id, title: r.title, reason: status });
}

// ------------------------------------------------------------------ employers: applications
export async function employerApplications(db: Db, p: Principal, vacancyId: string) {
  const e = await employerOf(db, p);
  if (!(await maybeOne(db, `SELECT 1 FROM career_vacancies WHERE id = $1 AND employer_id = $2`, [vacancyId, e.id]))) throw notFound('Vacancy');
  // Only the snapshot: no student id, no date of birth, nothing that links back to school records.
  return many(db, `SELECT a.id, a.status, a.match_score AS "matchScore", a.submitted_at AS "submittedAt", a.updated_at AS "updatedAt",
      CASE WHEN a.status = 'withdrawn' THEN jsonb_build_object('name', a.snapshot->>'name') ELSE a.snapshot END AS snapshot
    FROM career_applications a WHERE a.vacancy_id = $1 AND a.status = ANY($2) AND a.snapshot IS NOT NULL ORDER BY a.match_score DESC, a.submitted_at`, [vacancyId, S.EMPLOYER_VISIBLE]);
}

export async function employerSetStatus(db: Db, p: Principal, id: string, input: ReturnType<typeof S.EmployerStatusInput.parse>, now: Date) {
  const e = await employerOf(db, p);
  const a = await maybeOne(db, `SELECT a.*, v.kind FROM career_applications a JOIN career_vacancies v ON v.id = a.vacancy_id WHERE a.id = $1 AND v.employer_id = $2 FOR UPDATE OF a`, [id, e.id]);
  if (!a || !S.EMPLOYER_VISIBLE.includes(a.status)) throw notFound('Application');
  if (!(S.EMPLOYER_TRANSITIONS[a.status] ?? []).includes(input.status)) throw conflict('invalid_transition', `Cannot move from ${a.status} to ${input.status}`);
  await db.query(`UPDATE career_applications SET status = $2, updated_at = $3 WHERE id = $1`, [id, input.status, now]);
  await event(db, p.orgId, id, input.status, p.userId, now, input.note);
  if (input.status === 'hired') {
    await db.query(`INSERT INTO career_placements (org_id, application_id, student_id, employer_id, kind, start_date, recorded_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [p.orgId, id, a.student_id, e.id, a.kind, input.startDate, p.userId, now]);
  }
  await notifyStudent(db, p.orgId, id, input.status);
  return { ok: true };
}

// ------------------------------------------------------------------ staff: oversight and reporting
export async function staffApplications(db: Db) {
  return many(db, `SELECT a.id, a.status, a.minor, a.match_score AS "matchScore", a.created_at AS "createdAt", a.updated_at AS "updatedAt",
      s.first_name || ' ' || s.last_name AS student, v.title, e.name AS "employerName"
    FROM career_applications a JOIN students s ON s.id = a.student_id JOIN career_vacancies v ON v.id = a.vacancy_id JOIN career_employers e ON e.id = v.employer_id
    ORDER BY a.updated_at DESC LIMIT 200`);
}

/** Placement report by program: students who applied, were hired (job or internship), and the median days to placement. */
export async function placementReport(db: Db, from: string, to: string) {
  const programs = await many(db, `
    WITH sp AS (
      SELECT DISTINCT e.student_id, g.program_id FROM enrollments e JOIN groups g ON g.id = e.group_id
    ), apps AS (
      SELECT DISTINCT a.student_id FROM career_applications a WHERE a.submitted_at IS NOT NULL AND (a.submitted_at AT TIME ZONE '${TZ}')::date BETWEEN $1 AND $2
    ), placed AS (
      SELECT pl.student_id, pl.kind, pl.start_date, a.submitted_at FROM career_placements pl JOIN career_applications a ON a.id = pl.application_id
      WHERE pl.start_date BETWEEN $1 AND $2
    )
    SELECT pr.id AS "programId", pr.name AS program,
      count(DISTINCT sp.student_id)::int AS students,
      count(DISTINCT sp.student_id) FILTER (WHERE sp.student_id IN (SELECT student_id FROM apps))::int AS applied,
      count(DISTINCT sp.student_id) FILTER (WHERE sp.student_id IN (SELECT student_id FROM placed WHERE kind = 'job'))::int AS jobs,
      count(DISTINCT sp.student_id) FILTER (WHERE sp.student_id IN (SELECT student_id FROM placed WHERE kind = 'internship'))::int AS internships,
      count(DISTINCT sp.student_id) FILTER (WHERE sp.student_id IN (SELECT student_id FROM placed))::int AS placed,
      (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY pl.start_date - (pl.submitted_at AT TIME ZONE '${TZ}')::date)
         FROM placed pl JOIN sp sp2 ON sp2.student_id = pl.student_id AND sp2.program_id = pr.id) AS "medianDaysToStart"
    FROM programs pr JOIN sp ON sp.program_id = pr.id GROUP BY pr.id, pr.name ORDER BY pr.name`, [from, to]);
  const totals = await one(db, `SELECT
      (SELECT count(*)::int FROM career_employers WHERE status = 'verified') AS "verifiedEmployers",
      (SELECT count(*)::int FROM career_vacancies WHERE status = 'open') AS "openVacancies",
      (SELECT count(*)::int FROM career_applications WHERE submitted_at IS NOT NULL AND (submitted_at AT TIME ZONE '${TZ}')::date BETWEEN $1 AND $2) AS applications,
      (SELECT count(*)::int FROM career_placements WHERE start_date BETWEEN $1 AND $2) AS placements`, [from, to]);
  return { from, to, totals, programs: programs.map((r) => ({ ...r, rate: r.students ? Math.round((r.placed / r.students) * 100) : 0, medianDaysToStart: r.medianDaysToStart === null ? null : Number(r.medianDaysToStart) })) };
}

