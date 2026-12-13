/**
 * Institution templates (requirement 50). Every school shares one core; a template sets terminology, the default
 * grading scale, how the year is divided, the guardianship rule, the billing model and recommended modules.
 * The professional academy is the first complete template (the pilot); the others are defined and selectable as
 * previews until each is checked with a real school of that kind.
 */
import { z } from 'zod';
import type { ModuleCode } from './billing';

export const TEMPLATE_CODES = [
  'professional_academy', 'training_center', 'language_school', 'preschool', 'primary_school', 'secondary_school', 'private_school',
  'university', 'driving_school', 'sports_academy', 'music_academy', 'certification_center', 'online_provider',
] as const;
export type TemplateCode = (typeof TEMPLATE_CODES)[number];

export const TERM_KEYS = ['student', 'students', 'teacher', 'teachers', 'group', 'groups', 'program'] as const;
export type TermKey = (typeof TERM_KEYS)[number];
export type Terms = Record<TermKey, string>;

export const PERIOD_MODELS = ['course_dates', 'school_year_terms', 'semesters', 'monthly', 'exam_sessions'] as const;
export const BILLING_MODELS = ['per_course_installments', 'monthly_tuition', 'per_term', 'per_semester', 'per_exam', 'per_lesson_package'] as const;
export const GUARDIANSHIP = ['required', 'minors', 'none'] as const;
export const GRADING_KINDS = ['numeric_1_5', 'numeric_5_10', 'percentage', 'pass_fail', 'none'] as const;
export type PeriodModel = (typeof PERIOD_MODELS)[number];
export type BillingModel = (typeof BILLING_MODELS)[number];
export type Guardianship = (typeof GUARDIANSHIP)[number];
export type GradingKind = (typeof GRADING_KINDS)[number];

export interface InstitutionTemplate {
  code: TemplateCode;
  status: 'ready' | 'preview';
  terms: { sq: Terms; en: Terms };
  grading: GradingKind;
  period: PeriodModel;
  billing: BillingModel;
  guardianship: Guardianship;
  modules: ModuleCode[];
  plan: string;
}

const T = (student: string, students: string, teacher: string, teachers: string, group: string, groups: string, program: string): Terms =>
  ({ student, students, teacher, teachers, group, groups, program });

export const TEMPLATES: InstitutionTemplate[] = [
  { code: 'professional_academy', status: 'ready', grading: 'numeric_1_5', period: 'course_dates', billing: 'per_course_installments', guardianship: 'minors',
    modules: ['payroll', 'analytics', 'careers'], plan: 'professional',
    terms: { sq: T('Student', 'Studentët', 'Mësues', 'Mësuesit', 'Grup', 'Grupet', 'Kurs'), en: T('Student', 'Students', 'Teacher', 'Teachers', 'Group', 'Groups', 'Course') } },
  { code: 'training_center', status: 'preview', grading: 'pass_fail', period: 'course_dates', billing: 'per_course_installments', guardianship: 'none',
    modules: ['payroll', 'analytics'], plan: 'professional',
    terms: { sq: T('Pjesëmarrës', 'Pjesëmarrësit', 'Trajner', 'Trajnerët', 'Grup', 'Grupet', 'Trajnim'), en: T('Participant', 'Participants', 'Trainer', 'Trainers', 'Group', 'Groups', 'Training') } },
  { code: 'language_school', status: 'preview', grading: 'percentage', period: 'course_dates', billing: 'per_course_installments', guardianship: 'minors',
    modules: ['payroll', 'analytics'], plan: 'professional',
    terms: { sq: T('Student', 'Studentët', 'Mësues', 'Mësuesit', 'Grup', 'Grupet', 'Nivel'), en: T('Student', 'Students', 'Teacher', 'Teachers', 'Group', 'Groups', 'Level') } },
  { code: 'preschool', status: 'preview', grading: 'none', period: 'school_year_terms', billing: 'monthly_tuition', guardianship: 'required',
    modules: ['transport', 'whatsapp'], plan: 'professional',
    terms: { sq: T('Fëmijë', 'Fëmijët', 'Edukatore', 'Edukatoret', 'Grup', 'Grupet', 'Program'), en: T('Child', 'Children', 'Educator', 'Educators', 'Group', 'Groups', 'Programme') } },
  { code: 'primary_school', status: 'preview', grading: 'numeric_1_5', period: 'school_year_terms', billing: 'per_term', guardianship: 'required',
    modules: ['transport', 'whatsapp'], plan: 'business',
    terms: { sq: T('Nxënës', 'Nxënësit', 'Mësues', 'Mësuesit', 'Klasë', 'Klasat', 'Lëndë'), en: T('Pupil', 'Pupils', 'Teacher', 'Teachers', 'Class', 'Classes', 'Subject') } },
  { code: 'secondary_school', status: 'preview', grading: 'numeric_1_5', period: 'semesters', billing: 'per_term', guardianship: 'minors',
    modules: ['transport', 'whatsapp', 'careers'], plan: 'business',
    terms: { sq: T('Nxënës', 'Nxënësit', 'Profesor', 'Profesorët', 'Klasë', 'Klasat', 'Lëndë'), en: T('Student', 'Students', 'Teacher', 'Teachers', 'Class', 'Classes', 'Subject') } },
  { code: 'private_school', status: 'preview', grading: 'numeric_1_5', period: 'school_year_terms', billing: 'monthly_tuition', guardianship: 'required',
    modules: ['transport', 'whatsapp', 'payroll', 'analytics'], plan: 'business',
    terms: { sq: T('Nxënës', 'Nxënësit', 'Mësues', 'Mësuesit', 'Klasë', 'Klasat', 'Lëndë'), en: T('Pupil', 'Pupils', 'Teacher', 'Teachers', 'Class', 'Classes', 'Subject') } },
  { code: 'university', status: 'preview', grading: 'numeric_5_10', period: 'semesters', billing: 'per_semester', guardianship: 'none',
    modules: ['analytics', 'careers', 'payroll'], plan: 'university',
    terms: { sq: T('Student', 'Studentët', 'Profesor', 'Profesorët', 'Grup', 'Grupet', 'Lëndë'), en: T('Student', 'Students', 'Lecturer', 'Lecturers', 'Section', 'Sections', 'Course') } },
  { code: 'driving_school', status: 'preview', grading: 'pass_fail', period: 'course_dates', billing: 'per_lesson_package', guardianship: 'minors',
    modules: ['payroll'], plan: 'starter',
    terms: { sq: T('Kandidat', 'Kandidatët', 'Instruktor', 'Instruktorët', 'Grup', 'Grupet', 'Kategori'), en: T('Candidate', 'Candidates', 'Instructor', 'Instructors', 'Group', 'Groups', 'Category') } },
  { code: 'sports_academy', status: 'preview', grading: 'none', period: 'monthly', billing: 'monthly_tuition', guardianship: 'minors',
    modules: ['whatsapp', 'transport'], plan: 'starter',
    terms: { sq: T('Sportist', 'Sportistët', 'Trajner', 'Trajnerët', 'Ekip', 'Ekipet', 'Program'), en: T('Athlete', 'Athletes', 'Coach', 'Coaches', 'Team', 'Teams', 'Programme') } },
  { code: 'music_academy', status: 'preview', grading: 'none', period: 'monthly', billing: 'per_lesson_package', guardianship: 'minors',
    modules: ['payroll'], plan: 'starter',
    terms: { sq: T('Student', 'Studentët', 'Instruktor', 'Instruktorët', 'Grup', 'Grupet', 'Instrument'), en: T('Student', 'Students', 'Instructor', 'Instructors', 'Group', 'Groups', 'Instrument') } },
  { code: 'certification_center', status: 'preview', grading: 'pass_fail', period: 'exam_sessions', billing: 'per_exam', guardianship: 'none',
    modules: ['analytics'], plan: 'starter',
    terms: { sq: T('Kandidat', 'Kandidatët', 'Vlerësues', 'Vlerësuesit', 'Sesion', 'Sesionet', 'Certifikim'), en: T('Candidate', 'Candidates', 'Assessor', 'Assessors', 'Session', 'Sessions', 'Certification') } },
  { code: 'online_provider', status: 'preview', grading: 'percentage', period: 'course_dates', billing: 'per_course_installments', guardianship: 'none',
    modules: ['analytics', 'ai_assistant'], plan: 'professional',
    terms: { sq: T('Pjesëmarrës', 'Pjesëmarrësit', 'Instruktor', 'Instruktorët', 'Kohortë', 'Kohortat', 'Kurs'), en: T('Learner', 'Learners', 'Instructor', 'Instructors', 'Cohort', 'Cohorts', 'Course') } },
];
export const templateByCode = (code: string) => TEMPLATES.find((t) => t.code === code) ?? TEMPLATES[0]!;

const termSchema = z.string().trim().min(1).max(40);
export const TemplateSettings = z.object({
  /** Per-locale term overrides on top of the template. */
  terms: z.object({ sq: z.object(Object.fromEntries(TERM_KEYS.map((k) => [k, termSchema])) as Record<TermKey, typeof termSchema>).partial(),
    en: z.object(Object.fromEntries(TERM_KEYS.map((k) => [k, termSchema])) as Record<TermKey, typeof termSchema>).partial() }).partial().default({}),
  period: z.enum(PERIOD_MODELS).optional(),
  billing: z.enum(BILLING_MODELS).optional(),
  guardianship: z.enum(GUARDIANSHIP).optional(),
});
export type TemplateSettingsT = z.infer<typeof TemplateSettings>;
export const ApplyTemplateInput = z.object({
  template: z.enum(TEMPLATE_CODES),
  settings: TemplateSettings.default({ terms: {} }),
  /** Make the template's grading scale the school default (existing grades keep their own scale). */
  applyGrading: z.boolean().default(true),
});

export interface EffectiveTemplate {
  code: TemplateCode; status: 'ready' | 'preview'; terms: { sq: Terms; en: Terms };
  grading: GradingKind; period: PeriodModel; billing: BillingModel; guardianship: Guardianship; modules: ModuleCode[]; plan: string;
}
export function effectiveTemplate(code: string, settings: Partial<TemplateSettingsT> | null | undefined): EffectiveTemplate {
  const t = templateByCode(code);
  const s = settings ?? {};
  return {
    ...t,
    terms: { sq: { ...t.terms.sq, ...(s.terms?.sq ?? {}) }, en: { ...t.terms.en, ...(s.terms?.en ?? {}) } },
    period: s.period ?? t.period, billing: s.billing ?? t.billing, guardianship: s.guardianship ?? t.guardianship,
  };
}

/**
 * Interface labels that carry a term. Albanian labels with inflected forms ("Formimi i grupeve") keep the default
 * wording until each has its own declined term; only labels that use the plural noun as-is are replaced.
 */
export function termLabels(terms: Terms): Record<string, string> {
  return {
    'nav.students': terms.students,
    'students.title': terms.students,
  };
}
export function termLabelsEn(terms: Terms): Record<string, string> {
  return { 'nav.students': terms.students, 'students.title': terms.students };
}

/** Is a guardian link expected for this student under the school's rule? */
export function guardianExpected(rule: Guardianship, dateOfBirth: string, today: string): boolean {
  if (rule === 'required') return true;
  if (rule === 'none') return false;
  const [y, m, d] = dateOfBirth.split('-').map(Number) as [number, number, number];
  const [ty, tm, td] = today.split('-').map(Number) as [number, number, number];
  const age = ty - y - (tm < m || (tm === m && td < d) ? 1 : 0);
  return age < 18;
}
