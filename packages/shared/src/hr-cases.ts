/**
 * Employee self-service (requirement 32): one request type with an ID, owner, status, timestamps,
 * attachments and history. Concerns and resignations are sensitive: only the requester, the owner
 * and people with restricted HR access see them.
 */
import { z } from 'zod';
import { isoDate, uuid } from './schemas';

export const HR_CASE_CATEGORIES = [
  'schedule_change', 'shift_swap', 'time_correction', 'overtime', 'advance', 'pay_review',
  'employment_letter', 'document', 'equipment', 'training', 'concern', 'resignation',
] as const;
export type HrCaseCategory = (typeof HR_CASE_CATEGORIES)[number];

export const SENSITIVE_CASE_CATEGORIES: readonly HrCaseCategory[] = ['concern', 'resignation'];
export const PAY_CASE_CATEGORIES: readonly HrCaseCategory[] = ['advance', 'pay_review', 'overtime'];
/** Handled by the person's manager when they have one. */
export const MANAGER_CASE_CATEGORIES: readonly HrCaseCategory[] = ['schedule_change', 'shift_swap', 'time_correction'];

export const HR_CASE_STATUSES = ['open', 'in_progress', 'waiting_requester', 'resolved', 'rejected', 'withdrawn'] as const;
export type HrCaseStatus = (typeof HR_CASE_STATUSES)[number];
export const CLOSED_CASE_STATUSES: readonly HrCaseStatus[] = ['resolved', 'rejected', 'withdrawn'];

const Attachment = z.object({ filename: z.string().min(1).max(200), contentType: z.string().min(3).max(100), dataBase64: z.string().min(4) });

export const HrCaseInput = z.object({
  category: z.enum(HR_CASE_CATEGORIES),
  subject: z.string().trim().min(3).max(200),
  details: z.string().trim().max(5000).default(''),
  relatedUserId: uuid.optional(),
  relatedDate: isoDate.optional(),
  amountCents: z.number().int().positive().max(100_000_00).optional(),
  attachment: Attachment.optional(),
}).refine((c) => c.category !== 'shift_swap' || (c.relatedUserId && c.relatedDate), { message: 'Name the colleague and the date to swap', path: ['relatedUserId'] })
  .refine((c) => c.category !== 'advance' || c.amountCents, { message: 'Give the amount', path: ['amountCents'] });
export type HrCaseInput = z.infer<typeof HrCaseInput>;

export const HrCaseCommentInput = z.object({
  note: z.string().trim().min(1).max(5000),
  /** Visible only to the owner and HR, never to the requester. */
  internal: z.boolean().default(false),
  attachment: Attachment.optional(),
});

export const HrCaseStatusInput = z.object({
  status: z.enum(['in_progress', 'waiting_requester', 'resolved', 'rejected']),
  note: z.string().trim().max(5000).optional(),
}).refine((s) => !['resolved', 'rejected', 'waiting_requester'].includes(s.status) || (s.note && s.note.length >= 3), { message: 'Explain the decision or what is needed', path: ['note'] });

export const HrCaseAssignInput = z.object({ ownerUserId: uuid, note: z.string().trim().max(500).optional() });
export const HrCaseCounterpartInput = z.object({ accept: z.boolean(), note: z.string().trim().max(500).optional() });
