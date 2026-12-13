/**
 * HR dashboard (requirement 30).
 *
 * `headcount` buckets are mutually exclusive and always add up to the number of active staff.
 * `indicators` can overlap (a person can be late and also have overtime waiting) and are never summed.
 */
import { many, one, type Db } from '../db';
import { hasPermission, type Principal } from '../auth';
import { forbidden } from '../errors';
import { localDateIn, pendingOvertime, staffDay } from './staff-attendance';
import { ensureProfile } from './hr';

const STAFF_ROLES = ['org_admin', 'manager', 'teacher', 'finance'];
const TZ = 'Europe/Belgrade';

export type Bucket = 'on_leave' | 'present' | 'not_yet_in' | 'absent' | 'scheduled_off' | 'not_tracked';

const addDays = (d: string, n: number) => {
  const x = new Date(`${d}T00:00:00Z`);
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
};

export async function hrDashboard(db: Db, p: Principal, date: string, now: Date) {
  if (!hasPermission(p, 'hr.read')) throw forbidden('HR dashboard needs HR access');
  const canMedical = hasPermission(p, 'hr.medical');
  const staff = await many(
    db,
    `SELECT DISTINCT ON (u.id) u.id AS user_id, u.full_name, m.role FROM memberships m JOIN users u ON u.id = m.user_id
     WHERE m.status = 'active' AND m.role = ANY($1) ORDER BY u.id, m.role`,
    [STAFF_ROLES],
  );
  for (const s of staff) await ensureProfile(db, p.orgId, s.user_id);
  const profiles = await many(
    db,
    `SELECT sp.user_id, sp.manager_user_id, sp.tracks_shifts, sp.shift_times, sp.late_grace_minutes, sp.work_schedule, to_char(sp.shifts_from, 'YYYY-MM-DD') AS shifts_from, sp.department,
            COALESCE(c.timezone, $1) AS timezone
     FROM staff_profiles sp LEFT JOIN campuses c ON c.id = sp.campus_id`,
    [TZ],
  );
  const profByUser = new Map(profiles.map((x) => [x.user_id, x]));

  const leaveToday = await many(
    db,
    `SELECT lr.user_id, lr.start_time IS NOT NULL AS partial, lt.code, lt.name_sq, lt.name_en, lt.medical
     FROM leave_requests lr JOIN leave_types lt ON lt.id = lr.leave_type_id
     WHERE lr.status = 'approved' AND $1::date BETWEEN lr.start_date AND lr.end_date`,
    [date],
  );
  const teachingToday = new Set((await many(
    db,
    `SELECT DISTINCT t.user_id FROM occurrences o JOIN teachers t ON t.id = o.teacher_id WHERE o.local_date = $1 AND o.status <> 'cancelled'`,
    [date],
  )).map((r) => r.user_id));

  const headcount: Record<Bucket, number> = { on_leave: 0, present: 0, not_yet_in: 0, absent: 0, scheduled_off: 0, not_tracked: 0 };
  const people: { userId: string; fullName: string; department: string | null; bucket: Bucket; teachingToday: boolean; lateMinutes: number }[] = [];
  const late: { userId: string; fullName: string; minutes: number }[] = [];
  const early: { userId: string; fullName: string; minutes: number }[] = [];
  for (const s of staff) {
    const prof = profByUser.get(s.user_id)!;
    const fullLeave = leaveToday.some((l) => l.user_id === s.user_id && !l.partial);
    let bucket: Bucket;
    let lateMinutes = 0;
    if (prof.tracks_shifts) {
      const day = await staffDay(db, prof, date, now);
      lateMinutes = day.lateMinutes;
      if (day.lateMinutes > 0) late.push({ userId: s.user_id, fullName: s.full_name, minutes: day.lateMinutes });
      if (day.earlyDepartureMinutes > 0) early.push({ userId: s.user_id, fullName: s.full_name, minutes: day.earlyDepartureMinutes });
      bucket = day.status === 'on_leave' ? 'on_leave'
        : ['working', 'on_break', 'out', 'checked_out', 'invalid'].includes(day.status) ? 'present'
        : day.status === 'absent' ? 'absent'
        : day.status === 'not_started' ? 'not_yet_in'
        : 'scheduled_off';
    } else {
      bucket = fullLeave ? 'on_leave' : 'not_tracked';
    }
    headcount[bucket]++;
    people.push({ userId: s.user_id, fullName: s.full_name, department: prof.department, bucket, teachingToday: teachingToday.has(s.user_id), lateMinutes });
  }

  // On leave by type (includes partial-day leave, so it can differ from the on_leave headcount).
  const byType = new Map<string, { code: string; name: string; nameEn: string; count: number }>();
  for (const l of leaveToday) {
    const restricted = l.medical && !canMedical;
    const k = restricted ? 'restricted' : l.code;
    const cur = byType.get(k) ?? { code: k, name: restricted ? 'Pushim (i kufizuar)' : l.name_sq, nameEn: restricted ? 'Leave (restricted)' : l.name_en, count: 0 };
    cur.count++;
    byType.set(k, cur);
  }

  const pendingRequests = await one(
    db,
    `SELECT count(*)::int AS n, min(created_at) AS oldest FROM leave_requests WHERE status IN ('pending','info_requested')`,
  );
  const in60 = addDays(date, 60);
  const contracts = await many(
    db,
    `SELECT sp.user_id AS "userId", u.full_name AS "fullName", 'contract' AS kind, to_char(sp.contract_end, 'YYYY-MM-DD') AS date
       FROM staff_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.contract_end BETWEEN $1 AND $2
     UNION ALL
     SELECT sp.user_id, u.full_name, 'probation', to_char(sp.probation_end, 'YYYY-MM-DD')
       FROM staff_profiles sp JOIN users u ON u.id = sp.user_id WHERE sp.probation_end BETWEEN $1 AND $2
     UNION ALL
     SELECT r.user_id, u.full_name, 'credential', to_char(r.valid_until, 'YYYY-MM-DD')
       FROM staff_records r JOIN users u ON u.id = r.user_id WHERE r.kind = 'credential' AND r.valid_until BETWEEN $1 AND $2
     ORDER BY 4`,
    [date, in60],
  );
  const gaps = await many(
    db,
    `SELECT s.status, count(*)::int AS n, min(o.starts_at) AS first
     FROM substitutions s JOIN occurrences o ON o.id = s.occurrence_id
     WHERE s.status IN ('open','proposed','declined','uncovered') AND o.starts_at >= $1 AND o.status <> 'cancelled'
       AND NOT EXISTS (SELECT 1 FROM substitutions s2 WHERE s2.occurrence_id = s.occurrence_id AND s2.status = 'confirmed')
     GROUP BY s.status`,
    [now],
  );
  const overtime = await pendingOvertime(db, p, addDays(date, -31), date, now);

  return {
    date,
    totalStaff: staff.length,
    headcount,
    people: people.sort((a, b) => a.fullName.localeCompare(b.fullName)),
    leaveByType: [...byType.values()],
    indicators: {
      late,
      earlyDeparture: early,
      pendingLeaveRequests: { count: pendingRequests.n, oldest: pendingRequests.oldest ? pendingRequests.oldest.toISOString() : null },
      expiring: contracts,
      staffingGaps: {
        classesWithoutCover: gaps.reduce((a, g) => a + g.n, 0),
        byStatus: Object.fromEntries(gaps.map((g) => [g.status, g.n])),
        first: gaps.length ? new Date(Math.min(...gaps.map((g) => g.first.getTime()))).toISOString() : null,
      },
      overtimeAwaitingApproval: { count: overtime.length, minutes: overtime.reduce((a, o) => a + o.overtimeMinutes, 0) },
    },
    today: localDateIn(now, TZ),
  };
}
