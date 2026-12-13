/**
 * Requirement 23: exception thresholds, teacher reminders, explanations and review.
 * Nothing here changes pay: flagged records wait for a person's decision, and a class that was
 * never started has no time record. Its review outcome is a note, not an invented end time.
 */
import type { ExceptionRow, ExceptionSettingsInput } from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import { badRequest, conflict, forbidden, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit, enqueue } from './audit';

export type ReminderKind = 'missed_start' | 'forgotten_stop' | 'explain';

const TEXT: Record<ReminderKind, Record<'sq' | 'en', { title: string; reason: string }>> = {
  missed_start: {
    sq: { title: 'ora nuk është filluar', reason: 'Ora nuk është filluar në aplikacion. Nëse po jepni mësim, fillojeni tani; përndryshe shkruani një shpjegim.' },
    en: { title: 'class not started', reason: 'The class has not been started in the app. If you are teaching, start it now; otherwise add an explanation.' },
  },
  forgotten_stop: {
    sq: { title: 'ora nuk është përfunduar', reason: 'Ora është ende e hapur pas mbarimit të planifikuar. Përfundojeni dhe shtoni një shpjegim; koha e mbarimit nuk vendoset automatikisht.' },
    en: { title: 'class not ended', reason: 'The class is still open after its planned end. End it and add an explanation; no end time is filled in automatically.' },
  },
  explain: {
    sq: { title: 'kërkohet shpjegim', reason: 'Regjistrimi i orës ka përjashtime dhe shkon për shqyrtim. Shtoni një shpjegim të shkurtër për menaxherin.' },
    en: { title: 'explanation requested', reason: 'The class record has exceptions and goes to review. Add a short explanation for the manager.' },
  },
};

/** One in-app reminder to the class's teacher per class and kind. */
export async function remindTeacher(db: Db, orgId: string, occurrenceId: string, kind: ReminderKind) {
  const t = await maybeOne(db,
    `SELECT u.id, u.locale FROM occurrences o JOIN teachers t ON t.id = o.teacher_id JOIN users u ON u.id = t.user_id WHERE o.id = $1`,
    [occurrenceId]);
  if (!t) return;
  const text = TEXT[kind][t.locale === 'en' ? 'en' : 'sq'];
  await enqueue(db, orgId, 'teaching_reminder', `teaching_reminder:${kind}:${occurrenceId}`,
    { recipientUserId: t.id, occurrenceId, title: text.title, reason: text.reason });
}

// ------------------------------------------------------------------ settings

export async function getSettings(db: Db) {
  const o = await one(db,
    `SELECT start_window_before_min, late_start_threshold_min, missed_start_after_min, early_finish_threshold_min,
            overtime_threshold_min, forgotten_stop_after_min FROM organizations WHERE id = current_setting('app.org_id')::uuid`);
  return {
    startWindowBeforeMin: o.start_window_before_min,
    lateStartThresholdMin: o.late_start_threshold_min,
    missedStartAfterMin: o.missed_start_after_min,
    earlyFinishThresholdMin: o.early_finish_threshold_min,
    overtimeThresholdMin: o.overtime_threshold_min,
    forgottenStopAfterMin: o.forgotten_stop_after_min,
  } satisfies ExceptionSettingsInput;
}

export async function saveSettings(db: Db, p: Principal, input: ExceptionSettingsInput) {
  if (input.missedStartAfterMin < input.lateStartThresholdMin) {
    throw badRequest('invalid_thresholds', 'A class counts as missed only after it would count as a late start.');
  }
  await db.query(
    `UPDATE organizations SET start_window_before_min = $2, late_start_threshold_min = $3, missed_start_after_min = $4,
       early_finish_threshold_min = $5, overtime_threshold_min = $6, forgotten_stop_after_min = $7 WHERE id = $1`,
    [p.orgId, input.startWindowBeforeMin, input.lateStartThresholdMin, input.missedStartAfterMin,
      input.earlyFinishThresholdMin, input.overtimeThresholdMin, input.forgottenStopAfterMin],
  );
  await audit(db, p.orgId, p.userId, 'exceptions.settings_changed', 'organization', p.orgId, input);
  return getSettings(db);
}

// ------------------------------------------------------------------ explanations

async function occurrenceState(db: Db, occurrenceId: string, now: Date) {
  const o = await maybeOne(db,
    `SELECT o.id, o.teacher_id, o.status, o.ends_at, o.starts_at, org.missed_start_after_min, ts.id AS session_id, ts.exceptions
     FROM occurrences o JOIN organizations org ON org.id = o.org_id LEFT JOIN teaching_sessions ts ON ts.occurrence_id = o.id
     WHERE o.id = $1`, [occurrenceId]);
  if (!o) throw notFound('Class');
  const missed = !o.session_id && o.status === 'scheduled' && now.getTime() > o.starts_at.getTime() + o.missed_start_after_min * 60_000;
  return { ...o, missed };
}

/** The assigned teacher explains an exception or a missed class. Explanations are kept in order and never edited. */
export async function addExplanation(db: Db, p: Principal, occurrenceId: string, body: string, now: Date) {
  const o = await occurrenceState(db, occurrenceId, now);
  if (!p.teacherId || o.teacher_id !== p.teacherId) throw forbidden('Only the assigned teacher can explain this class');
  if (!o.missed && !(o.exceptions?.length > 0)) throw conflict('nothing_to_explain', 'This class has no exception to explain');
  const r = await one(db,
    `INSERT INTO teaching_explanations (org_id, occurrence_id, author_user_id, body, created_at) VALUES ($1, $2, $3, $4, $5) RETURNING id`,
    [p.orgId, occurrenceId, p.userId, body, now]);
  await audit(db, p.orgId, p.userId, 'teaching.explanation_added', 'occurrence', occurrenceId, { explanationId: r.id });
  return explanationsFor(db, occurrenceId);
}

export async function explanationsFor(db: Db, occurrenceId: string) {
  const rows = await many(db,
    `SELECT e.body, e.created_at, u.full_name FROM teaching_explanations e JOIN users u ON u.id = e.author_user_id
     WHERE e.occurrence_id = $1 ORDER BY e.created_at, e.id`, [occurrenceId]);
  return rows.map((r) => ({ body: r.body as string, at: r.created_at.toISOString() as string, authorName: r.full_name as string }));
}

// ------------------------------------------------------------------ review list

/**
 * Every class in the range with an exception, plus classes never started (past the missed threshold).
 * `open` keeps only what still needs a decision.
 */
export async function listExceptions(db: Db, f: { from: string; to: string; teacherId?: string; open?: boolean }, now: Date): Promise<ExceptionRow[]> {
  const rows = await many(db,
    `SELECT o.id AS occurrence_id, ts.id AS session_id, t.display_name, g.name AS group_name, to_char(o.local_date, 'YYYY-MM-DD') AS local_date,
            o.starts_at, o.ends_at, ts.state, ts.exceptions, ts.approval_status, ts.manual_exception_reason,
            mr.outcome, mr.note AS review_note, mr.reviewed_at, ru.full_name AS reviewer_name
     FROM occurrences o JOIN organizations org ON org.id = o.org_id
     JOIN teachers t ON t.id = o.teacher_id JOIN groups g ON g.id = o.group_id
     LEFT JOIN teaching_sessions ts ON ts.occurrence_id = o.id
     LEFT JOIN missed_class_reviews mr ON mr.occurrence_id = o.id
     LEFT JOIN users ru ON ru.id = mr.reviewed_by
     WHERE o.local_date BETWEEN $1 AND $2 AND ($3::uuid IS NULL OR o.teacher_id = $3)
       AND ( (ts.id IS NOT NULL AND cardinality(ts.exceptions) > 0)
          OR (ts.id IS NULL AND o.status = 'scheduled' AND o.starts_at + make_interval(mins => org.missed_start_after_min) < $4) )
     ORDER BY o.starts_at DESC`,
    [f.from, f.to, f.teacherId ?? null, now]);
  const out: ExceptionRow[] = [];
  for (const r of rows) {
    const missed = !r.session_id;
    const open = missed ? !r.outcome : ['needs_review', 'not_ready'].includes(r.approval_status);
    if (f.open && !open) continue;
    out.push({
      occurrenceId: r.occurrence_id,
      teachingSessionId: r.session_id,
      teacherName: r.display_name,
      groupName: r.group_name,
      localDate: r.local_date,
      startsAt: r.starts_at.toISOString(),
      endsAt: r.ends_at.toISOString(),
      state: missed ? 'missed' : r.state,
      exceptions: missed ? ['missed_start'] : r.exceptions,
      approvalStatus: r.approval_status ?? null,
      manualReason: r.manual_exception_reason ?? null,
      explanations: await explanationsFor(db, r.occurrence_id),
      missedReview: r.outcome ? { outcome: r.outcome, note: r.review_note, reviewerName: r.reviewer_name, at: r.reviewed_at.toISOString() } : null,
    });
  }
  return out;
}

/** Records what happened to a class that was never started. No time record or pay is created here. */
export async function reviewMissed(db: Db, p: Principal, occurrenceId: string, input: { outcome: string; note: string }, now: Date) {
  const o = await occurrenceState(db, occurrenceId, now);
  if (!o.missed) throw conflict('not_missed', 'Only a class that was never started can be reviewed here');
  if (p.teacherId && o.teacher_id === p.teacherId) throw forbidden('You cannot review your own class');
  const r = await db.query(
    `INSERT INTO missed_class_reviews (org_id, occurrence_id, outcome, note, reviewed_by, reviewed_at) VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (occurrence_id) DO NOTHING RETURNING id`,
    [p.orgId, occurrenceId, input.outcome, input.note, p.userId, now]);
  if (!r.rowCount) throw conflict('already_reviewed', 'This class was already reviewed');
  await audit(db, p.orgId, p.userId, 'teaching.missed_reviewed', 'occurrence', occurrenceId, input);
  return { occurrenceId, outcome: input.outcome };
}

/**
 * Overlapping work: the teacher starts a class while on approved leave that covers it.
 * Partial-day leave counts only when its hours overlap the class.
 */
export async function onApprovedLeave(db: Db, teacherId: string, localDate: string, startsAt: Date, endsAt: Date, tz: string) {
  const r = await maybeOne(db,
    `SELECT 1 FROM leave_requests lr JOIN teachers t ON t.user_id = lr.user_id
     WHERE t.id = $1 AND lr.status = 'approved' AND $2::date BETWEEN lr.start_date AND lr.end_date
       AND (lr.start_time IS NULL OR lr.end_time IS NULL
            OR ((lr.start_date::timestamp + lr.start_time) AT TIME ZONE $5 < $4 AND (lr.end_date::timestamp + lr.end_time) AT TIME ZONE $5 > $3))
     LIMIT 1`,
    [teacherId, localDate, startsAt, endsAt, tz]);
  return !!r;
}
