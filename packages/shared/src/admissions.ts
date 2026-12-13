/** Admissions CRM (requirement 34): leads from forms, social lead ads, WhatsApp and manual entry. */
import { z } from 'zod';

export const LEAD_SOURCES = ['web_form', 'facebook', 'instagram', 'whatsapp', 'manual', 'referral', 'walk_in'] as const;
export type LeadSource = (typeof LEAD_SOURCES)[number];
export const LEAD_STAGES = ['new', 'contacted', 'appointment', 'applied', 'enrolled', 'lost'] as const;
export type LeadStage = (typeof LEAD_STAGES)[number];
export const ACTIVITY_KINDS = ['note', 'call', 'email', 'whatsapp', 'sms', 'meeting'] as const;

/** Digits only, with a Kosovo default country code for local numbers (044 123 456 -> 38344123456). */
export function normalizePhone(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let d = raw.replace(/[^\d+]/g, '');
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = `383${d.slice(1)}`;
  d = d.replace(/\D/g, '');
  return d.length >= 7 ? d : null;
}
export const normalizeEmail = (raw: string | null | undefined) => (raw ? raw.trim().toLowerCase() || null : null);

const optText = (max: number) => z.string().trim().max(max).optional().or(z.literal('').transform(() => undefined));
export const LeadInput = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: optText(100),
  email: z.string().trim().email().optional().or(z.literal('').transform(() => undefined)),
  phone: optText(40),
  guardianName: optText(150),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  programId: z.string().uuid().optional(),
  campusId: z.string().uuid().optional(),
  source: z.enum(LEAD_SOURCES).default('manual'),
  campaign: optText(100),
  message: optText(2000),
  consentContact: z.boolean().default(false),
  /** Create even though a matching open lead exists. */
  confirmDuplicate: z.boolean().optional(),
}).refine((v) => v.email || v.phone, { message: 'Give an email or a phone number', path: ['phone'] });
export type LeadInput = z.infer<typeof LeadInput>;

/** Public web form: the school's form key decides the tenant, never a client-supplied id. */
export const PublicLeadInput = z.object({
  formKey: z.string().min(16).max(100),
  firstName: z.string().trim().min(1).max(100),
  lastName: optText(100),
  email: z.string().trim().email().optional().or(z.literal('').transform(() => undefined)),
  phone: optText(40),
  programId: z.string().uuid().optional(),
  campusId: z.string().uuid().optional(),
  campaign: optText(100),
  message: optText(2000),
  consentContact: z.literal(true),
  /** Honeypot: real people leave it empty. */
  website: z.string().max(200).optional(),
}).refine((v) => v.email || v.phone, { message: 'Give an email or a phone number', path: ['phone'] });

/** Sandbox adapter payload for Facebook/Instagram lead ads and WhatsApp (signed with the integration secret). */
export const ProviderLeadWebhook = z.object({
  eventId: z.string().min(1).max(200),
  /** Page id / WhatsApp number id registered by the school. */
  externalId: z.string().min(1).max(100),
  fullName: z.string().trim().min(1).max(200),
  email: z.string().trim().email().optional(),
  phone: z.string().trim().max(40).optional(),
  campaign: z.string().trim().max(100).optional(),
  message: z.string().trim().max(2000).optional(),
});

export const LeadUpdateInput = z.object({
  stage: z.enum(LEAD_STAGES).optional(),
  lostReason: optText(300),
  assignedUserId: z.string().uuid().nullable().optional(),
  programId: z.string().uuid().nullable().optional(),
  campusId: z.string().uuid().nullable().optional(),
}).refine((v) => v.stage !== 'lost' || !!v.lostReason, { message: 'Say why the lead was lost', path: ['lostReason'] })
  .refine((v) => v.stage !== 'enrolled', { message: 'A lead becomes enrolled only by converting it', path: ['stage'] });

export const LeadActivityInput = z.object({
  kind: z.enum(ACTIVITY_KINDS),
  body: z.string().trim().min(1).max(2000),
  /** Outbound messages are recorded and simulated in the pilot; nothing is sent to the person. */
  outbound: z.boolean().default(false),
});

export const LeadTaskInput = z.object({
  kind: z.enum(['reminder', 'appointment']),
  title: z.string().trim().min(2).max(200),
  dueAt: z.string().datetime(),
  assignedUserId: z.string().uuid().optional(),
  campusId: z.string().uuid().optional(),
});

export const ConvertLeadInput = z.object({
  firstName: z.string().trim().min(1).max(100).optional(),
  lastName: z.string().trim().min(1).max(100).optional(),
  dateOfBirth: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  campusId: z.string().uuid(),
  groupId: z.string().uuid().optional(),
  startDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  installments: z.number().int().min(1).max(12).default(1),
  confirmDuplicate: z.boolean().optional(),
}).refine((v) => !v.groupId || !!v.startDate, { message: 'Give a start date for the enrollment', path: ['startDate'] });

export const CampaignCostInput = z.object({
  source: z.enum(LEAD_SOURCES),
  campaign: optText(100),
  month: z.string().regex(/^\d{4}-\d{2}$/),
  amountCents: z.number().int().refine((v) => v !== 0),
  note: z.string().trim().min(3).max(300),
});

export const LeadSourceRegistration = z.object({
  provider: z.enum(['facebook', 'instagram', 'whatsapp']),
  externalId: z.string().trim().min(1).max(100),
  label: z.string().trim().min(2).max(100),
});

export type LeadInputT = z.infer<typeof LeadInput>;
export type PublicLeadInputT = z.infer<typeof PublicLeadInput>;
export type ProviderLeadWebhookT = z.infer<typeof ProviderLeadWebhook>;
export type LeadUpdateInputT = z.infer<typeof LeadUpdateInput>;
export type LeadActivityInputT = z.infer<typeof LeadActivityInput>;
export type LeadTaskInputT = z.infer<typeof LeadTaskInput>;
export type ConvertLeadInputT = z.infer<typeof ConvertLeadInput>;
export type CampaignCostInputT = z.infer<typeof CampaignCostInput>;
export type LeadSourceRegistrationT = z.infer<typeof LeadSourceRegistration>;

export interface LeadRow {
  id: string; number: string; source: LeadSource; campaign: string | null;
  firstName: string; lastName: string | null; email: string | null; phone: string | null;
  programId: string | null; programName: string | null; campusId: string | null; campusName: string | null;
  stage: LeadStage; lostReason: string | null; assignedUserId: string | null; assignedName: string | null;
  studentId: string | null; createdAt: string; updatedAt: string;
  nextTaskAt: string | null; openTasks: number;
}
export interface LeadActivity { id: string; kind: string; body: string | null; outbound: boolean; simulated: boolean; data: Record<string, unknown>; actorName: string | null; at: string }
export interface LeadTask { id: string; kind: 'reminder' | 'appointment'; title: string; dueAt: string; campusId: string | null; assignedUserId: string | null; assignedName: string | null; doneAt: string | null }
export interface LeadDetail extends LeadRow {
  guardianName: string | null; dateOfBirth: string | null; consentContact: boolean; convertedAt: string | null;
  activities: LeadActivity[]; tasks: LeadTask[];
  /** Existing students with the same email or phone, so staff link instead of re-entering. */
  matchingStudents: { id: string; studentNumber: string; name: string }[];
}
export interface AdmissionsReportRow { source: string; campaign: string | null; leads: number; converted: number; lost: number; costCents: number; costPerLeadCents: number | null; costPerEnrollmentCents: number | null }
export interface AdmissionsReport { from: string; to: string; pipeline: Record<LeadStage, number>; rows: AdmissionsReportRow[]; totals: { leads: number; converted: number; costCents: number; conversionRate: number | null }; avgDaysToEnroll: number | null }
