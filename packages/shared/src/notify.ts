/**
 * Notification rule catalog (requirements 09, 12, 18). Each school can change
 * channels, urgency, escalation and on/off per event and audience; anything it
 * has not changed falls back to these defaults.
 */
import { z } from 'zod';

export const CHANNELS = ['in_app', 'email', 'whatsapp', 'sms'] as const;
export type Channel = (typeof CHANNELS)[number];

/** staff: one named staff member (the payload names them), e.g. a teacher's own pay statement. */
export const AUDIENCES = ['guardians', 'managers', 'staff'] as const;
export type Audience = (typeof AUDIENCES)[number];

export const URGENCIES = ['normal', 'high', 'emergency'] as const;
export type Urgency = (typeof URGENCIES)[number];

export interface EventDefinition {
  type: string;
  audience: Audience;
  channels: Channel[];
  urgency: Urgency;
  /** Minutes without a "read" before managers are alerted; null = no escalation. */
  escalateAfterMinutes: number | null;
  /** false: the event is in the matrix but nothing emits it yet (later phase). */
  emitted: boolean;
  /** Placeholders a template for this event may use. */
  placeholders: string[];
}

// Spec 12: by default WhatsApp AND email plus in-app for every enabled child activity. SMS is optional.
const PARENT: Channel[] = ['in_app', 'email', 'whatsapp'];
const STAFF: Channel[] = ['in_app', 'email'];
const CLASS = ['child', 'group', 'room', 'time'];

export const NOTIFICATION_EVENTS: EventDefinition[] = [
  { type: 'class_started', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: CLASS },
  { type: 'class_ended', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: CLASS },
  { type: 'attendance_present', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: CLASS },
  { type: 'attendance_late', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: CLASS },
  { type: 'attendance_absent', audience: 'guardians', channels: PARENT, urgency: 'high', escalateAfterMinutes: 60, emitted: true, placeholders: CLASS },
  { type: 'class_cancelled', audience: 'guardians', channels: PARENT, urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: [...CLASS, 'reason'] },
  { type: 'payment_recorded', audience: 'guardians', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'amount'] },
  { type: 'campus_entry', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'time', 'campus'] },
  { type: 'campus_exit', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'time', 'campus'] },
  { type: 'campus_unconfirmed', audience: 'guardians', channels: PARENT, urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'group', 'time', 'campus', 'entered'] },
  { type: 'grade_published', audience: 'guardians', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'group'] },
  { type: 'homework_assigned', audience: 'guardians', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'group'] },
  { type: 'test_scheduled', audience: 'guardians', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'group', 'time'] },
  { type: 'grade_corrected', audience: 'guardians', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'group', 'reason'] },
  { type: 'schedule_changed', audience: 'guardians', channels: PARENT, urgency: 'high', escalateAfterMinutes: null, emitted: false, placeholders: CLASS },
  { type: 'school_event', audience: 'guardians', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'time'] },
  { type: 'holiday', audience: 'guardians', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: false, placeholders: ['title', 'time'] },
  { type: 'discipline_note', audience: 'guardians', channels: ['in_app', 'email'], urgency: 'high', escalateAfterMinutes: null, emitted: false, placeholders: ['child'] },
  { type: 'meeting_invite', audience: 'guardians', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: false, placeholders: ['child', 'time'] },
  { type: 'emergency', audience: 'guardians', channels: ['in_app', 'email', 'whatsapp', 'sms'], urgency: 'emergency', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  { type: 'daily_report', audience: 'guardians', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'date', 'link'] },
  // Managers (spec 09: missed teaching sessions, new enrollments, payment reversals).
  { type: 'session_missed', audience: 'managers', channels: STAFF, urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: ['group', 'room', 'time', 'teacher'] },
  { type: 'enrollment_created', audience: 'managers', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'group'] },
  // Leave and substitution (requirements 26, 28). Messages never carry the leave type or reason.
  { type: 'leave_requested', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  { type: 'leave_decided', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  { type: 'substitution_offer', audience: 'staff', channels: ['in_app', 'email'], urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  { type: 'substitute_assigned', audience: 'guardians', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['group', 'time', 'teacher', 'child'] },
  // One staff member about their own pay (requirements 21, 22). In-app only by default: pay is personal.
  { type: 'pay_statement_ready', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  { type: 'pay_correction_answered', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason'] },
  // HR reminders (requirement 31): names and dates only, never leave types or medical details.
  { type: 'hr_reminder', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason'] },
  // Teacher reminders (requirement 23): class not started, not ended, or an explanation is requested.
  { type: 'teaching_reminder', audience: 'staff', channels: ['in_app'], urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: ['group', 'time', 'title', 'reason'] },
  // Self-service cases (requirement 32): status changes reach the requester and the owner in-app.
  { type: 'hr_case_update', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  // Admissions CRM (requirement 34): new lead assigned, follow-up due. Names and task titles only.
  { type: 'lead_assigned', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  { type: 'lead_task_due', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason', 'time'] },
  // Online enrollment (requirement 35): confirmation with the timetable to the account holder; review queue for managers.
  { type: 'enrollment_confirmed', audience: 'staff', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason', 'date'] },
  { type: 'application_review', audience: 'managers', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason'] },
  { type: 'certificate_expiring', audience: 'managers', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'date'] },
  { type: 'inventory_alerts', audience: 'managers', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason'] },
  // Staff tasks (requirement 43): assignment, new comment, overdue reminder to one person; weekly report to managers.
  { type: 'task_assigned', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  { type: 'task_comment', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  { type: 'task_overdue', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'date'] },
  { type: 'tasks_weekly_report', audience: 'managers', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason'] },
  // Quality assurance (requirement 44): survey invitations and feedback status to one person; new feedback to managers (number and kind only).
  { type: 'survey_open', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'date'] },
  { type: 'feedback_update', audience: 'staff', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  { type: 'feedback_received', audience: 'managers', channels: ['in_app'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  // Director's morning report (requirement 46): counts only; amounts and names stay behind sign-in.
  { type: 'morning_report', audience: 'staff', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason'] },
  // School transport (requirement 40): to the guardians of the child concerned; the safety check to managers.
  { type: 'transport_boarded', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'time', 'title', 'reason'] },
  { type: 'transport_dropped', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'time', 'title', 'reason'] },
  { type: 'transport_approaching', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'time', 'title', 'reason'] },
  { type: 'transport_cancelled', audience: 'guardians', channels: PARENT, urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'title', 'reason'] },
  { type: 'career_consent_needed', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'title'] },
  { type: 'career_application', audience: 'staff', channels: STAFF, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title'] },
  { type: 'career_status', audience: 'staff', channels: STAFF, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason'] },
  { type: 'wallet_activity', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'amount', 'title', 'reason'] },
  { type: 'wallet_low_balance', audience: 'guardians', channels: PARENT, urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'amount'] },
  { type: 'transport_not_alighted', audience: 'managers', channels: STAFF, urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason'] },
  // Subscription (requirement 49): to the school's administrators only.
  { type: 'subscription_invoice', audience: 'staff', channels: ['in_app', 'email'], urgency: 'normal', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'amount', 'reason'] },
  { type: 'subscription_status', audience: 'staff', channels: ['in_app', 'email'], urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: ['title', 'reason'] },
  { type: 'payment_reversed', audience: 'managers', channels: STAFF, urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'amount'] },
  { type: 'campus_unconfirmed_staff', audience: 'managers', channels: STAFF, urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'group', 'time', 'campus', 'entered'] },
  { type: 'escalation', audience: 'managers', channels: STAFF, urgency: 'high', escalateAfterMinutes: null, emitted: true, placeholders: ['child', 'event', 'minutes'] },
];

export const EVENT_BY_TYPE = new Map(NOTIFICATION_EVENTS.map((e) => [e.type, e]));

export const NotificationRuleInput = z.object({
  eventType: z.string().refine((t) => EVENT_BY_TYPE.has(t), 'Unknown event'),
  channels: z.array(z.enum(CHANNELS)).max(4),
  urgency: z.enum(URGENCIES),
  enabled: z.boolean(),
  escalateAfterMinutes: z.number().int().min(5).max(24 * 60).nullable(),
});
export type NotificationRuleInput = z.infer<typeof NotificationRuleInput>;

export const NotificationTemplateInput = z.object({
  eventType: z.string().refine((t) => EVENT_BY_TYPE.has(t), 'Unknown event'),
  locale: z.enum(['sq', 'en']),
  subject: z.string().trim().min(1).max(200),
  body: z.string().trim().min(1).max(2000),
  /** Name of the pre-approved WhatsApp template at the provider (business-initiated messages need one). */
  whatsappTemplate: z.string().trim().max(100).regex(/^[a-z0-9_]*$/, 'Lowercase letters, digits and _').optional(),
});
export type NotificationTemplateInput = z.infer<typeof NotificationTemplateInput>;

export const NotificationPreferencesInput = z.object({
  email: z.boolean(),
  whatsapp: z.boolean(),
  sms: z.boolean(),
});
export type NotificationPreferencesInput = z.infer<typeof NotificationPreferencesInput>;

export const CorrectionInput = z.object({ body: z.string().trim().min(5).max(2000) });

export const MessagingStatusWebhook = z.object({
  providerMessageId: z.string().min(1).max(200),
  status: z.enum(['delivered', 'read', 'failed']),
  occurredAt: z.string().datetime(),
  error: z.string().max(500).optional(),
});

/** Replaces {name} placeholders; unknown placeholders are left visible so a reviewer notices them. */
export function renderTemplate(text: string, values: Record<string, string>): string {
  return text.replace(/\{([a-z_]+)\}/g, (m, k: string) => (k in values ? values[k]! : m));
}

/** Placeholders used in a template that the event does not provide. */
export function unknownPlaceholders(text: string, allowed: string[]): string[] {
  return [...text.matchAll(/\{([a-z_]+)\}/g)].map((m) => m[1]!).filter((k) => !allowed.includes(k));
}

/** Statuses only move forward (a late "delivered" never overwrites "read"). */
export const STATUS_ORDER: Record<string, number> = { queued: 0, sent: 1, delivered: 2, read: 3 };
