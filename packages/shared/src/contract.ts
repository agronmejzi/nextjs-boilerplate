/**
 * Response types of the HTTP API (v1). Kept beside the request schemas so the
 * web and mobile clients compile against the same contract.
 */
import type { Role } from './permissions';
import type { RateBasis } from './compensation';

export interface Membership {
  orgId: string;
  orgName: string;
  orgSlug: string;
  roles: Role[];
  /** Optional modules switched on by the subscription (requirement 49). */
  modules?: string[];
  subscriptionStatus?: string | null;
  /** Institution template (requirement 50) and interface labels in the school's vocabulary, per locale. */
  template?: string;
  labels?: { sq: Record<string, string>; en: Record<string, string> };
}

export interface Me {
  userId: string;
  email: string;
  fullName: string;
  locale: string;
  memberships: Membership[];
  /** Platform owner staff (requirement 10). Grants no school access by itself. */
  isPlatformAdmin?: boolean;
  mfaEnabled?: boolean;
}

export interface PlatformOrganization {
  id: string;
  slug: string;
  name: string;
  code: string;
  status: 'active' | 'suspended';
  template: string;
  defaultLocale: string;
  currency: string;
  createdAt: string;
  suspendedAt: string | null;
  campuses: number;
  activeStudents: number;
  activeEnrollments: number;
  staff: number;
}

export interface SupportGrant {
  id: string;
  orgId: string;
  platformUserName: string;
  reason: string;
  requestedMinutes: number;
  status: 'pending' | 'active' | 'revoked';
  approvedAt: string | null;
  expiresAt: string | null;
  createdAt: string;
}

export interface LoginResponse {
  token: string;
  /** true: the session is not usable until POST /v1/auth/mfa/verify succeeds. */
  mfaRequired: boolean;
  me?: Me;
}

export interface Campus {
  id: string;
  name: string;
  timezone: string;
}

export interface StudentSummary {
  id: string;
  studentNumber: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
  status: 'active' | 'suspended' | 'withdrawn' | 'graduated';
  campusId: string;
  /** The school's guardianship rule (requirement 50) expects a guardian, and none is linked. */
  guardianMissing?: boolean;
}

export interface GuardianLink {
  id: string;
  studentId: string;
  guardianUserId: string;
  guardianName: string;
  guardianEmail: string;
  relationship: string;
  status: 'pending' | 'verified' | 'revoked';
  verifiedAt: string | null;
  isPayer: boolean;
}

export interface Enrollment {
  id: string;
  studentId: string;
  groupId: string;
  groupName: string;
  status: 'active' | 'withdrawn' | 'completed';
  startDate: string;
}

export interface StudentDetail extends StudentSummary {
  email: string | null;
  phone: string | null;
  guardians: GuardianLink[];
  enrollments: Enrollment[];
}

export interface DuplicateCandidate {
  id: string;
  studentNumber: string;
  firstName: string;
  lastName: string;
  dateOfBirth: string;
}

export interface Group {
  id: string;
  name: string;
  programName: string;
  campusId: string;
  capacity: number;
  feeCents: number;
  enrolledCount: number;
}

export interface Teacher {
  id: string;
  displayName: string;
  userId: string;
}

export interface Room {
  id: string;
  name: string;
  campusId: string;
  capacity: number;
}

export interface ScheduleSeries {
  id: string;
  groupId: string;
  teacherId: string;
  roomId: string;
  weekday: number;
  startTime: string;
  endTime: string;
  plannedBreakMinutes: number;
  effectiveFrom: string;
  effectiveTo: string;
  occurrenceCount: number;
}

export interface ScheduleConflict {
  kind: 'room' | 'teacher' | 'group';
  occurrenceId: string;
  startsAt: string;
  endsAt: string;
  description: string;
}

export type OccurrenceStatus = 'scheduled' | 'cancelled' | 'completed';
export type TeachingState = 'not_started' | 'in_progress' | 'paused' | 'ended';
export type ApprovalStatus = 'not_ready' | 'pending' | 'needs_review' | 'approved' | 'rejected';

export interface Occurrence {
  id: string;
  seriesId: string;
  groupId: string;
  groupName: string;
  teacherId: string;
  teacherName: string;
  roomId: string;
  roomName: string;
  startsAt: string;
  endsAt: string;
  localDate: string;
  timezone: string;
  status: OccurrenceStatus;
  plannedBreakMinutes: number;
  teaching: TeachingSessionView | null;
}

export interface TeachingSessionView {
  id: string;
  occurrenceId: string;
  state: TeachingState;
  startedAt: string | null;
  endedAt: string | null;
  activeSeconds: number;
  pausedSeconds: number;
  plannedMinutes: number;
  payableMinutes: number | null;
  approvalStatus: ApprovalStatus;
  exceptions: string[];
  events: { type: string; at: string; actorName: string; verification: { verified: boolean; results: { method: string; ok: boolean; detail: string }[] } | null }[];
}

export interface RosterEntry {
  studentId: string;
  name: string;
  attendance: 'present' | 'late' | 'absent' | null;
  confirmedAt: string | null;
}

export type TimelineEventType =
  | 'class_started'
  | 'class_paused'
  | 'class_resumed'
  | 'class_ended'
  | 'attendance_present'
  | 'attendance_late'
  | 'attendance_absent';

export interface TimelineEvent {
  id: string;
  studentId: string;
  type: TimelineEventType;
  occurredAt: string;
  recordedAt: string;
  groupName: string;
  roomName: string;
  /** "verified_teacher" for confirmed attendance; "class_session" for class-level events that make no claim about the child. */
  verification: 'class_session' | 'verified_teacher';
}

export interface ApprovalRow {
  teachingSessionId: string;
  occurrenceId: string;
  teacherId: string;
  teacherName: string;
  groupName: string;
  localDate: string;
  startedAt: string | null;
  endedAt: string | null;
  plannedMinutes: number;
  payableMinutes: number | null;
  pausedMinutes: number;
  approvalStatus: ApprovalStatus;
  exceptions: string[];
  amountCents: number | null;
}

export interface InvoiceView {
  id: string;
  number: string;
  studentId: string;
  studentName: string;
  description: string;
  issueDate: string;
  dueDate: string;
  totalCents: number;
  paidCents: number;
  outstandingCents: number;
  currency: string;
  installments: { seq: number; dueDate: string; amountCents: number }[];
  payments: PaymentView[];
}

export interface PaymentView {
  id: string;
  kind: 'payment' | 'reversal';
  amountCents: number;
  method: string;
  receivedOn: string;
  reference: string | null;
  reversalOf: string | null;
  createdAt: string;
}

export interface StudentBalance {
  studentId: string;
  studentName: string;
  billedCents: number;
  paidCents: number;
  outstandingCents: number;
}

export interface TeacherEarningLine {
  teachingSessionId: string;
  localDate: string;
  groupName: string;
  payableMinutes: number;
  basis: RateBasis;
  rateCents: number;
  amountCents: number;
  approvedAt: string;
}

export interface TeacherCompensationSummary {
  teacherId: string;
  teacherName: string;
  approvedMinutes: number;
  approvedAmountCents: number;
  pendingSessions: number;
  lines: TeacherEarningLine[];
}

export interface FinanceOverview {
  currency: string;
  /** Student receivables: what students owe the school. */
  students: { billedCents: number; paidCents: number; outstandingCents: number; balances: StudentBalance[] };
  /** Teacher payables: gross approved compensation the school owes teachers. Never mixed with receivables. */
  teachers: { approvedAmountCents: number; approvedMinutes: number; summaries: TeacherCompensationSummary[] };
}

export interface NotificationView {
  id: string;
  recipientName: string;
  recipientUserId: string;
  channel: 'in_app' | 'email' | 'whatsapp' | 'sms';
  eventType: string;
  subject: string;
  body: string;
  status: 'queued' | 'sent' | 'delivered' | 'read' | 'failed' | 'suppressed';
  simulated: boolean;
  suppressedReason: string | null;
  urgency: 'normal' | 'high' | 'emergency';
  correctionOf: string | null;
  createdAt: string;
}

export interface DeliveryLogRow extends NotificationView {
  address: string | null;
  attempts: number;
  lastError: string | null;
  costCents: number;
  sentAt: string | null;
  deliveredAt: string | null;
  readAt: string | null;
  failedAt: string | null;
}

export interface NotificationRuleView {
  eventType: string;
  audience: 'guardians' | 'managers' | 'staff';
  channels: ('in_app' | 'email' | 'whatsapp' | 'sms')[];
  urgency: 'normal' | 'high' | 'emergency';
  enabled: boolean;
  escalateAfterMinutes: number | null;
  emitted: boolean;
  customized: boolean;
}

export interface NotificationTemplateView {
  eventType: string;
  locale: 'sq' | 'en';
  subject: string;
  body: string;
  whatsappTemplate: string | null;
  placeholders: string[];
  customized: boolean;
  version: number;
}

export interface DeliverySummary {
  from: string;
  to: string;
  byChannel: { channel: string; status: string; count: number; costCents: number }[];
  /** Sandbox estimates, not provider invoices. */
  totalCostCents: number;
  failedOpen: number;
}

export interface ApiErrorBody {
  error: { code: string; message: string; details?: unknown };
}
