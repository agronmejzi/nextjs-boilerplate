/**
 * Notification pipeline (requirements 09, 12, 18).
 *
 *   domain change ──(same transaction)──▶ outbox
 *   outbox item ──▶ rule + recipients + preferences ──▶ notifications (queued | suppressed)
 *   queued ──▶ provider adapter ──▶ sent ──(provider callback)──▶ delivered ──▶ read
 *                     └─ transient error: retry with backoff, then failed (failed-delivery queue)
 *
 * Only the sandbox provider exists, so email/WhatsApp/SMS rows are marked
 * simulated. In-app notifications are real: they are delivered to the inbox.
 */
import { randomUUID } from 'node:crypto';
import {
  CHANNELS, EVENT_BY_TYPE, NOTIFICATION_EVENTS, STATUS_ORDER, renderTemplate, unknownPlaceholders,
  type Channel, type DeliveryLogRow, type DeliverySummary, type NotificationPreferencesInput, type NotificationRuleInput,
  type NotificationRuleView, type NotificationTemplateInput, type NotificationTemplateView, type NotificationView, type TimelineEvent,
} from '@edu/shared';
import { many, maybeOne, one, type Database, type Db } from '../db';
import { badRequest, notFound } from '../errors';
import type { Principal } from '../auth';
import { SandboxProvider, type MessagingProvider } from '../messaging';
import { audit, enqueue } from './audit';
import { remindTeacher } from './exceptions';
import { moduleEnabled } from './billing';

type Locale = 'sq' | 'en';

// ------------------------------------------------------------------ built-in templates

const BUILT_IN: Record<string, Record<Locale, { subject: string; body: string }>> = {
  class_started: {
    sq: { subject: 'Mësimi filloi: {group}', body: 'Mësimi i grupit {group} në {room} filloi në {time}. Pjesëmarrja e {child} konfirmohet veçmas nga mësuesi.' },
    en: { subject: 'Class started: {group}', body: "The {group} class in {room} started at {time}. {child}'s attendance is confirmed separately by the teacher." },
  },
  class_ended: {
    sq: { subject: 'Mësimi përfundoi: {group}', body: 'Mësimi i grupit {group} përfundoi në {time}.' },
    en: { subject: 'Class ended: {group}', body: 'The {group} class ended at {time}.' },
  },
  attendance_present: {
    sq: { subject: '{child} është i pranishëm', body: 'Mësuesi konfirmoi që {child} është i pranishëm në {group} ({time}).' },
    en: { subject: '{child} is present', body: 'The teacher confirmed {child} is present in {group} ({time}).' },
  },
  attendance_late: {
    sq: { subject: '{child} erdhi me vonesë', body: 'Mësuesi konfirmoi që {child} erdhi me vonesë në {group} ({time}).' },
    en: { subject: '{child} arrived late', body: 'The teacher confirmed {child} arrived late to {group} ({time}).' },
  },
  attendance_absent: {
    sq: { subject: '{child} mungon', body: 'Mësuesi shënoi {child} si mungues në {group} ({time}).' },
    en: { subject: '{child} is absent', body: 'The teacher marked {child} absent from {group} ({time}).' },
  },
  class_cancelled: {
    sq: { subject: 'Ora u anulua: {group}', body: 'Ora e grupit {group} më {time} u anulua ({reason}). Nuk do të shënohet mungesë.' },
    en: { subject: 'Class cancelled: {group}', body: 'The {group} class on {time} is cancelled ({reason}). No absence will be recorded.' },
  },
  payment_recorded: {
    sq: { subject: 'Pagesa u regjistrua', body: 'U regjistrua një pagesë prej {amount} për {child}. Hyni në aplikacion për detaje.' },
    en: { subject: 'Payment recorded', body: 'A payment of {amount} was recorded for {child}. Sign in for details.' },
  },
  campus_entry: {
    sq: { subject: '{child} hyri në kampus', body: '{child} hyri në {campus} në {time}.' },
    en: { subject: '{child} entered campus', body: '{child} entered {campus} at {time}.' },
  },
  campus_exit: {
    sq: { subject: '{child} doli nga kampusi', body: '{child} doli nga {campus} në {time}.' },
    en: { subject: '{child} left campus', body: '{child} left {campus} at {time}.' },
  },
  campus_unconfirmed: {
    sq: { subject: '{child}: hyri, por ende pa konfirmim në orë', body: '{child} hyri në {campus} në {entered}, por mësuesi ende nuk e ka konfirmuar në orën {group} që filloi në {time}. Kjo nuk do të thotë domosdoshmërisht mungesë; stafi po e verifikon.' },
    en: { subject: '{child}: entered, not yet confirmed in class', body: '{child} entered {campus} at {entered}, but the teacher has not yet confirmed them in the {group} class that started at {time}. This does not necessarily mean an absence; staff are checking.' },
  },
  campus_unconfirmed_staff: {
    sq: { subject: 'Për t’u verifikuar: {child}', body: '{child} hyri në {campus} në {entered}, por nuk është konfirmuar në {group} (filloi në {time}). Ju lutemi verifikoni ku ndodhet.' },
    en: { subject: 'Please check: {child}', body: '{child} entered {campus} at {entered} but is not confirmed in {group} (started {time}). Please check where they are.' },
  },
  grade_published: {
    sq: { subject: 'Notë e re për {child}', body: 'U publikua një notë e re për {child} në {group}. Hyni në aplikacion për ta parë.' },
    en: { subject: 'New grade for {child}', body: 'A new grade was published for {child} in {group}. Sign in to see it.' },
  },
  homework_assigned: {
    sq: { subject: 'Detyrë e re: {group}', body: 'U caktua një detyrë e re për {child} në {group}.' },
    en: { subject: 'New homework: {group}', body: 'New homework was assigned to {child} in {group}.' },
  },
  grade_corrected: {
    sq: { subject: 'Korrigjim note për {child}', body: 'Një notë e publikuar e {child} në {group} u korrigjua. Arsyeja: {reason}. Hyni në aplikacion për ta parë.' },
    en: { subject: 'Grade correction for {child}', body: 'A published grade of {child} in {group} was corrected. Reason: {reason}. Sign in to see it.' },
  },
  test_scheduled: {
    sq: { subject: 'Test i planifikuar: {group}', body: '{child} ka test në {group} më {time}.' },
    en: { subject: 'Test scheduled: {group}', body: '{child} has a test in {group} on {time}.' },
  },
  schedule_changed: {
    sq: { subject: 'Ndryshim orari: {group}', body: 'Ora e grupit {group} u zhvendos në {time} ({room}).' },
    en: { subject: 'Schedule change: {group}', body: 'The {group} class moved to {time} ({room}).' },
  },
  school_event: {
    sq: { subject: 'Aktivitet: {title}', body: '{title}, {time}.' },
    en: { subject: 'Event: {title}', body: '{title}, {time}.' },
  },
  holiday: {
    sq: { subject: 'Pushim: {title}', body: '{title}, {time}. Nuk ka mësim.' },
    en: { subject: 'Holiday: {title}', body: '{title}, {time}. No classes.' },
  },
  discipline_note: {
    sq: { subject: 'Shënim për {child}', body: 'Ka një shënim të ri për {child}. Hyni në aplikacion për detaje.' },
    en: { subject: 'Note about {child}', body: 'There is a new note about {child}. Sign in for details.' },
  },
  meeting_invite: {
    sq: { subject: 'Ftesë për takim', body: 'Ftoheni në takim për {child} më {time}. Hyni në aplikacion për ta konfirmuar.' },
    en: { subject: 'Meeting invitation', body: 'You are invited to a meeting about {child} on {time}. Sign in to confirm.' },
  },
  emergency: {
    sq: { subject: 'NJOFTIM URGJENT', body: '{title}. Hyni në aplikacion për udhëzimet.' },
    en: { subject: 'URGENT NOTICE', body: '{title}. Sign in for instructions.' },
  },
  daily_report: {
    sq: { subject: 'Raporti ditor i {child}: {date}', body: 'Raporti ditor i {child} për {date} është gati. Hyni në aplikacion për ta parë: {link}' },
    en: { subject: "{child}'s daily report: {date}", body: "{child}'s daily report for {date} is ready. Sign in to see it: {link}" },
  },
  session_missed: {
    sq: { subject: 'Ora nuk filloi: {group}', body: 'Ora e grupit {group} ({teacher}, {room}) duhej të fillonte në {time} dhe nuk është nisur.' },
    en: { subject: 'Class not started: {group}', body: 'The {group} class ({teacher}, {room}) was due at {time} and has not been started.' },
  },
  enrollment_created: {
    sq: { subject: 'Regjistrim i ri', body: '{child} u regjistrua në {group}.' },
    en: { subject: 'New enrollment', body: '{child} was enrolled in {group}.' },
  },
  payment_reversed: {
    sq: { subject: 'Pagesë e kthyer', body: 'U kthye një pagesë prej {amount} për {child}.' },
    en: { subject: 'Payment reversed', body: 'A payment of {amount} for {child} was reversed.' },
  },
  leave_requested: {
    sq: { subject: 'Kërkesë për leje: {title}', body: 'Keni një kërkesë të re për leje për të shqyrtuar ({title}). Hyni në aplikacion për ndikimin në orar dhe vendimin.' },
    en: { subject: 'Leave request: {title}', body: 'You have a new leave request to review ({title}). Sign in to see the effect on classes and decide.' },
  },
  leave_decided: {
    sq: { subject: 'Kërkesa juaj për leje: {title}', body: 'Kërkesa juaj për leje {title} ka një përgjigje. Hyni në aplikacion për ta parë.' },
    en: { subject: 'Your leave request: {title}', body: 'Your leave request {title} has an answer. Sign in to see it.' },
  },
  substitution_offer: {
    sq: { subject: 'Kërkesë për zëvendësim: {title}', body: 'Ju kërkohet të zëvendësoni orën {title}. Hyni në aplikacion për ta pranuar ose refuzuar.' },
    en: { subject: 'Substitution request: {title}', body: 'You are asked to cover the class {title}. Sign in to accept or decline.' },
  },
  substitute_assigned: {
    sq: { subject: 'Mësues zëvendësues: {group}', body: 'Ora e grupit {group} më {time} do të zhvillohet nga {teacher}. Orari dhe salla mbeten të njëjta.' },
    en: { subject: 'Substitute teacher: {group}', body: 'The {group} class on {time} will be taught by {teacher}. Time and room stay the same.' },
  },
  pay_statement_ready: {
    sq: { subject: 'Pasqyra e pagës: {title}', body: 'Muaji {title} u mbyll dhe pasqyra juaj e pagës është gati. Hyni në aplikacion për ta parë ose shkarkuar.' },
    en: { subject: 'Pay statement: {title}', body: 'The month {title} was closed and your pay statement is ready. Sign in to view or download it.' },
  },
  pay_correction_answered: {
    sq: { subject: 'Përgjigje për kërkesën e korrigjimit ({title})', body: 'Kërkesa juaj për korrigjim për {title} mori përgjigje: {reason}' },
    en: { subject: 'Answer to your correction request ({title})', body: 'Your correction request for {title} was answered: {reason}' },
  },
  hr_reminder: {
    sq: { subject: 'Kujtesë HR: {title}', body: '{reason} Hyni në aplikacion për detajet.' },
    en: { subject: 'HR reminder: {title}', body: '{reason} Sign in for the details.' },
  },
  teaching_reminder: {
    sq: { subject: 'Ora {group} ({time}): {title}', body: '{reason}' },
    en: { subject: 'Class {group} ({time}): {title}', body: '{reason}' },
  },
  hr_case_update: {
    sq: { subject: 'Kërkesa {title} u përditësua', body: 'Kërkesa juaj {title} ka një përditësim. Hyni në aplikacion për ta parë.' },
    en: { subject: 'Request {title} updated', body: 'Request {title} has an update. Sign in to see it.' },
  },
  lead_assigned: {
    sq: { subject: 'Kontakt i ri për ju: {title}', body: 'Kontakti {title} ju është caktuar në pranime. Hyni në aplikacion për ta ndjekur.' },
    en: { subject: 'New lead for you: {title}', body: 'The lead {title} was assigned to you in admissions. Sign in to follow it up.' },
  },
  lead_task_due: {
    sq: { subject: 'Ndjekje e pranimit: {title}', body: '{reason} ({time})' },
    en: { subject: 'Admissions follow-up: {title}', body: '{reason} ({time})' },
  },
  enrollment_confirmed: {
    sq: { subject: 'Regjistrimi u krye: {title}', body: 'Regjistrimi {title} u krye. Orari: {reason}. Fillon më {date}. Do të merrni një lidhje për të aktivizuar llogarinë; pastaj orari dhe faturat janë në aplikacion.' },
    en: { subject: 'Enrollment complete: {title}', body: 'The enrollment {title} is complete. Timetable: {reason}. Starts on {date}. You will receive a link to activate your account; the timetable and invoices are then in the app.' },
  },
  application_review: {
    sq: { subject: 'Aplikim për shqyrtim: {title}', body: 'Aplikimi online {title} pret shqyrtim ({reason}). Hapeni te Pranimet.' },
    en: { subject: 'Application to review: {title}', body: 'Online application {title} needs review ({reason}). Open it in Admissions.' },
  },
  certificate_expiring: {
    sq: { subject: 'Certifikata skadon: {title}', body: 'Certifikata {title} skadon më {date}. Rinovojeni te Certifikatat nëse duhet.' },
    en: { subject: 'Certificate expiring: {title}', body: 'Certificate {title} expires on {date}. Renew it in Certificates if needed.' },
  },
  inventory_alerts: {
    sq: { subject: 'Inventari: {title} sinjalizime', body: 'Huazime me vonesë / garanci që mbarojnë / mirëmbajtje e radhës / stok i ulët: {reason}. Hapeni te Asetet.' },
    en: { subject: 'Inventory: {title} alerts', body: 'Overdue loans / warranties ending / maintenance due / low stock: {reason}. Open Assets.' },
  },
  task_assigned: {
    sq: { subject: 'Detyrë e re: {title}', body: 'Ju është caktuar detyra {title}. Hapeni te Detyrat.' },
    en: { subject: 'New task: {title}', body: 'You have been assigned {title}. Open it in Tasks.' },
  },
  task_comment: {
    sq: { subject: 'Koment i ri: {title}', body: 'Ka një koment të ri te detyra {title}.' },
    en: { subject: 'New comment: {title}', body: 'There is a new comment on {title}.' },
  },
  task_overdue: {
    sq: { subject: 'Detyrë me vonesë: {title}', body: 'Afati i detyrës {title} ishte më {date}. Përditësojeni ose kërkoni afat të ri.' },
    en: { subject: 'Overdue task: {title}', body: 'Task {title} was due on {date}. Update it or ask for a new due date.' },
  },
  tasks_weekly_report: {
    sq: { subject: 'Raporti javor i detyrave ({title})', body: 'Të përfunduara / të hapura / me vonesë: {reason}. Raporti i plotë është te Detyrat.' },
    en: { subject: 'Weekly task report ({title})', body: 'Completed / open / overdue: {reason}. The full report is in Tasks.' },
  },
  survey_open: {
    sq: { subject: 'Anketë e re: {title}', body: 'Ju lutemi plotësoni anketën "{title}" deri më {date}. Përgjigjet janë anonime.' },
    en: { subject: 'New survey: {title}', body: 'Please answer the survey "{title}" by {date}. Answers are anonymous.' },
  },
  feedback_update: {
    sq: { subject: 'Përditësim për {title}', body: 'Ka një përditësim për mesazhin tuaj {title}. Hapeni te Ankesat dhe sugjerimet.' },
    en: { subject: 'Update on {title}', body: 'There is an update on your message {title}. Open it in Feedback.' },
  },
  feedback_received: {
    sq: { subject: 'Mesazh i ri cilësie: {title}', body: 'U dorëzua një ankesë, sugjerim ose falënderim i ri ({title}). Hapeni te Cilësia.' },
    en: { subject: 'New quality feedback: {title}', body: 'A new complaint, suggestion or compliment was submitted ({title}). Open it in Quality.' },
  },
  transport_boarded: {
    sq: { subject: '{child} hipi në autobus', body: '{child} hipi në autobusin e linjës {title} në stacionin {reason}, ora {time}.' },
    en: { subject: '{child} boarded the bus', body: '{child} boarded the {title} bus at {reason}, {time}.' },
  },
  transport_dropped: {
    sq: { subject: '{child} zbriti nga autobusi', body: '{child} zbriti nga autobusi i linjës {title} në stacionin {reason}, ora {time}.' },
    en: { subject: '{child} left the bus', body: '{child} left the {title} bus at {reason}, {time}.' },
  },
  transport_approaching: {
    sq: { subject: 'Autobusi po afrohet', body: 'Autobusi i linjës {title} pritet në stacionin {reason} rreth orës {time} ({child}).' },
    en: { subject: 'The bus is approaching', body: 'The {title} bus is expected at {reason} around {time} ({child}).' },
  },
  transport_cancelled: {
    sq: { subject: 'Linja {title} sot nuk qarkullon', body: 'Udhëtimi i sotëm i linjës {title} u anulua. {reason} ({child}).' },
    en: { subject: '{title} is not running today', body: 'Today\'s {title} trip was cancelled. {reason} ({child}).' },
  },
  transport_not_alighted: {
    sq: { subject: 'Kontroll: nxënës pa zbritje të regjistruar', body: 'Udhëtimi {title} përfundoi me {reason} nxënës që hipën por pa zbritje të regjistruar. Kontrolloni autobusin menjëherë.' },
    en: { subject: 'Check: riders without a drop-off', body: 'The {title} trip ended with {reason} riders who boarded but have no recorded drop-off. Check the bus now.' },
  },
  career_consent_needed: {
    sq: { subject: 'Pëlqimi juaj: {child} dëshiron të aplikojë', body: '{child} dëshiron të aplikojë për {title}. Punëdhënësi nuk sheh asgjë pa pëlqimin tuaj. Hapeni te Karriera për ta lejuar ose refuzuar.' },
    en: { subject: 'Your consent: {child} wants to apply', body: '{child} wants to apply for {title}. The employer sees nothing without your consent. Open Careers to allow or decline.' },
  },
  career_application: {
    sq: { subject: 'Aplikim i ri: {title}', body: 'Keni një aplikim të ri për {title}. Hapeni te Qendra e karrierës.' },
    en: { subject: 'New application: {title}', body: 'You have a new application for {title}. Open it in the career center.' },
  },
  career_status: {
    sq: { subject: 'Aplikimi juaj: {title}', body: 'Gjendja e aplikimit tuaj për {title} ndryshoi: {reason}. Hapeni te Karriera.' },
    en: { subject: 'Your application: {title}', body: 'The status of your application for {title} changed: {reason}. Open Careers.' },
  },
  wallet_activity: {
    sq: { subject: 'Portofoli i {child}: {amount}', body: 'Lëvizje në portofolin e {child} (SIMULIM, pa para reale): {amount}, {title}, {reason}.' },
    en: { subject: '{child} wallet: {amount}', body: 'Activity in {child}\'s wallet (SIMULATED, no real money): {amount}, {title}, {reason}.' },
  },
  wallet_low_balance: {
    sq: { subject: 'Bilanc i ulët për {child}', body: 'Portofoli i {child} ka mbetur me {amount} (SIMULIM). Mund ta rimbushni te Portofoli.' },
    en: { subject: 'Low balance for {child}', body: '{child}\'s wallet is down to {amount} (SIMULATED). You can top it up in Wallet.' },
  },
  subscription_invoice: {
    sq: { subject: 'Faturë abonimi {title}', body: 'U lëshua fatura e abonimit {title} për {amount}. Gjendja: {reason} (ilustruese = vetëm për planifikim, nuk paguhet). Shihni Abonimi.' },
    en: { subject: 'Subscription invoice {title}', body: 'Subscription invoice {title} for {amount} was issued. Status: {reason} (illustrative = for planning only, not payable). See Subscription.' },
  },
  subscription_status: {
    sq: { subject: 'Ndryshim në abonim: {title}', body: 'Gjendja e abonimit ndryshoi ({title}). Afati shtesë: {reason} ditë. Të dhënat e shkollës mbeten të qasshme; modulet shtesë mund të çaktivizohen. Shihni Abonimi.' },
    en: { subject: 'Subscription update: {title}', body: 'The subscription status changed ({title}). Grace period: {reason} days. School records stay available; add-on modules may be switched off. See Subscription.' },
  },
  morning_report: {
    sq: { subject: 'Raporti i mëngjesit, {title}', body: 'Orë mësimi sot / regjistrime të reja dje / gjëra për të parë: {reason}. Shumat dhe emrat i gjeni pasi të hyni në platformë, te Raporti i mëngjesit.' },
    en: { subject: 'Morning report, {title}', body: 'Classes today / new enrollments yesterday / items to review: {reason}. Amounts and names are in the Morning report after you sign in.' },
  },
  escalation: {
    sq: { subject: 'Pa përgjigje: {child}', body: 'Njoftimi "{event}" për {child} nuk është lexuar nga asnjë kujdestar pas {minutes} minutash.' },
    en: { subject: 'No response: {child}', body: 'No guardian has read the "{event}" alert for {child} after {minutes} minutes.' },
  },
};

/** Outbox event type → notification event type. Unlisted outbox events produce no notification. */
const EVENT_MAP: Record<string, string> = {
  class_started: 'class_started', class_ended: 'class_ended', attendance_present: 'attendance_present',
  attendance_late: 'attendance_late', attendance_absent: 'attendance_absent', class_cancelled: 'class_cancelled',
  'payment.recorded': 'payment_recorded', 'payment.reversed': 'payment_reversed', 'enrollment.created': 'enrollment_created',
  session_missed: 'session_missed', escalation: 'escalation',
  campus_entry: 'campus_entry', campus_exit: 'campus_exit',
  campus_unconfirmed: 'campus_unconfirmed', campus_unconfirmed_staff: 'campus_unconfirmed_staff',
  school_event: 'school_event', emergency: 'emergency', daily_report: 'daily_report',
  schedule_changed: 'schedule_changed', grade_published: 'grade_published', grade_corrected: 'grade_corrected', homework_assigned: 'homework_assigned', test_scheduled: 'test_scheduled',
  pay_statement_ready: 'pay_statement_ready', pay_correction_answered: 'pay_correction_answered',
  hr_reminder: 'hr_reminder', hr_case_update: 'hr_case_update', teaching_reminder: 'teaching_reminder',
  lead_assigned: 'lead_assigned', lead_task_due: 'lead_task_due', enrollment_confirmed: 'enrollment_confirmed', application_review: 'application_review', certificate_expiring: 'certificate_expiring', inventory_alerts: 'inventory_alerts',
  task_assigned: 'task_assigned', task_comment: 'task_comment', task_overdue: 'task_overdue', tasks_weekly_report: 'tasks_weekly_report',
  morning_report: 'morning_report', subscription_invoice: 'subscription_invoice', transport_boarded: 'transport_boarded', transport_dropped: 'transport_dropped', transport_approaching: 'transport_approaching', transport_cancelled: 'transport_cancelled', transport_not_alighted: 'transport_not_alighted', career_consent_needed: 'career_consent_needed', career_application: 'career_application', career_status: 'career_status', wallet_activity: 'wallet_activity', wallet_low_balance: 'wallet_low_balance', subscription_status: 'subscription_status', survey_open: 'survey_open', feedback_update: 'feedback_update', feedback_received: 'feedback_received',
  leave_requested: 'leave_requested', leave_decided: 'leave_decided', substitution_offer: 'substitution_offer', substitute_assigned: 'substitute_assigned',
};

// ------------------------------------------------------------------ rules, templates, preferences

export async function effectiveRules(db: Db): Promise<NotificationRuleView[]> {
  const rows = await many(db, `SELECT * FROM notification_rules`);
  const byType = new Map(rows.map((r) => [r.event_type, r]));
  return NOTIFICATION_EVENTS.map((d) => {
    const r = byType.get(d.type);
    return {
      eventType: d.type, audience: d.audience, emitted: d.emitted, customized: !!r,
      channels: r ? r.channels : d.channels,
      urgency: r ? r.urgency : d.urgency,
      enabled: r ? r.enabled : true,
      escalateAfterMinutes: r ? r.escalate_after_minutes : d.escalateAfterMinutes,
    };
  });
}

async function ruleFor(db: Db, eventType: string) {
  return (await effectiveRules(db)).find((r) => r.eventType === eventType)!;
}

export async function saveRule(db: Db, p: Principal, input: NotificationRuleInput) {
  const def = EVENT_BY_TYPE.get(input.eventType)!;
  // In-app delivery is the authenticated record; a rule can turn the event off, but not remove the inbox copy.
  const channels = [...new Set<Channel>(['in_app', ...input.channels])];
  if (def.audience !== 'guardians' && channels.includes('sms')) throw badRequest('sms_staff', 'SMS is for guardians only');
  await db.query(
    `INSERT INTO notification_rules (org_id, event_type, channels, urgency, enabled, escalate_after_minutes, updated_by, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (org_id, event_type) DO UPDATE SET channels = $3, urgency = $4, enabled = $5, escalate_after_minutes = $6, updated_by = $7, updated_at = now()`,
    [p.orgId, input.eventType, channels, input.urgency, input.enabled, input.escalateAfterMinutes, p.userId],
  );
  await audit(db, p.orgId, p.userId, 'notification_rule.saved', 'notification_rule', input.eventType, { ...input, channels });
  return ruleFor(db, input.eventType);
}

export async function effectiveTemplates(db: Db): Promise<NotificationTemplateView[]> {
  const rows = await many(db, `SELECT * FROM notification_templates`);
  const key = (t: string, l: string) => `${t}|${l}`;
  const custom = new Map(rows.map((r) => [key(r.event_type, r.locale), r]));
  return NOTIFICATION_EVENTS.flatMap((d) => (['sq', 'en'] as const).map((locale) => {
    const c = custom.get(key(d.type, locale));
    const b = BUILT_IN[d.type]![locale];
    return {
      eventType: d.type, locale, placeholders: d.placeholders, customized: !!c, version: c?.version ?? 0,
      subject: c?.subject ?? b.subject, body: c?.body ?? b.body, whatsappTemplate: c?.whatsapp_template ?? null,
    };
  }));
}

export async function saveTemplate(db: Db, p: Principal, input: NotificationTemplateInput) {
  const def = EVENT_BY_TYPE.get(input.eventType)!;
  const unknown = [...unknownPlaceholders(input.subject, def.placeholders), ...unknownPlaceholders(input.body, def.placeholders)];
  if (unknown.length) throw badRequest('unknown_placeholders', `Unknown placeholders: ${[...new Set(unknown)].map((u) => `{${u}}`).join(', ')}. Allowed: ${def.placeholders.map((x) => `{${x}}`).join(', ')}`);
  const r = await one(
    db,
    `INSERT INTO notification_templates (org_id, event_type, locale, subject, body, whatsapp_template, updated_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     ON CONFLICT (org_id, event_type, locale) DO UPDATE SET subject = $4, body = $5, whatsapp_template = $6, updated_by = $7,
       updated_at = now(), version = notification_templates.version + 1
     RETURNING version`,
    [p.orgId, input.eventType, input.locale, input.subject, input.body, input.whatsappTemplate || null, p.userId],
  );
  await audit(db, p.orgId, p.userId, 'notification_template.saved', 'notification_template', `${input.eventType}:${input.locale}`, { version: r.version });
  return (await effectiveTemplates(db)).find((t) => t.eventType === input.eventType && t.locale === input.locale)!;
}

export async function resetTemplate(db: Db, p: Principal, eventType: string, locale: string) {
  await db.query(`DELETE FROM notification_templates WHERE event_type = $1 AND locale = $2`, [eventType, locale]);
  await audit(db, p.orgId, p.userId, 'notification_template.reset', 'notification_template', `${eventType}:${locale}`);
}

export async function getPreferences(db: Db, userId: string) {
  const r = await maybeOne(db, `SELECT email, whatsapp, sms FROM notification_preferences WHERE user_id = $1`, [userId]);
  return { inApp: true, email: r?.email ?? true, whatsapp: r?.whatsapp ?? true, sms: r?.sms ?? false };
}

export async function savePreferences(db: Db, p: Principal, input: NotificationPreferencesInput) {
  await db.query(
    `INSERT INTO notification_preferences (org_id, user_id, email, whatsapp, sms) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (org_id, user_id) DO UPDATE SET email = $3, whatsapp = $4, sms = $5, updated_at = now()`,
    [p.orgId, p.userId, input.email, input.whatsapp, input.sms],
  );
  await audit(db, p.orgId, p.userId, 'notification_preferences.saved', 'user', p.userId, input);
  return getPreferences(db, p.userId);
}

// ------------------------------------------------------------------ outbox → notifications

function fmtTime(at: string, tz: string, locale: Locale) {
  // Composed by hand: ICU data for Albanian differs between runtimes.
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-GB', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(at)).map((p) => [p.type, p.value]));
  return locale === 'sq' ? `${parts.day}.${parts.month}, ${parts.hour}:${parts.minute}` : `${parts.day}/${parts.month}, ${parts.hour}:${parts.minute}`;
}

function fmtDate(date: string, locale: Locale) {
  const [y, m, d] = date.split('-');
  return locale === 'sq' ? `${d}.${m}.${y}` : `${d}/${m}/${y}`;
}

function fmtMoney(cents: unknown, locale: Locale) {
  if (cents == null) return '';
  return new Intl.NumberFormat(locale === 'sq' ? 'de-DE' : 'en-GB', { style: 'currency', currency: 'EUR' }).format(Number(cents) / 100);
}

interface Recipient {
  userId: string;
  locale: Locale;
  email: string | null;
  phone: string | null;
  /** Set when every channel must be suppressed (revoked link, alerts off). */
  blocked: string | null;
  prefs: { email: boolean; whatsapp: boolean; sms: boolean };
}

async function guardianRecipients(db: Db, studentId: string, eventType: string): Promise<Recipient[]> {
  const rows = await many(
    db,
    // Every non-pending guardian link, including revoked ones, so suppression is recorded and auditable.
    `SELECT g.guardian_user_id, g.status, g.receives_alerts, g.is_payer, u.locale, u.email, u.phone,
            np.email AS p_email, np.whatsapp AS p_whatsapp, np.sms AS p_sms
     FROM guardian_links g JOIN users u ON u.id = g.guardian_user_id
     LEFT JOIN notification_preferences np ON np.user_id = g.guardian_user_id
     WHERE g.student_id = $1 AND g.status <> 'pending' ORDER BY (g.status = 'verified') DESC`,
    [studentId],
  );
  return rows
    .filter((r) => eventType !== 'payment_recorded' || r.is_payer)
    .map((r) => ({
      userId: r.guardian_user_id, locale: r.locale === 'en' ? 'en' : 'sq', email: r.email, phone: r.phone,
      blocked: r.status !== 'verified' ? 'guardian_link_revoked' : !r.receives_alerts ? 'alerts_disabled' : null,
      prefs: { email: r.p_email ?? true, whatsapp: r.p_whatsapp ?? true, sms: r.p_sms ?? false },
    }));
}

/** Every verified guardian of an active student (optionally on one campus), once per person. */
async function broadcastGuardianRecipients(db: Db, campusId: string | null): Promise<Recipient[]> {
  const rows = await many(
    db,
    `SELECT DISTINCT ON (g.guardian_user_id) g.guardian_user_id, g.receives_alerts, u.locale, u.email, u.phone,
            np.email AS p_email, np.whatsapp AS p_whatsapp, np.sms AS p_sms
     FROM guardian_links g JOIN users u ON u.id = g.guardian_user_id JOIN students s ON s.id = g.student_id
     LEFT JOIN notification_preferences np ON np.user_id = g.guardian_user_id
     WHERE g.status = 'verified' AND s.status = 'active' AND ($1::uuid IS NULL OR s.campus_id = $1)
     ORDER BY g.guardian_user_id`,
    [campusId],
  );
  return rows.map((r) => ({
    userId: r.guardian_user_id, locale: r.locale === 'en' ? 'en' : 'sq', email: r.email, phone: r.phone,
    blocked: r.receives_alerts ? null : 'alerts_disabled',
    prefs: { email: r.p_email ?? true, whatsapp: r.p_whatsapp ?? true, sms: r.p_sms ?? false },
  }));
}

/** Managers and administrators; campus-scoped managers only for their campus. */
async function managerRecipients(db: Db, campusId: string | null): Promise<Recipient[]> {
  const rows = await many(
    db,
    `SELECT DISTINCT u.id, u.locale, u.email, u.phone FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.status = 'active' AND m.role IN ('manager','org_admin') AND (m.campus_id IS NULL OR m.campus_id = $1)`,
    [campusId],
  );
  return rows.map((r) => ({ userId: r.id, locale: r.locale === 'en' ? 'en' : 'sq', email: r.email, phone: r.phone, blocked: null, prefs: { email: true, whatsapp: true, sms: false } }));
}

/** One active member of this school (the payload names them). */
async function staffRecipient(db: Db, userId: string | null): Promise<Recipient[]> {
  if (!userId) return [];
  const rows = await many(
    db,
    `SELECT DISTINCT u.id, u.locale, u.email, u.phone FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.status = 'active' AND u.id = $1`,
    [userId],
  );
  return rows.map((r) => ({ userId: r.id, locale: r.locale === 'en' ? 'en' : 'sq', email: r.email, phone: r.phone, blocked: null, prefs: { email: true, whatsapp: false, sms: false } }));
}

async function templateFor(db: Db, eventType: string, locale: Locale) {
  const c = await maybeOne(db, `SELECT subject, body, whatsapp_template FROM notification_templates WHERE event_type = $1 AND locale = $2`, [eventType, locale]);
  const b = BUILT_IN[eventType]![locale];
  return { subject: c?.subject ?? b.subject, body: c?.body ?? b.body, whatsappTemplate: (c?.whatsapp_template as string | null) ?? null };
}

function channelBlock(r: Recipient, channel: Channel): { address: string | null; reason: string | null } {
  if (r.blocked) return { address: null, reason: r.blocked };
  if (channel === 'in_app') return { address: null, reason: null };
  if (channel === 'email') return r.prefs.email ? (r.email ? { address: r.email, reason: null } : { address: null, reason: 'no_email' }) : { address: null, reason: 'opted_out' };
  const pref = channel === 'whatsapp' ? r.prefs.whatsapp : r.prefs.sms;
  if (!pref) return { address: null, reason: 'opted_out' };
  return r.phone ? { address: r.phone, reason: null } : { address: null, reason: 'no_phone' };
}

/** Process one outbox item inside its own tenant context. */
async function processItem(db: Db, outboxId: number, now: Date): Promise<void> {
  const item = await maybeOne(db, `SELECT * FROM outbox WHERE id = $1 AND processed_at IS NULL FOR UPDATE SKIP LOCKED`, [outboxId]);
  if (!item) return;
  const payload = item.payload as Record<string, string | number>;
  if (item.event_type === 'invitation') {
    await processInvitation(db, item.org_id, item.dedupe_key, payload, now);
  } else if (EVENT_MAP[item.event_type]) {
    await fanOut(db, item.org_id, EVENT_MAP[item.event_type]!, item.dedupe_key, payload, now);
  }
  await db.query(`UPDATE outbox SET processed_at = now(), attempts = attempts + 1 WHERE id = $1`, [outboxId]);
}

async function processInvitation(db: Db, orgId: string, key: string, payload: Record<string, string | number>, now: Date) {
  const u = await maybeOne(db, `SELECT u.full_name, u.locale, u.email, o.name AS org FROM users u, organizations o WHERE u.id = $1 AND o.id = $2`, [payload.userId, orgId]);
  if (!u) return;
  const sq = u.locale !== 'en';
  await db.query(
    `INSERT INTO notifications (org_id, recipient_user_id, channel, event_type, event_key, locale, subject, body, status, address, created_at)
     VALUES ($1, $2, 'email', 'invitation', $3, $4, $5, $6, 'queued', $7, $8) ON CONFLICT DO NOTHING`,
    [orgId, payload.userId, key, sq ? 'sq' : 'en',
      sq ? `Ftesë nga ${u.org}` : `Invitation from ${u.org}`,
      sq ? `Përshëndetje ${u.full_name}. Vendosni fjalëkalimin tuaj këtu (vlen 72 orë, një herë): ${payload.url}`
         : `Hello ${u.full_name}. Set your password here (valid 72 hours, single use): ${payload.url}`,
      u.email, now],
  );
}

async function fanOut(db: Db, orgId: string, eventType: string, key: string, payload: Record<string, string | number>, now: Date) {
  const rule = await ruleFor(db, eventType);
  if (!rule.enabled) return;
  const studentId = (payload.studentId as string | undefined) ?? null;
  const ctx = await maybeOne(
    db,
    `SELECT s.first_name || CASE WHEN $3 THEN ' ' || s.last_name ELSE '' END AS child, g.name AS "group", r.name AS room,
            t.display_name AS teacher, COALESCE(c.timezone, oc.timezone, 'Europe/Belgrade') AS timezone,
            COALESCE(s.campus_id, g.campus_id) AS campus_id, o.starts_at
     FROM (SELECT 1) one
     LEFT JOIN students s ON s.id = $1
     LEFT JOIN occurrences o ON o.id = $2
     LEFT JOIN enrollments e ON e.id = $4
     LEFT JOIN groups g ON g.id = COALESCE(o.group_id, e.group_id, $5::uuid)
     LEFT JOIN rooms r ON r.id = o.room_id
     LEFT JOIN teachers t ON t.id = o.teacher_id
     LEFT JOIN campuses c ON c.id = s.campus_id
     LEFT JOIN campuses oc ON oc.id = g.campus_id`,
    [studentId, payload.occurrenceId ?? null, rule.audience === 'managers', payload.enrollmentId ?? null, payload.groupId ?? null],
  );
  const recipients = rule.audience === 'guardians'
    ? (payload.audienceAll ? await broadcastGuardianRecipients(db, (payload.campusId as string | null) ?? null)
      : studentId ? await guardianRecipients(db, studentId, eventType) : [])
    : rule.audience === 'staff'
      ? await staffRecipient(db, (payload.recipientUserId as string | undefined) ?? null)
      : await managerRecipients(db, ctx?.campus_id ?? null);
  const tz = ctx?.timezone ?? 'Europe/Belgrade';
  const at = (payload.at as string | undefined) ?? (['session_missed', 'substitute_assigned', 'teaching_reminder'].includes(eventType) ? ctx?.starts_at?.toISOString() : undefined) ?? now.toISOString();
  // WhatsApp is an add-on module (requirement 49): without it the message is kept as suppressed, never sent.
  const whatsappOn = rule.channels.includes('whatsapp') ? await moduleEnabled(db, 'whatsapp') : true;
  for (const r of recipients) {
    const tpl = await templateFor(db, eventType, r.locale);
    const values: Record<string, string> = {
      child: ctx?.child ?? '', group: ctx?.group ?? '', room: ctx?.room ?? '', teacher: ctx?.teacher ?? '',
      time: fmtTime(at, tz, r.locale), amount: fmtMoney(payload.amountCents, r.locale), reason: String(payload.reason ?? ''),
      event: String(payload.event ?? ''), minutes: String(payload.minutes ?? ''), title: String(payload.title ?? ''), campus: String(payload.campus ?? ''),
      entered: payload.enteredAt ? fmtTime(String(payload.enteredAt), tz, r.locale) : '',
      date: payload.date ? fmtDate(String(payload.date), r.locale) : '', link: String(payload.link ?? ''),
    };
    const subject = renderTemplate(tpl.subject, values);
    const body = renderTemplate(tpl.body, values);
    for (const channel of CHANNELS) {
      if (!rule.channels.includes(channel)) continue;
      const block = channelBlock(r, channel);
      const address = block.address;
      const reason = block.reason ?? (channel === 'whatsapp' && !whatsappOn ? 'module_disabled' : null);
      await db.query(
        `INSERT INTO notifications (org_id, recipient_user_id, student_id, channel, event_type, event_key, locale, subject, body,
                                    status, suppressed_reason, address, urgency, escalate_after_minutes, simulated, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16)
         ON CONFLICT (org_id, event_key, recipient_user_id, channel) DO NOTHING`,
        [orgId, r.userId, studentId, channel, eventType, key, r.locale, subject, body,
          reason ? 'suppressed' : 'queued', reason, address, rule.urgency,
          rule.audience === 'guardians' && studentId && !reason ? rule.escalateAfterMinutes : null, channel !== 'in_app', now],
      );
    }
  }
}

/** Drains pending outbox items. Each item runs in its own transaction and tenant context. */
export async function drainOutbox(database: Database, now: Date = new Date(), limit = 200): Promise<number> {
  const pending = await database.withUser(null, (db) => many<{ id: number; org_id: string }>(db, `SELECT * FROM pending_outbox($1)`, [limit]));
  for (const item of pending) {
    try {
      await database.withTenant({ orgId: item.org_id, userId: null }, (db) => processItem(db, Number(item.id), now));
    } catch (err) {
      await database.withTenant({ orgId: item.org_id, userId: null }, (db) =>
        db.query(`UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1`, [item.id, String(err)]),
      );
    }
  }
  return pending.length;
}

// ------------------------------------------------------------------ delivery

const BACKOFF_MINUTES = [1, 5, 15];
export const MAX_ATTEMPTS = BACKOFF_MINUTES.length + 1;

export const defaultProvider = new SandboxProvider();

async function deliverOne(db: Db, id: string, provider: MessagingProvider, now: Date) {
  const n = await maybeOne(db, `SELECT * FROM notifications WHERE id = $1 AND status = 'queued' FOR UPDATE SKIP LOCKED`, [id]);
  if (!n) return;
  if (n.channel === 'in_app') {
    await db.query(`UPDATE notifications SET status = 'delivered', sent_at = $2, delivered_at = $2, attempts = attempts + 1, simulated = false WHERE id = $1`, [id, now]);
    return;
  }
  const tpl = n.channel === 'whatsapp' ? await maybeOne(db, `SELECT whatsapp_template FROM notification_templates WHERE event_type = $1 AND locale = $2`, [n.event_type, n.locale]) : null;
  const res = await provider.send({ channel: n.channel, to: n.address, subject: n.subject, body: n.body, whatsappTemplate: tpl?.whatsapp_template ?? null, idempotencyKey: n.id });
  const attempts = n.attempts + 1;
  if (res.ok) {
    await db.query(
      `UPDATE notifications SET status = 'sent', sent_at = $2, attempts = $3, provider = $4, provider_message_id = $5, cost_cents = $6,
              simulated = $7, last_error = NULL, next_attempt_at = NULL WHERE id = $1`,
      [id, now, attempts, provider.name, res.providerMessageId, res.costCents, provider.simulated],
    );
  } else if (res.transient && attempts < MAX_ATTEMPTS) {
    const next = new Date(now.getTime() + BACKOFF_MINUTES[attempts - 1]! * 60_000);
    await db.query(`UPDATE notifications SET attempts = $2, last_error = $3, next_attempt_at = $4, provider = $5 WHERE id = $1`, [id, attempts, res.error, next, provider.name]);
  } else {
    await db.query(`UPDATE notifications SET status = 'failed', attempts = $2, last_error = $3, failed_at = $4, provider = $5, next_attempt_at = NULL WHERE id = $1`, [id, attempts, res.error, now, provider.name]);
  }
}

/** Sends queued notifications that are due, each in its own tenant context. */
export async function deliverQueued(database: Database, now: Date, provider: MessagingProvider = defaultProvider, limit = 500): Promise<number> {
  const due = await database.withUser(null, (db) => many<{ id: string; org_id: string }>(db, `SELECT * FROM queued_notifications($1, $2)`, [now, limit]));
  for (const d of due) {
    await database.withTenant({ orgId: d.org_id, userId: null }, (db) => deliverOne(db, d.id, provider, now));
  }
  return due.length;
}

/** Provider status callback (delivered / read / failed). Status only moves forward; repeats change nothing. */
export async function applyProviderStatus(database: Database, evt: { providerMessageId: string; status: 'delivered' | 'read' | 'failed'; occurredAt: string; error?: string }) {
  const orgId = await database.withUser(null, async (db) =>
    (await maybeOne<{ org: string | null }>(db, `SELECT notification_org_by_provider_id($1) AS org`, [evt.providerMessageId]))?.org ?? null);
  if (!orgId) throw notFound('Message');
  return database.withTenant({ orgId, userId: null }, async (db) => {
    const ins = await db.query(
      `INSERT INTO messaging_status_events (org_id, provider_message_id, status, occurred_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`,
      [orgId, evt.providerMessageId, evt.status, evt.occurredAt],
    );
    if (!ins.rowCount) return { duplicate: true };
    const n = await one(db, `SELECT id, status FROM notifications WHERE provider_message_id = $1 FOR UPDATE`, [evt.providerMessageId]);
    if (evt.status === 'failed') {
      if (n.status === 'sent') await db.query(`UPDATE notifications SET status = 'failed', failed_at = $2, last_error = $3 WHERE id = $1`, [n.id, evt.occurredAt, evt.error ?? 'Provider reported failure']);
    } else if ((STATUS_ORDER[evt.status] ?? 0) > (STATUS_ORDER[n.status] ?? 99)) {
      await db.query(
        `UPDATE notifications SET status = $2, delivered_at = COALESCE(delivered_at, $3), read_at = CASE WHEN $2 = 'read' THEN $3::timestamptz ELSE read_at END WHERE id = $1`,
        [n.id, evt.status, evt.occurredAt],
      );
    }
    return { duplicate: false };
  });
}

export async function markRead(db: Db, userId: string, id: string, now: Date) {
  const r = await db.query(
    `UPDATE notifications SET status = 'read', read_at = $3, delivered_at = COALESCE(delivered_at, $3)
     WHERE id = $1 AND recipient_user_id = $2 AND status IN ('sent','delivered') RETURNING id`,
    [id, userId, now],
  );
  if (!r.rowCount) {
    const exists = await maybeOne(db, `SELECT status FROM notifications WHERE id = $1 AND recipient_user_id = $2`, [id, userId]);
    if (!exists) throw notFound('Notification');
  }
  return { ok: true };
}

// ------------------------------------------------------------------ failed queue, retries, corrections

export async function retry(db: Db, p: Principal, id: string) {
  const r = await db.query(
    `UPDATE notifications SET status = 'queued', attempts = 0, next_attempt_at = NULL, failed_at = NULL WHERE id = $1 AND status = 'failed' RETURNING id`,
    [id],
  );
  if (!r.rowCount) throw badRequest('not_failed', 'Only failed deliveries can be retried');
  await audit(db, p.orgId, p.userId, 'notification.retried', 'notification', id);
  return { ok: true };
}

/** Sends a correction to the same person on the same channel; the original stays as it was, linked. */
export async function sendCorrection(db: Db, p: Principal, id: string, body: string, now: Date) {
  const n = await maybeOne(db, `SELECT * FROM notifications WHERE id = $1`, [id]);
  if (!n) throw notFound('Notification');
  if (n.status === 'suppressed' || n.status === 'queued') throw badRequest('not_sent', 'Only messages that were sent or failed can be corrected');
  const user = await one(db, `SELECT email, phone FROM users WHERE id = $1`, [n.recipient_user_id]);
  const address = n.channel === 'email' ? user.email : n.channel === 'in_app' ? null : user.phone;
  const c = await one(
    db,
    `INSERT INTO notifications (org_id, recipient_user_id, student_id, channel, event_type, event_key, locale, subject, body, status,
                                address, urgency, correction_of, simulated, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'queued', $10, $11, $12, $13, $14) RETURNING id`,
    [p.orgId, n.recipient_user_id, n.student_id, n.channel, n.event_type, `${n.event_key}:correction:${randomUUID()}`, n.locale,
      `${n.locale === 'en' ? 'Correction' : 'Korrigjim'}: ${n.subject}`, body, address, n.urgency, n.id, n.channel !== 'in_app', now],
  );
  await audit(db, p.orgId, p.userId, 'notification.correction_sent', 'notification', c.id, { correctionOf: id });
  return c;
}

// ------------------------------------------------------------------ escalation and missed sessions (worker)

export async function runNotificationScans(database: Database, now: Date): Promise<{ missed: number; escalated: number }> {
  let missed = 0;
  let escalated = 0;
  const occ = await database.withUser(null, (db) => many<{ id: string; org_id: string }>(db, `SELECT * FROM missed_occurrences($1)`, [now]));
  for (const o of occ) {
    await database.withTenant({ orgId: o.org_id, userId: null }, async (db) => {
      const r = await db.query(`UPDATE occurrences SET missed_alerted_at = $2 WHERE id = $1 AND missed_alerted_at IS NULL RETURNING id`, [o.id, now]);
      if (r.rowCount) {
        await enqueue(db, o.org_id, 'session_missed', `session_missed:${o.id}`, { occurrenceId: o.id });
        await remindTeacher(db, o.org_id, o.id, 'missed_start');
        missed++;
      }
    });
  }
  const esc = await database.withUser(null, (db) => many<{ org_id: string; event_key: string }>(db, `SELECT * FROM escalation_candidates($1)`, [now]));
  for (const e of esc) {
    await database.withTenant({ orgId: e.org_id, userId: null }, async (db) => {
      const rows = await many(db, `UPDATE notifications SET escalated_at = $2 WHERE event_key = $1 AND escalated_at IS NULL RETURNING student_id, event_type, escalate_after_minutes`, [e.event_key, now]);
      if (rows.length) {
        await enqueue(db, e.org_id, 'escalation', `escalation:${e.event_key}`, { studentId: rows[0].student_id, event: rows[0].event_type, minutes: rows[0].escalate_after_minutes });
        escalated++;
      }
    });
  }
  return { missed, escalated };
}

// ------------------------------------------------------------------ reads

const VIEW_COLS = `n.id, u.full_name AS "recipientName", n.recipient_user_id AS "recipientUserId", n.channel, n.event_type AS "eventType",
  n.subject, n.body, n.status, n.simulated, n.suppressed_reason AS "suppressedReason", n.urgency, n.correction_of AS "correctionOf", n.created_at AS "createdAt"`;

function hideLinks<T extends { eventType: string; recipientUserId: string; body: string }>(r: T, viewerUserId: string): T {
  // Staff browsing all deliveries never see someone else's sign-in link.
  return r.eventType === 'invitation' && r.recipientUserId !== viewerUserId ? { ...r, body: r.body.replace(/https?:\/\/\S+/g, '[link hidden]') } : r;
}

export async function listNotifications(db: Db, recipientUserId: string | null, viewerUserId: string): Promise<NotificationView[]> {
  const rows = await many(
    db,
    `SELECT ${VIEW_COLS}
     FROM notifications n JOIN users u ON u.id = n.recipient_user_id
     WHERE ($1::uuid IS NULL OR (n.recipient_user_id = $1 AND n.status IN ('sent','delivered','read')))
     ORDER BY n.created_at DESC, n.channel LIMIT 300`,
    [recipientUserId],
  );
  return rows.map((r) => ({ ...hideLinks(r, viewerUserId), createdAt: r.createdAt.toISOString() }));
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export async function deliveryLog(db: Db, viewerUserId: string, f: { status?: string; channel?: string; limit?: number }): Promise<DeliveryLogRow[]> {
  const rows = await many(
    db,
    `SELECT ${VIEW_COLS}, n.address, n.attempts, n.last_error AS "lastError", n.cost_cents AS "costCents",
            n.sent_at AS "sentAt", n.delivered_at AS "deliveredAt", n.read_at AS "readAt", n.failed_at AS "failedAt"
     FROM notifications n JOIN users u ON u.id = n.recipient_user_id
     WHERE ($1::text IS NULL OR n.status = $1) AND ($2::text IS NULL OR n.channel = $2)
     ORDER BY n.created_at DESC, n.channel LIMIT $3`,
    [f.status ?? null, f.channel ?? null, Math.min(f.limit ?? 300, 1000)],
  );
  return rows.map((r) => ({
    ...hideLinks(r, viewerUserId), createdAt: r.createdAt.toISOString(), sentAt: iso(r.sentAt), deliveredAt: iso(r.deliveredAt), readAt: iso(r.readAt), failedAt: iso(r.failedAt),
  }));
}

export async function deliverySummary(db: Db, from: string, to: string): Promise<DeliverySummary> {
  const rows = await many(
    db,
    `SELECT channel, status, count(*)::int AS count, COALESCE(sum(cost_cents), 0)::int AS "costCents"
     FROM notifications WHERE created_at >= $1::date AND created_at < ($2::date + 1) GROUP BY channel, status ORDER BY channel, status`,
    [from, to],
  );
  const failed = await one(db, `SELECT count(*)::int AS c FROM notifications WHERE status = 'failed'`);
  return { from, to, byChannel: rows, totalCostCents: rows.reduce((s, r) => s + r.costCents, 0), failedOpen: failed.c };
}

export async function studentTimeline(db: Db, studentId: string): Promise<TimelineEvent[]> {
  const rows = await many(
    db,
    `SELECT t.id, t.student_id AS "studentId", t.type, t.occurred_at AS "occurredAt", t.recorded_at AS "recordedAt",
            COALESCE(g.name, '') AS "groupName", COALESCE(r.name, '') AS "roomName", t.verification
     FROM timeline_events t LEFT JOIN occurrences o ON o.id = t.occurrence_id
     LEFT JOIN groups g ON g.id = o.group_id LEFT JOIN rooms r ON r.id = o.room_id
     WHERE t.student_id = $1 ORDER BY t.occurred_at DESC, t.recorded_at DESC LIMIT 200`,
    [studentId],
  );
  return rows.map((r) => ({ ...r, occurredAt: r.occurredAt.toISOString(), recordedAt: r.recordedAt.toISOString() }));
}
