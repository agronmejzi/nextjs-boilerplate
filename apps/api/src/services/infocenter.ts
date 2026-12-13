/**
 * Information centers (requirements 14, 15), announcements with acknowledgment
 * and RSVP, and the daily guardian report (17).
 *
 * Wording rule: anything the system has not confirmed is shown as
 * "unconfirmed", never guessed from the schedule.
 */
import type { AnnouncementInput } from '@edu/shared';
import { many, maybeOne, one, type Database, type Db } from '../db';
import { badRequest, forbidden, notFound } from '../errors';
import { hasPermission, type Principal } from '../auth';
import { audit, enqueue } from './audit';
import { webUrl } from './invitations';
import { learningForDay } from './learning';

const iso = (d: Date | null | undefined) => (d ? d.toISOString() : null);

function addDays(date: string, n: number) {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

const OCC_COLS = `o.id, to_char(o.local_date, 'YYYY-MM-DD') AS "localDate", o.starts_at AS "startsAt", o.ends_at AS "endsAt",
  o.planned_break_minutes AS "plannedBreakMinutes", o.status, o.cancel_reason AS "cancelReason", o.makeup_for AS "makeupFor",
  g.name AS "groupName", r.name AS "roomName", t.display_name AS "teacherName", c.name AS "campusName",
  ts.state AS "sessionState", ts.started_at AS "sessionStartedAt", ts.ended_at AS "sessionEndedAt",
  (SELECT x.kind FROM occurrence_changes x WHERE x.occurrence_id = o.id AND x.kind = 'rescheduled' ORDER BY x.at DESC LIMIT 1) AS "changed"`;

const OCC_JOINS = `JOIN groups g ON g.id = o.group_id JOIN rooms r ON r.id = o.room_id JOIN teachers t ON t.id = o.teacher_id
  JOIN campuses c ON c.id = g.campus_id LEFT JOIN teaching_sessions ts ON ts.occurrence_id = o.id`;

export interface OccView {
  id: string; localDate: string; startsAt: string | null; endsAt: string | null; plannedBreakMinutes: number; status: string;
  cancelReason: string | null; makeupFor: string | null; groupName: string; roomName: string; teacherName: string; campusName: string;
  sessionState: string | null; sessionStartedAt: string | null; sessionEndedAt: string | null; rescheduled: boolean;
  startedLateMinutes: number | null; notStartedYet: boolean;
}

function mapOcc(r: Record<string, any>, now: Date): OccView {
  const startsAt: Date = r.startsAt;
  const lateMin = r.sessionStartedAt ? Math.max(0, Math.round((r.sessionStartedAt.getTime() - startsAt.getTime()) / 60000)) : null;
  const { changed: _changed, ...rest } = r;
  return {
    ...(rest as OccView),
    startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), sessionStartedAt: iso(r.sessionStartedAt), sessionEndedAt: iso(r.sessionEndedAt),
    rescheduled: r.changed === 'rescheduled',
    /** Minutes the teacher started after the planned time (only when actually started). */
    startedLateMinutes: lateMin,
    /** Not started yet although the planned start has passed. */
    notStartedYet: r.status !== 'cancelled' && !r.sessionStartedAt && startsAt.getTime() < now.getTime() && r.endsAt.getTime() > now.getTime(),
  };
}

// ------------------------------------------------------------------ announcements

export async function createAnnouncement(db: Db, p: Principal, input: AnnouncementInput, now: Date) {
  if (input.campusId) {
    const c = await maybeOne(db, `SELECT id FROM campuses WHERE id = $1`, [input.campusId]);
    if (!c) throw notFound('Campus');
  }
  if (input.kind === 'emergency' && input.audience === 'teachers') throw badRequest('emergency_audience', 'Emergencies go to everyone or to guardians');
  const a = await one<{ id: string }>(
    db,
    `INSERT INTO announcements (org_id, campus_id, kind, audience, title, body, starts_at, ends_at, important, requires_ack, rsvp, created_by, created_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING id`,
    [p.orgId, input.campusId ?? null, input.kind, input.audience, input.title, input.body, input.startsAt ?? null, input.endsAt ?? null,
      input.important || input.kind === 'emergency', input.requiresAck, input.rsvp, p.userId, now],
  );
  // Guardians are alerted through the notification rules; the message carries the title only.
  if (input.audience === 'guardians' || input.audience === 'everyone') {
    const type = input.kind === 'emergency' ? 'emergency' : 'school_event';
    await enqueue(db, p.orgId, type, `${type}:${a.id}`, { announcementId: a.id, audienceAll: true, campusId: input.campusId ?? null, title: input.title, at: input.startsAt ?? now.toISOString() });
  }
  await audit(db, p.orgId, p.userId, 'announcement.published', 'announcement', a.id, { kind: input.kind, audience: input.audience });
  return a;
}

/** Announcements this person may see, with their own response. */
export async function listAnnouncements(db: Db, p: Principal, now: Date, opts: { includePast?: boolean } = {}) {
  const roles = p.roles;
  const isStaff = roles.some((r) => ['org_admin', 'manager', 'finance', 'teacher', 'support'].includes(r));
  const audiences = [
    'everyone',
    ...(roles.includes('teacher') ? ['teachers', 'staff'] : []),
    ...(isStaff && !roles.includes('teacher') ? ['staff'] : []),
    ...(roles.includes('guardian') || roles.includes('student') ? ['guardians'] : []),
    // Publishers see everything they can publish.
    ...(hasPermission(p, 'announcements.write') ? ['teachers', 'staff', 'guardians'] : []),
  ];
  const rows = await many(
    db,
    `SELECT a.id, a.kind, a.audience, a.title, a.body, a.starts_at AS "startsAt", a.ends_at AS "endsAt", a.important,
            a.requires_ack AS "requiresAck", a.rsvp, a.created_at AS "createdAt", a.cancelled_at AS "cancelledAt", c.name AS "campusName",
            r.acknowledged_at AS "acknowledgedAt", r.rsvp AS "myRsvp",
            (SELECT count(*) FROM announcement_responses x WHERE x.announcement_id = a.id AND x.acknowledged_at IS NOT NULL)::int AS "ackCount",
            (SELECT count(*) FROM announcement_responses x WHERE x.announcement_id = a.id AND x.rsvp = 'yes')::int AS "rsvpYes"
     FROM announcements a LEFT JOIN campuses c ON c.id = a.campus_id
     LEFT JOIN announcement_responses r ON r.announcement_id = a.id AND r.user_id = $1
     WHERE a.audience = ANY($2::text[]) AND ($3 OR a.cancelled_at IS NULL)
       AND ($3 OR COALESCE(a.ends_at, a.starts_at, a.created_at + interval '30 days') >= $4::timestamptz - interval '1 day')
     ORDER BY a.important DESC, COALESCE(a.starts_at, a.created_at) DESC LIMIT 100`,
    [p.userId, [...new Set(audiences)], !!opts.includePast, now],
  );
  const canSeeCounts = hasPermission(p, 'announcements.write');
  return rows.map((r) => ({
    ...r, startsAt: iso(r.startsAt), endsAt: iso(r.endsAt), createdAt: iso(r.createdAt), cancelledAt: iso(r.cancelledAt), acknowledgedAt: iso(r.acknowledgedAt),
    ackCount: canSeeCounts ? r.ackCount : undefined, rsvpYes: canSeeCounts ? r.rsvpYes : undefined,
  }));
}

export async function respond(db: Db, p: Principal, id: string, input: { acknowledge?: boolean; rsvp?: 'yes' | 'no' | 'maybe' }, now: Date) {
  const visible = (await listAnnouncements(db, p, now, { includePast: true })).find((a) => a.id === id);
  if (!visible) throw notFound('Announcement');
  if (input.rsvp && !visible.rsvp) throw badRequest('no_rsvp', 'This announcement does not take RSVPs');
  await db.query(
    `INSERT INTO announcement_responses (org_id, announcement_id, user_id, acknowledged_at, rsvp, updated_at)
     VALUES ($1, $2, $3, CASE WHEN $4 THEN $6::timestamptz END, $5, $6)
     ON CONFLICT (announcement_id, user_id) DO UPDATE SET
       acknowledged_at = COALESCE(announcement_responses.acknowledged_at, EXCLUDED.acknowledged_at),
       rsvp = COALESCE(EXCLUDED.rsvp, announcement_responses.rsvp), updated_at = EXCLUDED.updated_at`,
    [p.orgId, id, p.userId, !!input.acknowledge, input.rsvp ?? null, now],
  );
  return { ok: true };
}

export async function announcementResponses(db: Db, id: string) {
  return many(
    db,
    `SELECT u.full_name AS "name", r.acknowledged_at AS "acknowledgedAt", r.rsvp FROM announcement_responses r JOIN users u ON u.id = r.user_id
     WHERE r.announcement_id = $1 ORDER BY u.full_name`,
    [id],
  );
}

// ------------------------------------------------------------------ student information center (14)

export async function studentInfo(db: Db, studentId: string, now: Date, today: string) {
  const s = await maybeOne(db, `SELECT s.id, s.first_name, s.campus_id FROM students s WHERE s.id = $1`, [studentId]);
  if (!s) throw notFound('Student');
  const upcoming = (await many(
    db,
    `SELECT ${OCC_COLS} FROM occurrences o ${OCC_JOINS}
     WHERE o.group_id IN (SELECT group_id FROM enrollments WHERE student_id = $1 AND status = 'active')
       AND o.ends_at >= $2 AND o.local_date <= $3::date
     ORDER BY o.starts_at LIMIT 60`,
    [studentId, now, addDays(today, 14)],
  )).map((r) => mapOcc(r, now));
  // In its planned window and not already ended by the teacher.
  const current = upcoming.find((o) => o.status !== 'cancelled' && o.sessionState !== 'ended' && new Date(o.startsAt!).getTime() <= now.getTime() && new Date(o.endsAt!).getTime() > now.getTime()) ?? null;
  const next = upcoming.find((o) => o.status !== 'cancelled' && new Date(o.startsAt!).getTime() > now.getTime()) ?? null;
  const calendar = await many(
    db,
    `SELECT id, kind, title, to_char(starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(ends_on, 'YYYY-MM-DD') AS "endsOn"
     FROM calendar_events WHERE ends_on >= $1::date AND starts_on <= $2::date AND (campus_id IS NULL OR campus_id = $3) ORDER BY starts_on`,
    [today, addDays(today, 60), s.campus_id],
  );
  const att = await one(
    db,
    `SELECT count(*) FILTER (WHERE a.status = 'present')::int AS present, count(*) FILTER (WHERE a.status = 'late')::int AS late,
            count(*) FILTER (WHERE a.status = 'absent')::int AS absent
     FROM attendance_records a JOIN occurrences o ON o.id = a.occurrence_id
     WHERE a.student_id = $1 AND o.local_date BETWEEN $2::date AND $3::date`,
    [studentId, addDays(today, -30), today],
  );
  return {
    studentId, now: now.toISOString(),
    current,
    next: next ? { ...next, startsInSeconds: Math.round((new Date(next.startsAt!).getTime() - now.getTime()) / 1000) } : null,
    upcoming,
    calendar,
    attendanceLast30Days: att,
    /** Issued certificates (39). Grades, assignments and materials: GET /v1/students/:id/learning. */
    certificates: (await many(
      db,
      `SELECT id, serial, kind, title, to_char(issued_on, 'YYYY-MM-DD') AS "issuedOn", to_char(expires_on, 'YYYY-MM-DD') AS "expiresOn",
              CASE WHEN status = 'valid' AND expires_on IS NOT NULL AND expires_on < $2::date THEN 'expired' ELSE status END AS status
       FROM certificates WHERE student_id = $1 AND status <> 'superseded' ORDER BY issued_on DESC LIMIT 20`,
      [studentId, today],
    )),
  };
}

// ------------------------------------------------------------------ teacher information center (15)

export async function teacherInfo(db: Db, p: Principal, from: string, to: string, now: Date) {
  if (!p.teacherId) throw forbidden('No teacher profile');
  const teacher = { id: p.teacherId };
  const schedule = (await many(
    db,
    `SELECT ${OCC_COLS} FROM occurrences o ${OCC_JOINS}
     WHERE o.teacher_id = $1 AND o.local_date BETWEEN $2::date AND $3::date ORDER BY o.starts_at`,
    [teacher.id, from, to],
  )).map((r) => mapOcc(r, now));
  const nonWorking = await many(
    db,
    `SELECT id, kind, title, to_char(starts_on, 'YYYY-MM-DD') AS "startsOn", to_char(ends_on, 'YYYY-MM-DD') AS "endsOn"
     FROM calendar_events WHERE ends_on >= $1::date AND starts_on <= $2::date ORDER BY starts_on`,
    [from, to],
  );
  const changes = await many(
    db,
    `SELECT x.kind, x.before, x.after, x.reason, x.at, g.name AS "groupName" FROM occurrence_changes x
     JOIN occurrences o ON o.id = x.occurrence_id JOIN groups g ON g.id = o.group_id
     WHERE o.teacher_id = $1 AND o.local_date >= $2::date - 7 ORDER BY x.at DESC LIMIT 30`,
    [teacher.id, from],
  );
  const plannedMinutes = schedule.filter((o) => o.status !== 'cancelled')
    .reduce((s, o) => s + Math.round((new Date(o.endsAt!).getTime() - new Date(o.startsAt!).getTime()) / 60000) - o.plannedBreakMinutes, 0);
  return {
    from, to, schedule, nonWorkingDays: nonWorking, recentChanges: changes.map((c) => ({ ...c, at: iso(c.at) })),
    totals: { classes: schedule.filter((o) => o.status !== 'cancelled').length, cancelled: schedule.filter((o) => o.status === 'cancelled').length, plannedMinutes },
    announcements: await listAnnouncements(db, p, now),
    /** The teacher's own leave overlapping the window (25-27). Withdrawn requests are left out. */
    leave: await many(
      db,
      `SELECT l.id, l.number, lt.name_sq AS "typeSq", lt.name_en AS "typeEn", to_char(l.start_date, 'YYYY-MM-DD') AS "startDate",
              to_char(l.end_date, 'YYYY-MM-DD') AS "endDate", l.minutes, l.status
       FROM leave_requests l JOIN leave_types lt ON lt.id = l.leave_type_id
       WHERE l.user_id = $1 AND l.status <> 'withdrawn' AND l.end_date >= $2::date AND l.start_date <= $3::date ORDER BY l.start_date`,
      [p.userId, from, to],
    ),
    /** Classes handed to a substitute ("given") or covered for someone else ("covering") in the window (28). */
    substitutions: (await many(
      db,
      `SELECT s.id, s.status, CASE WHEN s.original_teacher_id = $1 THEN 'given' ELSE 'covering' END AS role,
              o.id AS "occurrenceId", o.starts_at AS "startsAt", o.ends_at AS "endsAt", g.name AS "groupName",
              ot.display_name AS "originalTeacher", st.display_name AS "substituteTeacher"
       FROM substitutions s JOIN occurrences o ON o.id = s.occurrence_id JOIN groups g ON g.id = o.group_id
       JOIN teachers ot ON ot.id = s.original_teacher_id LEFT JOIN teachers st ON st.id = s.substitute_teacher_id
       WHERE (s.original_teacher_id = $1 OR s.substitute_teacher_id = $1) AND s.status <> 'withdrawn'
         AND o.local_date BETWEEN $2::date AND $3::date ORDER BY o.starts_at`,
      [teacher.id, from, to],
    )).map((r) => ({ ...r, startsAt: iso(r.startsAt), endsAt: iso(r.endsAt) })),
  };
}

// ------------------------------------------------------------------ daily guardian report (17)

export async function dailyReport(db: Db, studentId: string, date: string, now: Date) {
  const s = await maybeOne(db, `SELECT s.id, s.first_name || ' ' || s.last_name AS name, c.timezone, c.id AS campus_id FROM students s JOIN campuses c ON c.id = s.campus_id WHERE s.id = $1`, [studentId]);
  if (!s) throw notFound('Student');
  const campusEvents = await many(
    db,
    `SELECT p.direction, p.source, p.occurred_at AS "at", c.name AS "campusName" FROM campus_presence_events p JOIN campuses c ON c.id = p.campus_id
     WHERE p.student_id = $1 AND p.direction IN ('entry','exit') AND p.duplicate_of IS NULL
       AND NOT EXISTS (SELECT 1 FROM campus_presence_events v WHERE v.voids_event_id = p.id)
       AND (p.occurred_at AT TIME ZONE c.timezone)::date = $2::date
     ORDER BY p.occurred_at`,
    [studentId, date],
  );
  const firstEntry = campusEvents.find((e) => e.direction === 'entry');
  const lastExit = [...campusEvents].reverse().find((e) => e.direction === 'exit');
  const lessons = (await many(
    db,
    `SELECT ${OCC_COLS}, a.status AS "attendance", a.confirmed_at AS "confirmedAt"
     FROM occurrences o ${OCC_JOINS} LEFT JOIN attendance_records a ON a.occurrence_id = o.id AND a.student_id = $1
     WHERE o.local_date = $2::date AND o.group_id IN (
       SELECT group_id FROM enrollments WHERE student_id = $1 AND status IN ('active','completed') AND start_date <= $2::date AND (end_date IS NULL OR end_date >= $2::date))
     ORDER BY o.starts_at`,
    [studentId, date],
  )).map((r) => {
    const o = mapOcc(r, now);
    // Only a teacher confirmation counts; a started class without one is "unconfirmed".
    const status = o.status === 'cancelled' ? 'cancelled' : r.attendance ?? (new Date(o.startsAt!).getTime() <= now.getTime() ? 'unconfirmed' : 'upcoming');
    return { ...o, attendance: status, confirmedAt: iso(r.confirmedAt) };
  });
  const learningDay = await learningForDay(db, studentId, date, s.timezone);
  const tomorrow = addDays(date, 1);
  const tomorrowPlan = (await many(
    db,
    `SELECT ${OCC_COLS} FROM occurrences o ${OCC_JOINS}
     WHERE o.local_date = $2::date AND o.group_id IN (SELECT group_id FROM enrollments WHERE student_id = $1 AND status = 'active')
     ORDER BY o.starts_at`,
    [studentId, tomorrow],
  )).map((r) => mapOcc(r, now));
  const tomorrowCalendar = await many(
    db, `SELECT kind, title FROM calendar_events WHERE $1::date BETWEEN starts_on AND ends_on AND (campus_id IS NULL OR campus_id = $2)`, [tomorrow, s.campus_id]);
  return {
    studentId, studentName: s.name, date, generatedAt: now.toISOString(),
    campus: {
      entry: firstEntry ? { at: iso(firstEntry.at), source: firstEntry.source, campusName: firstEntry.campusName } : null,
      exit: lastExit ? { at: iso(lastExit.at), source: lastExit.source, campusName: lastExit.campusName } : null,
      /** "unconfirmed" means no verified gate event exists; it does not mean the child was not there. */
      entryStatus: firstEntry ? 'verified' : 'unconfirmed',
      exitStatus: lastExit ? 'verified' : firstEntry ? 'unconfirmed' : 'unconfirmed',
      events: campusEvents.map((e) => ({ ...e, at: iso(e.at) })),
    },
    lessons,
    counts: {
      attended: lessons.filter((l) => l.attendance === 'present' || l.attendance === 'late').length,
      late: lessons.filter((l) => l.attendance === 'late').length,
      absent: lessons.filter((l) => l.attendance === 'absent').length,
      unconfirmed: lessons.filter((l) => l.attendance === 'unconfirmed').length,
      cancelled: lessons.filter((l) => l.attendance === 'cancelled').length,
    },
    grades: { available: true, items: learningDay.grades },
    homework: { available: true, items: learningDay.homework },
    tomorrow: { date: tomorrow, lessons: tomorrowPlan, calendar: tomorrowCalendar },
  };
}

/** Worker: at each school's report time, one notification per child (and verified guardian) with a link to the signed-in view. */
export async function runDailyReports(database: Database, now: Date): Promise<number> {
  const due = await database.withUser(null, (db) => many<{ org_id: string; student_id: string; local_date: Date | string }>(db, `SELECT * FROM daily_reports_due($1)`, [now]));
  let n = 0;
  for (const d of due) {
    const date = typeof d.local_date === 'string' ? d.local_date : d.local_date.toISOString().slice(0, 10);
    await database.withTenant({ orgId: d.org_id, userId: null }, async (db) => {
      const ins = await db.query(`INSERT INTO daily_reports (org_id, student_id, local_date, created_at) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING`, [d.org_id, d.student_id, date, now]);
      if (!ins.rowCount) return;
      await enqueue(db, d.org_id, 'daily_report', `daily_report:${d.student_id}:${date}`, {
        studentId: d.student_id, date, link: `${webUrl()}/app/guardian?child=${d.student_id}&report=${date}`,
      });
      n++;
    });
  }
  return n;
}
