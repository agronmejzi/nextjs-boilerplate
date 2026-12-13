/** Online enrollment (requirement 35): application wizard, versioned contracts, electronic signature. */
import { z } from 'zod';

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const opt = (max: number) => z.string().trim().max(max).optional().or(z.literal('').transform(() => undefined));

export const APPLICATION_STEPS = ['student', 'guardian', 'course', 'documents', 'contract', 'payment', 'done'] as const;
export const APPLICATION_STATUSES = ['draft', 'review', 'completed', 'rejected'] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];
export const SIGNER_RELATIONSHIPS = ['self', 'mother', 'father', 'legal_guardian', 'other'] as const;
export const ADULT_AGE = 18;

export const StartApplicationInput = z.object({
  formKey: z.string().min(16).max(100),
  email: z.string().trim().email().max(200),
  phone: opt(40),
  consentContact: z.literal(true),
  website: z.string().max(200).optional(),
});

export const ResumeApplicationInput = z.object({
  formKey: z.string().min(16).max(100),
  email: z.string().trim().email(),
  code: z.string().trim().min(6).max(20),
});

export const AvailabilitySlot = z.object({ weekday: z.number().int().min(1).max(7), from: hhmm, to: hhmm })
  .refine((s) => s.to > s.from, { message: 'End after start', path: ['to'] });
export type AvailabilitySlot = z.infer<typeof AvailabilitySlot>;

export const ApplicationPatch = z.object({
  step: z.enum(APPLICATION_STEPS).optional(),
  student: z.object({
    firstName: z.string().trim().min(1).max(100),
    lastName: z.string().trim().min(1).max(100),
    dateOfBirth: isoDate,
    email: z.string().trim().email().optional().or(z.literal('').transform(() => undefined)),
    phone: opt(40),
  }).optional(),
  guardian: z.object({
    fullName: z.string().trim().min(3).max(150),
    email: z.string().trim().email(),
    phone: z.string().trim().min(6).max(40),
    relationship: z.enum(['mother', 'father', 'legal_guardian', 'other']),
  }).nullable().optional(),
  preferences: z.object({
    programId: z.string().uuid().optional(),
    campusId: z.string().uuid().optional(),
    groupId: z.string().uuid().nullable().optional(),
    availability: z.array(AvailabilitySlot).max(14).default([]),
    notes: opt(1000),
  }).optional(),
  installments: z.number().int().min(1).max(12).optional(),
});
export type ApplicationPatch = z.infer<typeof ApplicationPatch>;

export const ApplicationDocumentInput = z.object({
  kind: z.enum(['photo', 'id_document', 'other']),
  filename: z.string().trim().min(1).max(200),
  contentType: z.enum(['image/jpeg', 'image/png', 'application/pdf']),
  dataBase64: z.string().min(4).max(7_000_000),
});

export const SignContractInput = z.object({
  signerName: z.string().trim().min(3).max(150),
  relationship: z.enum(SIGNER_RELATIONSHIPS),
  agree: z.literal(true),
  /** SHA-256 of the contract text the signer saw; a changed text must be read again. */
  contractSha256: z.string().regex(/^[0-9a-f]{64}$/),
});

export const SubmitApplicationInput = z.object({ paymentChoice: z.enum(['card_sandbox', 'at_school']) });

export const ContractTemplateInput = z.object({
  title: z.string().trim().min(3).max(200),
  body: z.string().trim().min(50).max(20000),
});

export const CompleteApplicationInput = z.object({
  groupId: z.string().uuid().optional(),
  /** Link the application to a student already on record instead of creating one. */
  existingStudentId: z.string().uuid().optional(),
  confirmDuplicate: z.boolean().optional(),
});
export const RejectApplicationInput = z.object({ reason: z.string().trim().min(3).max(500) });

/** Whole years between a date of birth and a day (both YYYY-MM-DD). */
export function ageOn(dateOfBirth: string, day: string): number {
  const [by, bm, bd] = dateOfBirth.split('-').map(Number) as [number, number, number];
  const [y, m, d] = day.split('-').map(Number) as [number, number, number];
  return y - by - (m < bm || (m === bm && d < bd) ? 1 : 0);
}

export interface GroupSlot { weekday: number; start: string; end: string }
/** True when every weekly class of the group lies inside one of the given availability slots. */
export function fitsAvailability(slots: GroupSlot[], availability: AvailabilitySlot[]): boolean {
  if (!availability.length || !slots.length) return false;
  return slots.every((s) => availability.some((a) => a.weekday === s.weekday && a.from <= s.start && a.to >= s.end));
}

/** Fills {placeholders} in a contract body; unknown names stay visible so a missing value is noticed. */
export function renderContract(body: string, values: Record<string, string>): string {
  return body.replace(/\{(\w+)\}/g, (m, k: string) => (k in values ? values[k]! : m));
}

export interface EnrollmentGroupOption {
  id: string; name: string; programId: string; programName: string; campusId: string; campusName: string;
  feeCents: number; capacity: number; seatsLeft: number; slots: GroupSlot[]; startsOn: string | null; endsOn: string | null;
}
export interface EnrollmentOptions {
  school: string;
  programs: { id: string; name: string }[];
  campuses: { id: string; name: string }[];
  groups: EnrollmentGroupOption[];
  contractVersion: number | null;
  maxInstallments: number;
}
export interface ApplicationView {
  id: string; number: string; status: ApplicationStatus; reviewReason: string | null; step: string;
  email: string; phone: string | null; data: ApplicationPatch; installments: number; paymentChoice: string | null;
  groupId: string | null; signedAt: string | null; signerName: string | null; contractVersion: number | null;
  minor: boolean | null; documents: { id: string; kind: string; filename: string; sizeBytes: number }[];
  result: null | { studentNumber: string; invoiceNumber: string | null; totalCents: number; installments: { seq: number; dueDate: string; amountCents: number }[];
    outstandingCents: number; schedule: string; groupName: string; accountEmail: string | null };
  expiresAt: string;
}
