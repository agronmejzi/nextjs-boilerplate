/**
 * Role-based permissions. The API enforces these; the UI only uses them to
 * hide actions. Record-level scoping (own sessions, linked children, own pay)
 * is enforced additionally in services and by row-level security.
 */
export const ROLES = ['org_admin', 'manager', 'teacher', 'finance', 'guardian', 'student', 'support', 'employer'] as const;
export type Role = (typeof ROLES)[number];

export const PERMISSIONS = [
  'students.read',
  'students.write',
  'guardians.verify',
  'groups.read',
  'groups.write',
  'enrollments.write',
  'schedule.read',
  'schedule.write',
  'sessions.operate_own',
  'sessions.read_all',
  'attendance.confirm_own',
  'teaching.approve',
  'finance.read',
  'finance.write',
  'compensation.read_all',
  'compensation.read_own',
  'compensation.rates.write',
  'timeline.read_linked',
  'notifications.read_all',
  /** Rules, templates, failed-delivery queue, retries and corrections. */
  'notifications.manage',
  'audit.read',
  'support.approve',
  /** Campus presence: view, manual check-in/out, corrections. */
  'campus.attendance',
  /** Register scanners/access systems and issue student cards and QR codes. */
  'campus.devices',
  /** Medical and other sensitive student documents. Separate from general student access. */
  'students.documents.sensitive',
  /** Institutional dashboard (requirement 06). Finance figures also need finance.read. */
  'dashboard.read',
  /** Publish announcements, events and emergencies (requirements 14, 15). */
  'announcements.write',
  /** Lessons, materials, assessments and grades for the groups the teacher teaches (requirement 07). */
  'learning.teach',
  /** Same, for every group of the school, plus grading scales. */
  'learning.manage_all',
  /** Read lessons, assessments and grades of every group (no editing). */
  'learning.read_all',
  /** A student hands in their own work and takes quizzes. */
  'learning.submit',
  /** Read-only assistant (requirement 11). Each question is also checked against the permission of the data it reads. */
  'assistant.use',
  /** Lock pay months, record adjustments and disbursements, resolve correction requests, export statements (requirement 22). */
  'payroll.manage',
  /** Staff directory, profiles (without restricted records) and the leave calendar (requirements 25, 26). */
  'hr.read',
  /** Edit staff profiles and records, leave types, balance adjustments; final leave decisions. */
  'hr.manage',
  /** Disciplinary records. */
  'hr.restricted',
  /** Medical leave details and documents. Separate from general HR access. */
  'hr.medical',
  /** Request own leave (every staff member). */
  'leave.request',
  /** Find, propose and track substitute teachers (requirement 28). */
  'substitution.manage',
  /** Admissions CRM: leads, pipeline, appointments, conversion and campaign costs (requirement 34). */
  'admissions.manage',
  /** Student support flags, evidence corrections, meetings and follow-ups (requirement 38). */
  'support.manage',
  /** Certificate templates, issuing, revocation and renewal (requirement 39). */
  'certificates.manage',
  /** Assets, loans, maintenance and consumable stock (requirement 42). */
  'assets.manage',
  /** Own tasks: see, create for oneself, update, comment (every staff member). */
  'tasks.use',
  /** All tasks and objectives: assign to others, board of everyone, weekly reports (requirement 43). */
  'tasks.manage',
  /** Answer surveys sent to oneself and submit complaints or suggestions (every member). */
  'quality.participate',
  /** Surveys, results, complaint handling, actions and branch trends (requirement 44). */
  'quality.manage',
  /** The school's own subscription: plan, modules, usage, invoices and change requests (requirement 49). Administrators only. */
  'subscription.manage',
  /** Institution template, terminology, guardianship rule and year structure (requirement 50). Administrators only. */
  'organization.configure',
  /** Vehicles, drivers, routes, assignments, trips and fares (requirement 40). Drivers operate their own trips without it. */
  'transport.manage',
  /** Wallet point of sale, refunds, limits, mode and reconciliation (requirement 41). */
  'wallet.manage',
  /** Verify employers, oversee vacancies and applications, placement reporting (requirement 45). */
  'careers.manage',
  /** Employer accounts: own profile, vacancies and the applications sent to them, nothing else (requirement 45). */
  'careers.employer',
  /** Students: career profile, vacancies, applications and voluntary credential sharing (requirement 45). */
  'careers.apply',
  /** School website: draft, preview, publish, assets and domains (requirement 47). */
  'site.manage',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL = [...PERMISSIONS];

export const ROLE_PERMISSIONS: Record<Role, readonly Permission[]> = {
  org_admin: ALL.filter((p) => !['sessions.operate_own', 'attendance.confirm_own', 'timeline.read_linked', 'compensation.read_own', 'learning.teach', 'learning.submit', 'careers.employer', 'careers.apply'].includes(p)),
  manager: [
    'site.manage',
    'careers.manage',
    'transport.manage',
    'admissions.manage',
    'support.manage',
    'certificates.manage',
    'assets.manage',
    'tasks.use',
    'tasks.manage',
    'quality.participate',
    'quality.manage',
    'students.read',
    'groups.read',
    'schedule.read',
    'sessions.read_all',
    'teaching.approve',
    'compensation.read_all',
    'notifications.read_all',
    'audit.read',
    'campus.attendance',
    'dashboard.read',
    'announcements.write',
    'learning.read_all',
    'assistant.use',
    'hr.read',
    'leave.request',
    'substitution.manage',
  ],
  teacher: ['groups.read', 'schedule.read', 'sessions.operate_own', 'attendance.confirm_own', 'compensation.read_own', 'learning.teach', 'leave.request', 'tasks.use', 'quality.participate'],
  finance: ['wallet.manage', 'students.read', 'groups.read', 'finance.read', 'finance.write', 'compensation.read_all', 'compensation.rates.write', 'assistant.use', 'payroll.manage', 'leave.request', 'tasks.use', 'quality.participate'],
  guardian: ['timeline.read_linked', 'quality.participate'],
  student: ['timeline.read_linked', 'learning.submit', 'quality.participate', 'careers.apply'],
  /** External employer contacts invited by the school (requirement 45). Limited to /v1/careers/employer in authenticate(). */
  employer: ['careers.employer'],
  /**
   * Platform support staff inside a school, only through an approved,
   * time-limited grant (requirement 10). Read-only and audited per request.
   */
  support: ['students.read', 'groups.read', 'schedule.read', 'sessions.read_all', 'audit.read'],
};

export function can(roles: readonly Role[], permission: Permission): boolean {
  return roles.some((r) => ROLE_PERMISSIONS[r].includes(permission));
}
