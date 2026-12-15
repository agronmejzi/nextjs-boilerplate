/**
 * Reproducible synthetic pilot data. All people, emails and phone numbers are
 * fictional (".test" domain). Two isolated organizations, two campuses for the
 * pilot, and one account per role.
 */
import pg from 'pg';
import { hashPassword } from './auth';
import { encryptSecret, newTotpSecret } from './mfa';
import { ensureCatalog, startPilot } from './services/billing';

/**
 * Password of the synthetic DEMO accounts (all on the reserved ".test" domain). Only for a dedicated demo or a local
 * machine: `db:deploy` loads these accounts only with SEED_DEMO=true, and the API refuses ".test" sign-ins unless
 * DEMO_MODE=true or NODE_ENV is not production (DEF-04).
 */
export const DEMO_PASSWORD = 'Demo1234!';

/**
 * TOTP secret of the demo platform owner. Never committed: taken from DEMO_OWNER_TOTP_SECRET or generated per seed
 * (returned in SeedIds.ownerTotpSecret; `db:reset` stores it in the git-ignored .local-demo-secrets.json for local checks).
 */
function demoOwnerTotpSecret(given?: string): string {
  return given || process.env.DEMO_OWNER_TOTP_SECRET || newTotpSecret();
}

export interface SeedIds {
  orgA: string;
  orgB: string;
  campusPristina: string;
  campusPrizren: string;
  campusB: string;
  roomA1: string;
  roomA2: string;
  roomB1: string;
  groupPython: string;
  groupPythonB: string;
  teacherArben: string;
  teacherVesa: string;
  teacherB: string;
  studentElira: string;
  studentDren: string;
  studentLuan: string;
  studentOrgB: string;
  linkEliraGuardian: string;
  linkDrenGuardian: string;
  users: Record<string, string>;
  /** Synthetic owner TOTP secret of this seed (never printed). */
  ownerTotpSecret: string;
}

const TABLES = [
  'staff_record_files', 'platform_demo_requests', 'site_domains', 'site_assets', 'site_publications', 'site_content',
  'career_placements', 'career_application_events', 'career_applications', 'career_vacancies', 'career_profiles', 'career_employer_users', 'career_employers',
  'wallet_entries', 'wallet_topups', 'wallet_settings', 'transport_fare_invoices', 'transport_scans', 'transport_trip_events', 'transport_trips', 'transport_assignments', 'transport_stops', 'transport_routes', 'transport_drivers', 'transport_vehicles', 'subscription_events', 'subscription_change_requests', 'subscription_invoices', 'subscriptions', 'billing_plans', 'billing_addons', 'morning_reports', 'feedback_events', 'feedback_items', 'survey_responses', 'survey_recipients', 'surveys', 'task_weekly_reports', 'task_files', 'task_comments', 'tasks', 'objectives', 'stock_movements', 'stock_items', 'asset_loans', 'asset_events', 'assets', 'certificates', 'certificate_templates', 'support_notes', 'support_corrections', 'support_flags', 'cohort_proposals', 'waitlist_entries', 'schedule_drafts', 'application_events', 'application_documents', 'enrollment_applications', 'contract_templates', 'lead_provider_events', 'lead_source_accounts', 'campaign_costs', 'lead_tasks', 'lead_activities', 'leads', 'group_costs', 'overhead_costs', 'teaching_explanations', 'missed_class_reviews', 'hr_case_attachments', 'hr_case_events', 'hr_cases', 'hr_reminders', 'staff_overtime_decisions', 'staff_shift_events',
  'substitutions', 'leave_delegations', 'leave_ledger', 'leave_documents', 'leave_request_events', 'leave_requests', 'leave_types',
  'teacher_qualifications', 'staff_records', 'staff_profiles',
  'pay_correction_requests', 'pay_disbursements', 'pay_adjustments', 'pay_statements', 'pay_periods',
  'audit_events', 'notifications', 'outbox', 'payment_allocations', 'payments', 'invoice_installments', 'invoices',
  'teaching_earnings', 'rate_versions', 'timeline_events', 'attendance_records', 'teaching_session_events',
  'teaching_sessions', 'occurrences', 'schedule_series', 'enrollments', 'groups', 'programs', 'rooms', 'teachers',
  'assistant_queries', 'grade_versions', 'grades', 'submissions', 'learning_files', 'assessment_questions', 'assessments', 'question_bank', 'lessons', 'grading_scales',
  'daily_reports', 'announcement_responses', 'announcements', 'campus_unconfirmed_alerts', 'campus_presence_events', 'student_credentials', 'access_devices', 'messaging_status_events', 'notification_rules', 'notification_templates', 'notification_preferences', 'student_documents', 'student_contacts', 'password_setup_tokens', 'support_access_grants', 'platform_audit_events', 'platform_admins', 'guardian_links', 'students', 'org_counters', 'memberships', 'auth_sessions', 'users', 'campuses', 'organizations',
];

const DEMO_CONTRACT = `Kjo kontratë lidhet ndërmjet {school} dhe {guardian} (prindi/kujdestari) për studentin {student}, i lindur më {dateOfBirth}.
1. Kursi: {program}, grupi {group}, kampusi {campus}. Orari: {schedule}.
2. Tarifa e kursit është {fee}, e paguar në {installments} këste sipas faturës.
3. Shkolla njofton me kohë për çdo ndryshim orari dhe zëvendëson orët e anuluara sipas rregullores.
4. Tërheqja bëhet me shkrim; pagesat për orët e mbajtura nuk kthehen.
5. Të dhënat personale përdoren vetëm për shërbimin arsimor dhe nuk u jepen palëve të treta pa bazë ligjore.
Data: {date}.
(Tekst shembull për pilotin; shkolla e zëvendëson me kontratën e saj të rishikuar nga jurist.)`;

export const DEMO_LEAD_FORM_KEY = 'scantech-demo-inquiry-form-2026';

export async function seed(adminUrl: string, opts: { truncate?: boolean; ownerTotpSecret?: string } = {}): Promise<SeedIds> {
  const ownerTotpSecret = demoOwnerTotpSecret(opts.ownerTotpSecret);
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  const q = async (sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows[0]?.id as string;
  try {
    await client.query('BEGIN');
    if (opts.truncate) await client.query(`TRUNCATE ${TABLES.join(', ')} RESTART IDENTITY CASCADE`);
    const pw = await hashPassword(DEMO_PASSWORD);

    // Demo institutions do not force MFA so the walkthrough stays simple; new institutions do (default true).
    const orgA = await q(`INSERT INTO organizations (slug, name, code, require_mfa_privileged) VALUES ('scantech', 'Scantech Academy', 'SCA', false) RETURNING id`);
    await client.query(`UPDATE organizations SET wallet_mode = 'sandbox' WHERE id = $1`, [orgA]); // requirement 41: simulated money only
    const orgB = await q(`INSERT INTO organizations (slug, name, code, require_mfa_privileged) VALUES ('demo-two', 'Akademia Demo Dy', 'ADD', false) RETURNING id`);
    // Both rows share the transaction time; keep the pilot school first in lists ordered by creation.
    await client.query(`UPDATE organizations SET created_at = created_at + interval '1 second' WHERE id = $1`, [orgB]);
    const campusPristina = await q(`INSERT INTO campuses (org_id, name, timezone) VALUES ($1, 'Prishtinë', 'Europe/Belgrade') RETURNING id`, [orgA]);
    const campusPrizren = await q(`INSERT INTO campuses (org_id, name, timezone) VALUES ($1, 'Prizren', 'Europe/Belgrade') RETURNING id`, [orgA]);
    const campusB = await q(`INSERT INTO campuses (org_id, name, timezone) VALUES ($1, 'Pejë', 'Europe/Belgrade') RETURNING id`, [orgB]);

    const users: Record<string, string> = {};
    const mkUser = async (key: string, email: string, name: string, locale = 'sq') => {
      users[key] = await q(`INSERT INTO users (email, full_name, password_hash, locale) VALUES ($1, $2, $3, $4) RETURNING id`, [email, name, pw, locale]);
      return users[key]!;
    };
    const member = (org: string, user: string, role: string, campus: string | null = null) =>
      client.query(`INSERT INTO memberships (org_id, user_id, role, campus_id) VALUES ($1, $2, $3, $4)`, [org, user, role, campus]);

    await member(orgA, await mkUser('admin', 'admin@scantech.test', 'Blerta Hoxha'), 'org_admin');
    await member(orgA, await mkUser('manager', 'manager@scantech.test', 'Driton Morina'), 'manager');
    // The general manager (director) is explicitly authorized for every campus; branch managers see only their own (DEF-02).
    await client.query(`UPDATE memberships SET all_campuses = true WHERE user_id = $1`, [users.manager]);
    await member(orgA, await mkUser('branchManager', 'prizren.manager@scantech.test', 'Fatmire Kryeziu'), 'manager', campusPrizren);
    await member(orgA, await mkUser('finance', 'finance@scantech.test', 'Arta Shala'), 'finance');
    await client.query(`UPDATE memberships SET all_campuses = true WHERE user_id = $1`, [users.finance]);
    await member(orgA, await mkUser('teacher', 'teacher@scantech.test', 'Arben Krasniqi'), 'teacher');
    await member(orgA, await mkUser('teacher2', 'teacher2@scantech.test', 'Vesa Bytyqi'), 'teacher');
    await member(orgA, await mkUser('guardian', 'guardian@scantech.test', 'Merita Berisha'), 'guardian');
    await member(orgA, await mkUser('guardian2', 'guardian2@scantech.test', 'Ilir Gashi', 'en'), 'guardian');
    // Synthetic phone numbers (not real subscribers) so the sandbox WhatsApp channel has an address.
    await client.query(`UPDATE users SET phone = '+383 44 000 101' WHERE id = $1`, [users.guardian]);
    await client.query(`UPDATE users SET phone = '+383 44 000 102' WHERE id = $1`, [users.guardian2]);
    await member(orgB, await mkUser('adminB', 'admin@demo-two.test', 'Gentiana Rexhepi'), 'org_admin');
    await member(orgB, await mkUser('teacherB', 'teacher@demo-two.test', 'Besnik Hasani'), 'teacher');

    // Platform owner staff: no school membership; school data only via approved support grants.
    await client.query(`INSERT INTO platform_admins (user_id) VALUES ($1)`, [await mkUser('platform', 'owner@platform.test', 'Platform Owner', 'en')]);
    await client.query(`UPDATE users SET mfa_secret_enc = $2, mfa_enabled_at = now() WHERE id = $1`, [users.platform, encryptSecret(ownerTotpSecret)]);

    const teacherArben = await q(`INSERT INTO teachers (org_id, user_id, display_name) VALUES ($1, $2, 'Arben Krasniqi') RETURNING id`, [orgA, users.teacher]);
    const teacherVesa = await q(`INSERT INTO teachers (org_id, user_id, display_name) VALUES ($1, $2, 'Vesa Bytyqi') RETURNING id`, [orgA, users.teacher2]);
    const teacherB = await q(`INSERT INTO teachers (org_id, user_id, display_name) VALUES ($1, $2, 'Besnik Hasani') RETURNING id`, [orgB, users.teacherB]);

    const roomA1 = await q(`INSERT INTO rooms (org_id, campus_id, name, capacity) VALUES ($1, $2, 'Salla 1 (Laborator)', 16) RETURNING id`, [orgA, campusPristina]);
    const roomA2 = await q(`INSERT INTO rooms (org_id, campus_id, name, capacity) VALUES ($1, $2, 'Salla 2', 20) RETURNING id`, [orgA, campusPristina]);
    await q(`INSERT INTO rooms (org_id, campus_id, name, capacity) VALUES ($1, $2, 'Salla Prizren 1', 16) RETURNING id`, [orgA, campusPrizren]);
    const roomB1 = await q(`INSERT INTO rooms (org_id, campus_id, name, capacity) VALUES ($1, $2, 'Klasa A', 16) RETURNING id`, [orgB, campusB]);
    // Verification (requirement 19) stays off until the school turns it on. Synthetic campus point and fixed room codes for demos/tests.
    await q(`UPDATE campuses SET latitude = 42.6629, longitude = 21.1655, radius_m = 150 WHERE id = $1 RETURNING id`, [campusPristina]);
    await q(`UPDATE rooms SET qr_code = 'LABPRS42' WHERE id = $1 RETURNING id`, [roomA1]);
    await q(`UPDATE rooms SET qr_code = 'SALLA2PR' WHERE id = $1 RETURNING id`, [roomA2]);

    const progPy = await q(`INSERT INTO programs (org_id, code, name) VALUES ($1, 'PY', 'Programim në Python') RETURNING id`, [orgA]);
    const progWeb = await q(`INSERT INTO programs (org_id, code, name) VALUES ($1, 'WEB', 'Zhvillim Web') RETURNING id`, [orgA]);
    const progB = await q(`INSERT INTO programs (org_id, code, name) VALUES ($1, 'PY', 'Python') RETURNING id`, [orgB]);
    const groupPython = await q(
      `INSERT INTO groups (org_id, program_id, campus_id, name, capacity, fee_cents) VALUES ($1, $2, $3, 'Python Fillestar A', 16, 30000) RETURNING id`,
      [orgA, progPy, campusPristina],
    );
    await q(`INSERT INTO groups (org_id, program_id, campus_id, name, capacity, fee_cents) VALUES ($1, $2, $3, 'Web Frontend B', 16, 45000) RETURNING id`, [orgA, progWeb, campusPristina]);
    const groupPythonB = await q(
      `INSERT INTO groups (org_id, program_id, campus_id, name, capacity, fee_cents) VALUES ($1, $2, $3, 'Python 1', 16, 25000) RETURNING id`,
      [orgB, progB, campusB],
    );

    const mkStudent = async (org: string, campus: string, num: string, first: string, last: string, dob: string) =>
      q(`INSERT INTO students (org_id, campus_id, student_number, first_name, last_name, date_of_birth) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [org, campus, num, first, last, dob]);
    const studentElira = await mkStudent(orgA, campusPristina, 'SCA-00001', 'Elira', 'Berisha', '2011-04-12');
    const studentDren = await mkStudent(orgA, campusPristina, 'SCA-00002', 'Dren', 'Berisha', '2013-09-03');
    const studentLuan = await mkStudent(orgA, campusPristina, 'SCA-00003', 'Luan', 'Gashi', '2012-01-25');
    // Elira signs in to the student portal with her own account.
    await member(orgA, await mkUser('student', 'student@scantech.test', 'Elira Berisha'), 'student');
    await client.query(`UPDATE students SET user_id = $2 WHERE id = $1`, [studentElira, users.student]);
    const studentOrgB = await mkStudent(orgB, campusB, 'ADD-00001', 'Rina', 'Hasani', '2012-06-30');
    await client.query(`INSERT INTO org_counters (org_id, key, value) VALUES ($1, 'student', 3), ($2, 'student', 1)`, [orgA, orgB]);

    const link = (org: string, student: string, guardian: string, rel: string) =>
      q(`INSERT INTO guardian_links (org_id, student_id, guardian_user_id, relationship, status, is_payer, verified_at, verified_by, verification_method)
         VALUES ($1, $2, $3, $4, 'verified', true, now(), $5, 'existing_contract') RETURNING id`, [org, student, guardian, rel, users.admin]);
    const linkEliraGuardian = await link(orgA, studentElira, users.guardian!, 'mother');
    const linkDrenGuardian = await link(orgA, studentDren, users.guardian!, 'mother');
    await link(orgA, studentLuan, users.guardian2!, 'father');

    // Compensation: EUR 15 per 60 minutes (scenario A) for Arben, EUR 12 per 45 minutes for Vesa (scenario B).
    await client.query(`INSERT INTO rate_versions (org_id, teacher_id, basis, rate_cents, effective_from) VALUES ($1, $2, 'per_60_min', 1500, '2025-01-01')`, [orgA, teacherArben]);
    await client.query(`INSERT INTO rate_versions (org_id, teacher_id, basis, rate_cents, effective_from) VALUES ($1, $2, 'per_45_min', 1200, '2025-01-01')`, [orgA, teacherVesa]);
    await client.query(`INSERT INTO rate_versions (org_id, teacher_id, basis, rate_cents, effective_from) VALUES ($1, $2, 'per_60_min', 2500, '2025-01-01')`, [orgB, teacherB]);

    // HR (requirements 25-28): teachers report to the manager on six-hour days; the manager and finance report to the administrator.
    const profile = (user: string, type: string, manager: string | null, minutes: number, dept: string) => client.query(
      `INSERT INTO staff_profiles (org_id, user_id, staff_type, manager_user_id, department, work_schedule, day_minutes, campus_id, employment_start, contract_type)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, '2024-09-01', 'permanent')`,
      [orgA, user, type, manager, dept, JSON.stringify({ 1: minutes, 2: minutes, 3: minutes, 4: minutes, 5: minutes }), minutes, campusPristina],
    );
    await profile(users.teacher!, 'teacher', users.manager!, 360, 'Mësimdhënia');
    await profile(users.teacher2!, 'teacher', users.manager!, 360, 'Mësimdhënia');
    await profile(users.manager!, 'administrator', users.admin!, 480, 'Drejtoria');
    await profile(users.finance!, 'finance', users.admin!, 480, 'Financat');
    await client.query(`INSERT INTO teacher_qualifications (org_id, teacher_id, program_id) VALUES ($1, $2, $3), ($1, $4, $3)`, [orgA, teacherArben, progPy, teacherVesa]);
    // Staff attendance (29): the manager and finance work 08:00-16:00 shifts and check in; teachers are paid per class and do not.
    const office = JSON.stringify(Object.fromEntries([1, 2, 3, 4, 5].map((d) => [d, { start: '08:00', end: '16:00' }])));
    await client.query(`UPDATE staff_profiles SET tracks_shifts = true, shift_times = $2, shifts_from = (now() AT TIME ZONE 'Europe/Belgrade')::date WHERE org_id = $1 AND user_id = ANY($3)`, [orgA, office, [users.manager, users.finance]]);

    // Admissions intake (34): fixed demo form key and sandbox lead-ad page / WhatsApp number per school.
    await client.query(`UPDATE organizations SET lead_form_key = $2 WHERE id = $1`, [orgA, DEMO_LEAD_FORM_KEY]);
    await client.query(
      `INSERT INTO lead_source_accounts (org_id, provider, external_id, label, created_at) VALUES
         ($1, 'facebook', 'fb-page-scantech', 'Scantech Academy (Facebook)', now()), ($1, 'whatsapp', '38344000111', 'WhatsApp Scantech', now()),
         ($2, 'facebook', 'fb-page-demo-two', 'Akademia Demo Dy (Facebook)', now())`, [orgA, orgB]);

    // Online enrollment (35): version 1 of the enrollment contract. Synthetic text, not legal advice; the school replaces it.
    await client.query(`INSERT INTO contract_templates (org_id, version, title, body, created_by, created_at) VALUES ($1, 1, $2, $3, $4, now())`,
      [orgA, 'Kontrata e regjistrimit (shembull)', DEMO_CONTRACT, users.admin]);

    // Certificates (39): serial prefix SCA, school colour, two sample templates.
    await client.query(`UPDATE organizations SET certificate_prefix = 'SCA', brand_color = '#0f4c81' WHERE id = $1`, [orgA]);
    await client.query(
      `INSERT INTO certificate_templates (org_id, name, kind, title, body, signatories, validity_months, created_by, created_at, updated_at) VALUES
         ($1, 'Certifikatë përfundimi', 'certificate', 'Certifikatë përfundimi',
          'Vërtetohet se {{student}} ka përfunduar me sukses kursin {{program}} ({{group}}) pranë {{school}}, me {{hours}} orë mësimi.',
          $2, 24, $3, now(), now()),
         ($1, 'Diplomë', 'diploma', 'Diplomë', '{{student}} ka përfunduar programin {{program}} në {{school}}.', $4, NULL, $3, now(), now())`,
      [orgA, JSON.stringify([{ name: 'Blerta Hoxha', role: 'Drejtoreshë' }, { name: 'Arben Krasniqi', role: 'Mësues' }]), users.admin,
        JSON.stringify([{ name: 'Blerta Hoxha', role: 'Drejtoreshë' }])]);

    // Subscriptions (49): illustrative catalog; both demo schools run as pilots (no invoices, every module on).
    await ensureCatalog(client);
    await startPilot(client, orgA, 'enterprise', ['branded_app', 'rfid'], new Date());
    await startPilot(client, orgB, 'enterprise', ['branded_app', 'rfid'], new Date());

    await client.query('COMMIT');
    return {
      orgA, orgB, campusPristina, campusPrizren, campusB, roomA1, roomA2, roomB1, groupPython, groupPythonB,
      teacherArben, teacherVesa, teacherB, studentElira, studentDren, studentLuan, studentOrgB,
      linkEliraGuardian, linkDrenGuardian, users, ownerTotpSecret,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}
