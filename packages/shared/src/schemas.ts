/**
 * Shared API contract: request validation schemas used by the API, the web
 * app and the mobile app. Response shapes are documented in docs/API.md and
 * typed in ./contract.ts.
 */
import { z } from 'zod';
import { VerificationSignals } from './verification';
import { RATE_BASES, ROUNDING_RULES } from './compensation';

export const uuid = z.string().uuid();
export const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Expected YYYY-MM-DD');
const localTime = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Expected HH:MM');

export const LoginInput = z.object({
  email: z.string().email(),
  password: z.string().min(1),
});

export const UploadDocumentInput = z.object({
  kind: z.enum(['photo', 'id_document', 'contract', 'medical', 'other']),
  filename: z.string().trim().min(1).max(200),
  contentType: z.enum(['image/jpeg', 'image/png', 'application/pdf']),
  /** File content, base64. Limit 5 MB after decoding. */
  dataBase64: z.string().min(4).max(7_000_000),
});

export const StudentContactInput = z.object({
  name: z.string().trim().min(1).max(200),
  relationship: z.string().trim().min(1).max(100),
  phone: z.string().trim().min(5).max(40),
  isEmergency: z.boolean().default(true),
  priority: z.number().int().min(1).max(9).default(1),
});

export const StudentImportInput = z.object({
  csv: z.string().min(1).max(2_000_000),
  /** Also create rows flagged as possible duplicates of existing students. */
  includeDuplicates: z.boolean().default(false),
});

export const CreateDeviceInput = z.object({
  campusId: uuid,
  name: z.string().trim().min(1).max(100),
  kind: z.enum(['qr', 'rfid', 'nfc', 'access_system']),
  directionMode: z.enum(['entry', 'exit', 'both']),
});

export const IssueCredentialInput = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('qr') }),
  z.object({ kind: z.enum(['rfid', 'nfc']), value: z.string().trim().min(4).max(64), label: z.string().trim().max(60).optional() }),
]);

/** One event from a scanner or access system. Batches cover devices that were offline. */
export const DeviceScanInput = z.object({
  events: z.array(z.object({
    deviceEventId: z.string().min(1).max(100),
    credential: z.string().min(4).max(200),
    direction: z.enum(['entry', 'exit']).optional(),
    occurredAt: z.string().datetime(),
  })).min(1).max(500),
});

export const ManualPresenceInput = z.object({
  studentId: uuid,
  campusId: uuid,
  direction: z.enum(['entry', 'exit']),
  /** When it happened, if recorded afterwards. Defaults to now. */
  occurredAt: z.string().datetime().optional(),
  note: z.string().trim().max(300).optional(),
});

export const VoidPresenceInput = z.object({ reason: z.string().trim().min(3).max(300) });

export const AnnouncementInput = z.object({
  kind: z.enum(['announcement', 'event', 'meeting', 'training', 'policy', 'decision', 'emergency', 'trip', 'contest', 'sports', 'cultural', 'test']),
  audience: z.enum(['teachers', 'staff', 'guardians', 'everyone']),
  title: z.string().trim().min(2).max(200),
  body: z.string().trim().min(1).max(5000),
  campusId: uuid.optional(),
  startsAt: z.string().datetime().optional(),
  endsAt: z.string().datetime().optional(),
  important: z.boolean().default(false),
  requiresAck: z.boolean().default(false),
  rsvp: z.boolean().default(false),
});

export const AnnouncementResponseInput = z.object({
  acknowledge: z.boolean().optional(),
  rsvp: z.enum(['yes', 'no', 'maybe']).optional(),
});

export const DashboardQuery = z.object({
  from: isoDate,
  to: isoDate,
  campusId: uuid.optional(),
  programId: uuid.optional(),
}).refine((v) => v.from <= v.to, { message: 'from must not be after to', path: ['to'] });

export const MfaCodeInput = z.object({ code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code') });

export const SetPasswordInput = z.object({
  token: z.string().min(20).max(200),
  password: z.string().min(10, 'Use at least 10 characters').max(200),
});

export const StudentStatus = z.enum(['active', 'suspended', 'withdrawn', 'graduated']);

export const CreateStudentInput = z.object({
  firstName: z.string().trim().min(1).max(100),
  lastName: z.string().trim().min(1).max(100),
  dateOfBirth: isoDate,
  email: z.string().email().optional().or(z.literal('').transform(() => undefined)),
  phone: z.string().trim().max(40).optional(),
  campusId: uuid,
  /** Explicitly confirm creation when the duplicate check found possible matches. */
  confirmDuplicate: z.boolean().optional(),
});

export const GuardianRelationship = z.enum(['mother', 'father', 'legal_guardian', 'other']);

export const CreateGuardianLinkInput = z.object({
  guardianEmail: z.string().email(),
  guardianName: z.string().trim().min(1).max(200),
  guardianPhone: z.string().trim().max(40).optional(),
  relationship: GuardianRelationship,
  isPayer: z.boolean().default(false),
});

export const VerifyGuardianLinkInput = z.object({
  /** How staff verified the relationship, recorded in the audit log. */
  method: z.enum(['id_document_checked', 'in_person', 'existing_contract']),
  note: z.string().max(500).optional(),
});

export const EnrollInput = z.object({
  groupId: uuid,
  startDate: isoDate,
  /** Number of equal installments for the invoice that enrollment creates. */
  installments: z.number().int().min(1).max(12).default(1),
});

export const CreateScheduleSeriesInput = z
  .object({
    groupId: uuid,
    teacherId: uuid,
    roomId: uuid,
    weekday: z.number().int().min(1).max(7), // ISO weekday, 1 = Monday
    startTime: localTime,
    endTime: localTime,
    plannedBreakMinutes: z.number().int().min(0).max(120).default(0),
    effectiveFrom: isoDate,
    effectiveTo: isoDate,
  })
  .refine((v) => v.startTime < v.endTime, { message: 'endTime must be after startTime', path: ['endTime'] })
  .refine((v) => v.effectiveFrom <= v.effectiveTo, { message: 'effectiveTo must not be before effectiveFrom', path: ['effectiveTo'] });

export const SessionActionInput = z.object({
  action: z.enum(['start', 'pause', 'resume', 'end']),
  /** Client-generated key so retries never double-apply an action. */
  idempotencyKey: z.string().min(8).max(100),
  /** Manual exception route (requirement 19): starting outside the allowed window needs a reason and goes to review. */
  manualExceptionReason: z.string().trim().min(5).max(500).optional(),
  /** Optional proof of presence (requirement 19) when the school has verification turned on. */
  verification: VerificationSignals.optional(),
});

export const AttendanceStatus = z.enum(['present', 'late', 'absent']);

export const ConfirmAttendanceInput = z.object({
  records: z
    .array(z.object({ studentId: uuid, status: AttendanceStatus }))
    .min(1),
});

export const ApproveSessionInput = z.object({
  /** Required when the record has exceptions (needs_review). */
  note: z.string().trim().max(500).optional(),
});

export const RejectSessionInput = z.object({
  note: z.string().trim().min(3).max(500),
});

export const RecordPaymentInput = z.object({
  invoiceId: uuid,
  amountCents: z.number().int().positive(),
  method: z.enum(['cash', 'bank_transfer']),
  receivedOn: isoDate,
  reference: z.string().max(100).optional(),
  idempotencyKey: z.string().min(8).max(100),
});

export const ReversePaymentInput = z.object({
  amountCents: z.number().int().positive(),
  reason: z.string().min(3).max(500),
  idempotencyKey: z.string().min(8).max(100),
});

export const CreateRateVersionInput = z.object({
  teacherId: uuid,
  groupId: uuid.optional(),
  basis: z.enum(RATE_BASES),
  rateCents: z.number().int().nonnegative(),
  effectiveFrom: isoDate,
  breakPaid: z.boolean().default(false),
  rounding: z.enum(ROUNDING_RULES).default('none'),
  includedMinutes: z.number().int().min(0).max(100_000).optional(),
  overtimeRateCents: z.number().int().min(0).optional(),
  shareBasisPoints: z.number().int().min(1).max(10_000).optional(),
  revenueBasis: z.enum(['collected', 'earned']).default('collected'),
  /** Treatment of a class cancelled late: pay the planned minutes when cancelled less than this many hours before start. */
  lateCancelPaid: z.boolean().default(false),
  lateCancelHours: z.number().int().min(1).max(168).default(24),
}).superRefine((v, ctx) => {
  if (v.basis !== 'revenue_share' && v.rateCents <= 0) ctx.addIssue({ code: 'custom', path: ['rateCents'], message: 'Rate must be positive' });
  if (v.basis === 'base_plus_overtime' && (v.includedMinutes == null || v.overtimeRateCents == null)) {
    ctx.addIssue({ code: 'custom', path: ['includedMinutes'], message: 'Base plus overtime needs included minutes and an overtime rate' });
  }
  if (v.basis === 'revenue_share' && v.shareBasisPoints == null) ctx.addIssue({ code: 'custom', path: ['shareBasisPoints'], message: 'Revenue share needs a percentage' });
  if ((v.basis === 'revenue_share' || v.basis === 'per_completed_course') && !v.groupId) {
    ctx.addIssue({ code: 'custom', path: ['groupId'], message: 'This basis applies to one group' });
  }
});

export const ClosureInput = z
  .object({
    title: z.string().trim().min(2).max(200),
    startsOn: isoDate,
    endsOn: isoDate,
    campusId: uuid.optional(),
  })
  .refine((v) => v.startsOn <= v.endsOn, { message: 'endsOn must not be before startsOn', path: ['endsOn'] });

export const MoveOccurrenceInput = z
  .object({
    localDate: isoDate,
    startTime: localTime,
    endTime: localTime,
    roomId: uuid.optional(),
    reason: z.string().trim().min(3).max(500),
  })
  .refine((v) => v.startTime < v.endTime, { message: 'endTime must be after startTime', path: ['endTime'] });

export const OnboardOrganizationInput = z.object({
  slug: z.string().regex(/^[a-z0-9-]{2,40}$/),
  name: z.string().trim().min(2).max(200),
  code: z.string().regex(/^[A-Z]{2,6}$/),
  campusName: z.string().trim().min(1).max(200),
  timezone: z.string().min(3).max(64).default('Europe/Belgrade'),
  adminEmail: z.string().email(),
  adminName: z.string().trim().min(1).max(200),
  /** Plan for the trial (requirement 49). */
  planCode: z.string().min(1).max(32).default('professional'),
  /** Institution template (requirement 50). */
  template: z.string().min(1).max(40).default('professional_academy'),
});

export const OrgStatusChangeInput = z.object({ reason: z.string().trim().min(3).max(500) });

export const SupportRequestInput = z.object({
  orgId: uuid,
  reason: z.string().trim().min(5).max(500),
  minutes: z.number().int().min(15).max(480).default(60),
});

/** Sandbox card provider webhook body (signed with HMAC-SHA256). */
export const SandboxPaymentWebhook = z.object({
  eventId: z.string().min(1),
  type: z.literal('payment.succeeded'),
  orgSlug: z.string().min(1),
  invoiceId: uuid,
  amountCents: z.number().int().positive(),
  occurredAt: z.string().datetime(),
});

export type LoginInput = z.infer<typeof LoginInput>;
export type CreateStudentInput = z.infer<typeof CreateStudentInput>;
export type CreateGuardianLinkInput = z.infer<typeof CreateGuardianLinkInput>;
export type VerifyGuardianLinkInput = z.infer<typeof VerifyGuardianLinkInput>;
export type EnrollInput = z.infer<typeof EnrollInput>;
export type CreateScheduleSeriesInput = z.infer<typeof CreateScheduleSeriesInput>;
export type SessionActionInput = z.infer<typeof SessionActionInput>;
export type ConfirmAttendanceInput = z.infer<typeof ConfirmAttendanceInput>;
export type ApproveSessionInput = z.infer<typeof ApproveSessionInput>;
export type RejectSessionInput = z.infer<typeof RejectSessionInput>;
export type RecordPaymentInput = z.infer<typeof RecordPaymentInput>;
export type ReversePaymentInput = z.infer<typeof ReversePaymentInput>;
export type CreateRateVersionInput = z.infer<typeof CreateRateVersionInput>;
export type OnboardOrganizationInput = z.infer<typeof OnboardOrganizationInput>;
export type SupportRequestInput = z.infer<typeof SupportRequestInput>;
export type SandboxPaymentWebhook = z.infer<typeof SandboxPaymentWebhook>;
export type UploadDocumentInput = z.infer<typeof UploadDocumentInput>;
export type StudentContactInput = z.infer<typeof StudentContactInput>;
export type StudentImportInput = z.infer<typeof StudentImportInput>;
export type CreateDeviceInput = z.infer<typeof CreateDeviceInput>;
export type IssueCredentialInput = z.infer<typeof IssueCredentialInput>;
export type DeviceScanInput = z.infer<typeof DeviceScanInput>;
export type ManualPresenceInput = z.infer<typeof ManualPresenceInput>;
export type AnnouncementInput = z.infer<typeof AnnouncementInput>;
export type DashboardQuery = z.infer<typeof DashboardQuery>;
