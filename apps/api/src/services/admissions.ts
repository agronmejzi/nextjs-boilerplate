/** Admissions CRM (requirement 34): intake, dedupe, pipeline, follow-ups, conversion and acquisition cost. */
import {
  LEAD_STAGES, ROLE_PERMISSIONS, normalizeEmail, normalizePhone,
  type AdmissionsReport, type CampaignCostInputT, type ConvertLeadInputT, type LeadActivityInputT, type LeadDetail,
  type LeadInputT, type LeadRow, type LeadSource, type LeadSourceRegistrationT, type LeadTaskInputT, type LeadUpdateInputT,
  type ProviderLeadWebhookT, type Role,
} from '@edu/shared';
import { many, maybeOne, one, type Database, type Db } from '../db';
import { badRequest, conflict, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit, enqueue, nextCounter } from './audit';
import { createStudent, enrollStudent } from './students';

const rolesWith = (perm: string) => (Object.keys(ROLE_PERMISSIONS) as Role[]).filter((r) => (ROLE_PERMISSIONS[r] as readonly string[]).includes(perm));
const orgId = `current_setting('app.org_id')::uuid`;

const LEAD_COLS = `l.id, l.number, l.source, l.campaign, l.first_name AS "firstName", l.last_name AS "lastName", l.email, l.phone,
  l.program_id AS "programId", p.name AS "programName", l.campus_id AS "campusId", c.name AS "campusName",
  l.stage, l.lost_reason AS "lostReason", l.assigned_user_id AS "assignedUserId", u.full_name AS "assignedName",
  l.student_id AS "studentId", l.created_at AS "createdAt", l.updated_at AS "updatedAt",
  (SELECT min(t.due_at) FROM lead_tasks t WHERE t.lead_id = l.id AND t.done_at IS NULL) AS "nextTaskAt",
  (SELECT count(*)::int FROM lead_tasks t WHERE t.lead_id = l.id AND t.done_at IS NULL) AS "openTasks"`;
const LEAD_FROM = `leads l LEFT JOIN programs p ON p.id = l.program_id LEFT JOIN campuses c ON c.id = l.campus_id LEFT JOIN users u ON u.id = l.assigned_user_id`;

interface Intake {
  source: LeadSource;
  firstName: string;
  lastName?: string | null;
  email?: string | null;
  phone?: string | null;
  guardianName?: string | null;
  dateOfBirth?: string | null;
  programId?: string | null;
  campusId?: string | null;
  campaign?: string | null;
  message?: string | null;
  consentContact: boolean;
}

async function activity(db: Db, org: string, leadId: string, kind: string, body: string | null, now: Date, actor: string | null,
  extra: { outbound?: boolean; simulated?: boolean; data?: Record<string, unknown> } = {}) {
  await db.query(
    `INSERT INTO lead_activities (org_id, lead_id, kind, body, outbound, simulated, data, actor_user_id, at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [org, leadId, kind, body, !!extra.outbound, !!extra.simulated, JSON.stringify(extra.data ?? {}), actor, now],
  );
}

/** Open leads (not enrolled) with the same normalized email or phone. */
async function matchingLeads(db: Db, email: string | null, phone: string | null) {
  if (!email && !phone) return [];
  return many<{ id: string; number: string; stage: string; name: string }>(db,
    `SELECT id, number, stage, trim(first_name || ' ' || coalesce(last_name, '')) AS name FROM leads
     WHERE stage <> 'enrolled' AND (($1::text IS NOT NULL AND email = $1) OR ($2::text IS NOT NULL AND phone = $2))
     ORDER BY created_at`, [email, phone]);
}

/** Least-loaded admissions person (fewest open leads) who covers the lead's campus; ties by name. */
async function pickAssignee(db: Db, campusId: string | null): Promise<string | null> {
  const r = await maybeOne<{ id: string }>(db,
    `SELECT u.id FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.status = 'active' AND m.role = ANY($1) AND (m.campus_id IS NULL OR m.campus_id = $2)
     GROUP BY u.id, u.full_name
     ORDER BY (SELECT count(*) FROM leads l WHERE l.assigned_user_id = u.id AND l.stage NOT IN ('enrolled','lost')), u.full_name, u.id
     LIMIT 1`, [rolesWith('admissions.manage'), campusId]);
  return r?.id ?? null;
}

async function notifyAssignee(db: Db, org: string, leadId: string, userId: string, number: string, name: string, now: Date) {
  await enqueue(db, org, 'lead_assigned', `lead_assigned:${leadId}:${userId}:${now.getTime()}`,
    { recipientUserId: userId, title: `${number} ${name}` });
}

async function checkRefs(db: Db, programId?: string | null, campusId?: string | null) {
  if (programId && !(await maybeOne(db, `SELECT 1 FROM programs WHERE id = $1`, [programId]))) throw notFound('Program');
  if (campusId && !(await maybeOne(db, `SELECT 1 FROM campuses WHERE id = $1`, [campusId]))) throw notFound('Campus');
}

/**
 * Records an inquiry. A repeat inquiry from the same email or phone is added to the existing open lead
 * (a lost lead is reopened) instead of creating a duplicate.
 */
export async function intake(db: Db, org: string, input: Intake, now: Date, actor: string | null = null, opts: { merge: boolean } = { merge: true }) {
  const email = normalizeEmail(input.email);
  const phone = normalizePhone(input.phone);
  await checkRefs(db, input.programId, input.campusId);
  const name = `${input.firstName} ${input.lastName ?? ''}`.trim();
  const body = input.message ?? null;
  const data = { source: input.source, campaign: input.campaign ?? null };
  if (opts.merge) {
    const [existing] = await matchingLeads(db, email, phone);
    if (existing) {
      await activity(db, org, existing.id, 'inquiry', body, now, actor, { data: { ...data, repeat: true } });
      const lead = await one(db, `SELECT stage, assigned_user_id FROM leads WHERE id = $1 FOR UPDATE`, [existing.id]);
      await db.query(
        `UPDATE leads SET updated_at = $2, stage = CASE WHEN stage = 'lost' THEN 'new' ELSE stage END,
           lost_reason = CASE WHEN stage = 'lost' THEN NULL ELSE lost_reason END,
           email = coalesce(email, $3), phone = coalesce(phone, $4), consent_contact = consent_contact OR $5,
           program_id = coalesce(program_id, $6), campus_id = coalesce(campus_id, $7)
         WHERE id = $1`,
        [existing.id, now, email, phone, input.consentContact, input.programId ?? null, input.campusId ?? null]);
      if (lead.stage === 'lost') await activity(db, org, existing.id, 'stage_change', null, now, actor, { data: { from: 'lost', to: 'new', reason: 'repeat_inquiry' } });
      if (lead.assigned_user_id) await notifyAssignee(db, org, existing.id, lead.assigned_user_id, existing.number, existing.name, now);
      return { id: existing.id, number: existing.number, merged: true };
    }
  }
  const n = await nextCounter(db, org, 'lead');
  const number = `LEAD-${String(n).padStart(5, '0')}`;
  const assignee = await pickAssignee(db, input.campusId ?? null);
  const row = await one<{ id: string }>(db,
    `INSERT INTO leads (org_id, number, source, campaign, first_name, last_name, email, phone, guardian_name, date_of_birth,
       program_id, campus_id, assigned_user_id, consent_contact, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15) RETURNING id`,
    [org, number, input.source, input.campaign ?? null, input.firstName, input.lastName ?? null, email, phone, input.guardianName ?? null,
      input.dateOfBirth ?? null, input.programId ?? null, input.campusId ?? null, assignee, input.consentContact, now]);
  await activity(db, org, row.id, 'inquiry', body, now, actor, { data });
  if (assignee) {
    await activity(db, org, row.id, 'assignment', null, now, actor, { data: { to: assignee, auto: true } });
    await notifyAssignee(db, org, row.id, assignee, number, name, now);
  }
  await audit(db, org, actor, 'lead.created', 'lead', row.id, { number, source: input.source });
  return { id: row.id, number, merged: false };
}

/** Manual entry by staff: a possible duplicate is shown, not merged silently. */
export async function createLead(db: Db, p: Principal, input: LeadInputT, now: Date) {
  if (!input.confirmDuplicate) {
    const dup = await matchingLeads(db, normalizeEmail(input.email), normalizePhone(input.phone));
    if (dup.length) throw conflict('possible_duplicate', 'An open lead with this email or phone exists', { leads: dup });
  }
  const r = await intake(db, p.orgId, { ...input }, now, p.userId, { merge: false });
  return getLead(db, r.id);
}

export async function listLeads(db: Db, f: { stage?: string; q?: string; mine?: string; source?: string }) {
  const like = f.q ? `%${f.q.toLowerCase()}%` : null;
  return many<LeadRow>(db,
    `SELECT ${LEAD_COLS} FROM ${LEAD_FROM}
     WHERE ($1::text IS NULL OR l.stage = $1) AND ($3::uuid IS NULL OR l.assigned_user_id = $3) AND ($4::text IS NULL OR l.source = $4)
       AND ($2::text IS NULL OR lower(l.first_name || ' ' || coalesce(l.last_name,'') || ' ' || coalesce(l.email,'') || ' ' || coalesce(l.phone,'') || ' ' || l.number) LIKE $2)
     ORDER BY l.updated_at DESC LIMIT 500`,
    [f.stage ?? null, like, f.mine ?? null, f.source ?? null]);
}

export async function getLead(db: Db, id: string): Promise<LeadDetail> {
  const lead = await maybeOne(db,
    `SELECT ${LEAD_COLS}, l.guardian_name AS "guardianName", to_char(l.date_of_birth, 'YYYY-MM-DD') AS "dateOfBirth",
       l.consent_contact AS "consentContact", l.converted_at AS "convertedAt" FROM ${LEAD_FROM} WHERE l.id = $1`, [id]);
  if (!lead) throw notFound('Lead');
  const activities = await many(db,
    `SELECT a.id, a.kind, a.body, a.outbound, a.simulated, a.data, u.full_name AS "actorName", a.at
     FROM lead_activities a LEFT JOIN users u ON u.id = a.actor_user_id WHERE a.lead_id = $1 ORDER BY a.seq DESC`, [id]);
  const tasks = await many(db,
    `SELECT t.id, t.kind, t.title, t.due_at AS "dueAt", t.campus_id AS "campusId", t.assigned_user_id AS "assignedUserId",
       u.full_name AS "assignedName", t.done_at AS "doneAt"
     FROM lead_tasks t LEFT JOIN users u ON u.id = t.assigned_user_id WHERE t.lead_id = $1 ORDER BY t.done_at NULLS FIRST, t.due_at`, [id]);
  const matchingStudents = lead.studentId ? [] : await many(db,
    `SELECT id, student_number AS "studentNumber", first_name || ' ' || last_name AS name FROM students
     WHERE ($1::text IS NOT NULL AND lower(email) = $1) OR ($2::text IS NOT NULL AND regexp_replace(coalesce(phone,''), '\\D', '', 'g') IN ($2, '0' || substr($2, 4)))
     LIMIT 5`, [lead.email, lead.phone]);
  return { ...lead, activities, tasks, matchingStudents };
}

export async function updateLead(db: Db, p: Principal, id: string, input: LeadUpdateInputT, now: Date) {
  const lead = await maybeOne(db, `SELECT * FROM leads WHERE id = $1 FOR UPDATE`, [id]);
  if (!lead) throw notFound('Lead');
  if (lead.stage === 'enrolled') throw conflict('lead_converted', 'The lead was converted to a student and is closed');
  await checkRefs(db, input.programId, input.campusId);
  if (input.stage && input.stage !== lead.stage) {
    await activity(db, p.orgId, id, 'stage_change', input.stage === 'lost' ? input.lostReason ?? null : null, now, p.userId,
      { data: { from: lead.stage, to: input.stage } });
  }
  if (input.assignedUserId !== undefined && input.assignedUserId !== lead.assigned_user_id) {
    if (input.assignedUserId) {
      const ok = await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active' AND role = ANY($2)`,
        [input.assignedUserId, rolesWith('admissions.manage')]);
      if (!ok) throw badRequest('invalid_assignee', 'The person cannot work on admissions');
    }
    await activity(db, p.orgId, id, 'assignment', null, now, p.userId, { data: { from: lead.assigned_user_id, to: input.assignedUserId } });
    if (input.assignedUserId && input.assignedUserId !== p.userId) {
      await notifyAssignee(db, p.orgId, id, input.assignedUserId, lead.number, `${lead.first_name} ${lead.last_name ?? ''}`.trim(), now);
    }
  }
  await db.query(
    `UPDATE leads SET stage = coalesce($2, stage),
       lost_reason = CASE WHEN $2 = 'lost' THEN $3 WHEN $2 IS NOT NULL THEN NULL ELSE lost_reason END,
       assigned_user_id = CASE WHEN $4 THEN $5::uuid ELSE assigned_user_id END,
       program_id = CASE WHEN $6 THEN $7::uuid ELSE program_id END,
       campus_id = CASE WHEN $8 THEN $9::uuid ELSE campus_id END, updated_at = $10
     WHERE id = $1`,
    [id, input.stage ?? null, input.lostReason ?? null, input.assignedUserId !== undefined, input.assignedUserId ?? null,
      input.programId !== undefined, input.programId ?? null, input.campusId !== undefined, input.campusId ?? null, now]);
  return getLead(db, id);
}

/** Logs a contact. Outbound messages are recorded as simulated: the pilot never sends them. */
export async function addActivity(db: Db, p: Principal, id: string, input: LeadActivityInputT, now: Date) {
  const lead = await maybeOne(db, `SELECT stage FROM leads WHERE id = $1 FOR UPDATE`, [id]);
  if (!lead) throw notFound('Lead');
  const simulated = input.outbound && ['email', 'whatsapp', 'sms'].includes(input.kind);
  await activity(db, p.orgId, id, input.kind, input.body, now, p.userId, { outbound: input.outbound, simulated });
  // First real contact moves a new lead forward.
  if (lead.stage === 'new' && input.kind !== 'note') {
    await activity(db, p.orgId, id, 'stage_change', null, now, p.userId, { data: { from: 'new', to: 'contacted', auto: true } });
    await db.query(`UPDATE leads SET stage = 'contacted', updated_at = $2 WHERE id = $1`, [id, now]);
  } else {
    await db.query(`UPDATE leads SET updated_at = $2 WHERE id = $1`, [id, now]);
  }
  return getLead(db, id);
}

export async function addTask(db: Db, p: Principal, id: string, input: LeadTaskInputT, now: Date) {
  const lead = await maybeOne(db, `SELECT stage, assigned_user_id FROM leads WHERE id = $1 FOR UPDATE`, [id]);
  if (!lead) throw notFound('Lead');
  if (lead.stage === 'enrolled' || lead.stage === 'lost') throw conflict('lead_closed', 'The lead is closed');
  await checkRefs(db, null, input.campusId);
  const assignee = input.assignedUserId ?? lead.assigned_user_id ?? p.userId;
  const t = await one<{ id: string }>(db,
    `INSERT INTO lead_tasks (org_id, lead_id, kind, title, due_at, campus_id, assigned_user_id, created_by, created_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [p.orgId, id, input.kind, input.title, input.dueAt, input.campusId ?? null, assignee, p.userId, now]);
  await activity(db, p.orgId, id, 'task', input.title, now, p.userId, { data: { taskId: t.id, kind: input.kind, dueAt: input.dueAt } });
  if (input.kind === 'appointment' && ['new', 'contacted'].includes(lead.stage)) {
    await activity(db, p.orgId, id, 'stage_change', null, now, p.userId, { data: { from: lead.stage, to: 'appointment', auto: true } });
    await db.query(`UPDATE leads SET stage = 'appointment' WHERE id = $1`, [id]);
  }
  await db.query(`UPDATE leads SET updated_at = $2 WHERE id = $1`, [id, now]);
  return getLead(db, id);
}

export async function completeTask(db: Db, p: Principal, taskId: string, now: Date) {
  const t = await maybeOne(db, `UPDATE lead_tasks SET done_at = $2 WHERE id = $1 AND done_at IS NULL RETURNING lead_id, title`, [taskId, now]);
  if (!t) throw notFound('Open task');
  await activity(db, p.orgId, t.lead_id, 'task', t.title, now, p.userId, { data: { taskId, done: true } });
  return getLead(db, t.lead_id);
}

/** My open follow-ups across leads, soonest first. */
export async function myTasks(db: Db, userId: string) {
  return many(db,
    `SELECT t.id, t.kind, t.title, t.due_at AS "dueAt", l.id AS "leadId", l.number, trim(l.first_name || ' ' || coalesce(l.last_name,'')) AS "leadName"
     FROM lead_tasks t JOIN leads l ON l.id = t.lead_id WHERE t.done_at IS NULL AND t.assigned_user_id = $1 ORDER BY t.due_at LIMIT 100`, [userId]);
}

/** Worker: one in-app reminder per due task to its assignee. */
export async function runLeadReminders(database: Database, now: Date): Promise<number> {
  const due = await database.withUser(null, (db) => many<{ id: string; org_id: string }>(db, `SELECT * FROM due_lead_tasks($1)`, [now]));
  let sent = 0;
  for (const d of due) {
    await database.withTenant({ orgId: d.org_id, userId: null }, async (db) => {
      const t = await maybeOne(db,
        `UPDATE lead_tasks t SET reminded_at = $2 FROM leads l WHERE t.id = $1 AND l.id = t.lead_id AND t.reminded_at IS NULL AND t.done_at IS NULL
         RETURNING t.assigned_user_id, t.title, t.due_at, l.number, trim(l.first_name || ' ' || coalesce(l.last_name,'')) AS name`, [d.id, now]);
      if (t?.assigned_user_id) {
        await enqueue(db, d.org_id, 'lead_task_due', `lead_task_due:${d.id}`,
          { recipientUserId: t.assigned_user_id, title: `${t.number} ${t.name}`, reason: t.title, at: new Date(t.due_at).toISOString() });
        sent++;
      }
    });
  }
  return sent;
}

/** Turns a lead into a student (and optionally an enrollment with its invoice) without typing the details again. */
export async function convertLead(db: Db, p: Principal, id: string, input: ConvertLeadInputT, now: Date, today: string) {
  const lead = await maybeOne(db, `SELECT * FROM leads WHERE id = $1 FOR UPDATE`, [id]);
  if (!lead) throw notFound('Lead');
  if (lead.student_id) throw conflict('lead_converted', 'The lead was already converted');
  const lastName = input.lastName ?? lead.last_name;
  if (!lastName) throw badRequest('last_name_required', 'Give the student last name');
  const created = await createStudent(db, p, {
    firstName: input.firstName ?? lead.first_name, lastName, dateOfBirth: input.dateOfBirth, campusId: input.campusId,
    email: lead.email ?? undefined, phone: lead.phone ?? undefined, confirmDuplicate: input.confirmDuplicate,
  });
  if ('duplicates' in created) return { duplicates: created.duplicates };
  const studentId = created.student.id;
  let enrollment: { enrollmentId: string; invoiceId: string } | null = null;
  if (input.groupId) {
    enrollment = await enrollStudent(db, p, studentId, { groupId: input.groupId, startDate: input.startDate!, installments: input.installments }, today);
  }
  await db.query(`UPDATE leads SET student_id = $2, stage = 'enrolled', converted_at = $3, updated_at = $3, lost_reason = NULL WHERE id = $1`, [id, studentId, now]);
  await db.query(`UPDATE lead_tasks SET done_at = $2 WHERE lead_id = $1 AND done_at IS NULL`, [id, now]);
  await activity(db, p.orgId, id, 'conversion', null, now, p.userId,
    { data: { studentId, studentNumber: created.student.studentNumber, from: lead.stage, ...(enrollment ?? {}) } });
  await audit(db, p.orgId, p.userId, 'lead.converted', 'lead', id, { studentId, enrollment });
  return { student: created.student, enrollment, lead: await getLead(db, id) };
}

// ------------------------------------------------------------------ acquisition cost

export async function addCampaignCost(db: Db, p: Principal, input: CampaignCostInputT, now: Date) {
  const r = await one(db,
    `INSERT INTO campaign_costs (org_id, source, campaign, month, amount_cents, note, created_by, created_at)
     VALUES ($1,$2,$3,($4 || '-01')::date,$5,$6,$7,$8) RETURNING id`,
    [p.orgId, input.source, input.campaign ?? null, input.month, input.amountCents, input.note, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'campaign_cost.added', 'campaign_cost', r.id, { amountCents: input.amountCents });
  return r;
}

export async function listCampaignCosts(db: Db, from: string, to: string) {
  return many(db,
    `SELECT c.id, c.source, c.campaign, to_char(c.month, 'YYYY-MM') AS month, c.amount_cents::int AS "amountCents", c.note,
       u.full_name AS "createdBy", c.created_at AS "createdAt"
     FROM campaign_costs c JOIN users u ON u.id = c.created_by
     WHERE c.month BETWEEN ($1 || '-01')::date AND ($2 || '-01')::date ORDER BY c.month DESC, c.created_at DESC`, [from, to]);
}

/** Leads created in the months, by source and campaign; costs entered for the same months. */
export async function admissionsReport(db: Db, from: string, to: string, tz: string): Promise<AdmissionsReport> {
  const range = [from, to, tz];
  const leads = await many(db,
    `SELECT source, campaign, count(*)::int AS leads, count(*) FILTER (WHERE stage = 'enrolled')::int AS converted,
       count(*) FILTER (WHERE stage = 'lost')::int AS lost
     FROM leads WHERE to_char(created_at AT TIME ZONE $3, 'YYYY-MM') BETWEEN $1 AND $2 GROUP BY source, campaign`, range);
  const costs = await many(db,
    `SELECT source, campaign, sum(amount_cents)::int AS cents FROM campaign_costs
     WHERE to_char(month, 'YYYY-MM') BETWEEN $1 AND $2 GROUP BY source, campaign`, [from, to]);
  const key = (s: string, c: string | null) => `${s}\u0000${c ?? ''}`;
  const rows = new Map<string, AdmissionsReport['rows'][number]>();
  const get = (s: string, c: string | null) => {
    const k = key(s, c);
    if (!rows.has(k)) rows.set(k, { source: s, campaign: c, leads: 0, converted: 0, lost: 0, costCents: 0, costPerLeadCents: null, costPerEnrollmentCents: null });
    return rows.get(k)!;
  };
  for (const l of leads) Object.assign(get(l.source, l.campaign), { leads: l.leads, converted: l.converted, lost: l.lost });
  for (const c of costs) get(c.source, c.campaign).costCents = c.cents;
  for (const r of rows.values()) {
    r.costPerLeadCents = r.leads ? Math.round(r.costCents / r.leads) : null;
    r.costPerEnrollmentCents = r.converted ? Math.round(r.costCents / r.converted) : null;
  }
  const pipeline = Object.fromEntries(LEAD_STAGES.map((s) => [s, 0])) as AdmissionsReport['pipeline'];
  for (const r of await many(db, `SELECT stage, count(*)::int AS n FROM leads GROUP BY stage`)) pipeline[r.stage as keyof typeof pipeline] = r.n;
  const list = [...rows.values()].sort((a, b) => b.leads - a.leads || a.source.localeCompare(b.source));
  const totals = list.reduce((t, r) => ({ leads: t.leads + r.leads, converted: t.converted + r.converted, costCents: t.costCents + r.costCents }), { leads: 0, converted: 0, costCents: 0 });
  const avg = await one(db,
    `SELECT avg(extract(epoch FROM converted_at - created_at) / 86400)::float AS d FROM leads
     WHERE converted_at IS NOT NULL AND to_char(created_at AT TIME ZONE $3, 'YYYY-MM') BETWEEN $1 AND $2`, range);
  return {
    from, to, pipeline, rows: list,
    totals: { ...totals, conversionRate: totals.leads ? totals.converted / totals.leads : null },
    avgDaysToEnroll: avg.d == null ? null : Math.round(avg.d * 10) / 10,
  };
}

// ------------------------------------------------------------------ intake channels

export async function getIntakeSettings(db: Db) {
  const o = await one(db, `SELECT lead_form_key AS "formKey" FROM organizations WHERE id = ${orgId}`);
  const accounts = await many(db, `SELECT id, provider, external_id AS "externalId", label, created_at AS "createdAt" FROM lead_source_accounts ORDER BY created_at`);
  return { ...o, accounts };
}

export async function rotateFormKey(db: Db, p: Principal) {
  await db.query(`UPDATE organizations SET lead_form_key = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '') WHERE id = $1`, [p.orgId]);
  await audit(db, p.orgId, p.userId, 'lead_form.key_rotated', 'organization', p.orgId);
  return getIntakeSettings(db);
}

export async function registerSource(db: Db, p: Principal, input: LeadSourceRegistrationT, now: Date) {
  const r = await db.query(
    `INSERT INTO lead_source_accounts (org_id, provider, external_id, label, created_at) VALUES ($1,$2,$3,$4,$5)
     ON CONFLICT (provider, external_id) DO NOTHING RETURNING id`, [p.orgId, input.provider, input.externalId, input.label, now]);
  if (!r.rowCount) throw conflict('source_taken', 'This page or number is already registered');
  await audit(db, p.orgId, p.userId, 'lead_source.registered', 'lead_source_account', r.rows[0].id, { provider: input.provider });
  return getIntakeSettings(db);
}

export async function removeSource(db: Db, p: Principal, id: string) {
  const r = await db.query(`DELETE FROM lead_source_accounts WHERE id = $1`, [id]);
  if (!r.rowCount) throw notFound('Source');
  await audit(db, p.orgId, p.userId, 'lead_source.removed', 'lead_source_account', id);
  return getIntakeSettings(db);
}

/** Lead ad / WhatsApp adapter event. Replays of the same event id return the first result. */
export async function applyProviderLead(db: Db, org: string, provider: 'facebook' | 'instagram' | 'whatsapp', evt: ProviderLeadWebhookT, now: Date) {
  const ins = await db.query(
    `INSERT INTO lead_provider_events (provider, event_id, org_id, received_at) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`,
    [provider, evt.eventId, org, now]);
  if (!ins.rowCount) {
    const prev = await one(db, `SELECT lead_id FROM lead_provider_events WHERE provider = $1 AND event_id = $2`, [provider, evt.eventId]);
    return { leadId: prev.lead_id, replayed: true };
  }
  const [firstName, ...rest] = evt.fullName.split(/\s+/);
  const r = await intake(db, org, {
    source: provider, firstName: firstName ?? evt.fullName, lastName: rest.join(' ') || null, email: evt.email, phone: evt.phone,
    campaign: evt.campaign, message: evt.message,
    // Lead-ad forms collect consent at the provider; WhatsApp means the person wrote to the school first.
    consentContact: true,
  }, now);
  await db.query(`UPDATE lead_provider_events SET lead_id = $3 WHERE provider = $1 AND event_id = $2`, [provider, evt.eventId, r.id]);
  return { leadId: r.id, merged: r.merged, replayed: false };
}

/** People who can be assigned leads. */
export async function admissionsStaff(db: Db) {
  return many(db,
    `SELECT DISTINCT u.id, u.full_name AS "fullName" FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.status = 'active' AND m.role = ANY($1) ORDER BY 2`, [rolesWith('admissions.manage')]);
}
