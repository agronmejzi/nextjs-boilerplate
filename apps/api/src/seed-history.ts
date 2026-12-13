/**
 * Demo history for local development (not used by automated tests): last
 * month's delivered classes for the two pilot teachers, so pay periods,
 * statements and the teacher pay dashboard have figures to show.
 *
 * Arben teaches Python Fillestar A on Mondays 17:00-20:00 with a 15-minute
 * unpaid break (165 payable minutes, EUR 41.25 at EUR 15/h). Vesa teaches on
 * Wednesdays 10:00-11:30 (90 minutes, EUR 24 at EUR 12 per 45 minutes). Every
 * record is approved except Vesa's last class, which stays pending.
 */
import pg from 'pg';
import { grossEarningCents } from '@edu/shared';
import type { SeedIds } from './seed';
import type { Db } from './db';
import { ensureLeaveTypes } from './services/hr';

export async function seedHistory(adminUrl: string, ids: SeedIds, today = new Date()): Promise<void> {
  const client = new pg.Client({ connectionString: adminUrl });
  await client.connect();
  try {
    await client.query('BEGIN');
    const first = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - 1, 1));
    const last = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 0));
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const plans = [
      { teacherId: ids.teacherArben, user: ids.users.teacher!, roomId: ids.roomA1, weekday: 1, start: '17:00', end: '20:00', breakMin: 15, basis: 'per_60_min' as const, rate: 1500 },
      { teacherId: ids.teacherVesa, user: ids.users.teacher2!, roomId: ids.roomA2, weekday: 3, start: '10:00', end: '11:30', breakMin: 0, basis: 'per_45_min' as const, rate: 1200 },
    ];
    for (const plan of plans) {
      const series = (await client.query(
        `INSERT INTO schedule_series (org_id, group_id, teacher_id, room_id, weekday, start_time, end_time, planned_break_minutes, timezone, effective_from, effective_to, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'Europe/Belgrade', $9, $10, $11) RETURNING id`,
        [ids.orgA, ids.groupPython, plan.teacherId, plan.roomId, plan.weekday, plan.start, plan.end, plan.breakMin, iso(first), iso(last), ids.users.admin],
      )).rows[0].id as string;
      const rate = (await client.query(`SELECT id FROM rate_versions WHERE teacher_id = $1 ORDER BY effective_from DESC LIMIT 1`, [plan.teacherId])).rows[0].id as string;
      const days: string[] = [];
      for (let d = new Date(first); d <= last; d.setUTCDate(d.getUTCDate() + 1)) {
        if (((d.getUTCDay() + 6) % 7) + 1 === plan.weekday) days.push(iso(d));
      }
      for (const [i, day] of days.entries()) {
        const occ = (await client.query(
          `INSERT INTO occurrences (org_id, series_id, group_id, teacher_id, room_id, local_date, starts_at, ends_at, planned_break_minutes, status)
           VALUES ($1, $2, $3, $4, $5, $6::date, ($6::date + $7::time) AT TIME ZONE 'Europe/Belgrade', ($6::date + $8::time) AT TIME ZONE 'Europe/Belgrade', $9, 'completed')
           RETURNING id, starts_at, ends_at`,
          [ids.orgA, series, ids.groupPython, plan.teacherId, plan.roomId, day, plan.start, plan.end, plan.breakMin],
        )).rows[0];
        const totalMin = (occ.ends_at.getTime() - occ.starts_at.getTime()) / 60_000;
        const payable = totalMin - plan.breakMin;
        const pending = plan.weekday === 3 && i === days.length - 1;
        const session = (await client.query(
          `INSERT INTO teaching_sessions (org_id, occurrence_id, teacher_id, state, started_at, ended_at, active_seconds, paused_seconds, planned_minutes, payable_minutes,
                                          approval_status, approved_by, approved_at)
           VALUES ($1, $2, $3, 'ended', $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
          [ids.orgA, occ.id, plan.teacherId, occ.starts_at, occ.ends_at, payable * 60, plan.breakMin * 60, payable, payable,
            pending ? 'pending' : 'approved', pending ? null : ids.users.manager, pending ? null : occ.ends_at],
        )).rows[0].id as string;
        const ev = (type: string, at: Date) => client.query(
          `INSERT INTO teaching_session_events (org_id, session_id, type, at, actor_user_id, idempotency_key) VALUES ($1, $2, $3, $4, $5, $6)`,
          [ids.orgA, session, type, at, plan.user, `seed-${session}-${type}`],
        );
        await ev('start', occ.starts_at);
        await ev('end', occ.ends_at);
        if (!pending) {
          await client.query(
            `INSERT INTO teaching_earnings (org_id, teaching_session_id, teacher_id, rate_version_id, payable_minutes, basis, rate_cents, amount_cents, approved_at, pay_month)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [ids.orgA, session, plan.teacherId, rate, payable, plan.basis, plan.rate, grossEarningCents(payable, { basis: plan.basis, rateCents: plan.rate }), occ.ends_at, iso(first)],
          );
        }
      }
    }
    // Leave: 20 annual days for this year and next for every staff member with a profile, plus 3 carried days for the teachers.
    await ensureLeaveTypes(client as unknown as Db, ids.orgA);
    const annual = (await client.query(`SELECT id FROM leave_types WHERE org_id = $1 AND code = 'annual'`, [ids.orgA])).rows[0].id as string;
    const profiles = (await client.query(`SELECT user_id, day_minutes, staff_type FROM staff_profiles WHERE org_id = $1`, [ids.orgA])).rows;
    for (const year of [today.getUTCFullYear(), today.getUTCFullYear() + 1]) {
      for (const pr of profiles) {
        await client.query(
          `INSERT INTO leave_ledger (org_id, user_id, leave_type_id, year, kind, minutes, note, created_by, created_at) VALUES ($1, $2, $3, $4, 'entitlement', $5, $6, $7, now())`,
          [ids.orgA, pr.user_id, annual, year, 20 * pr.day_minutes, `Annual entitlement ${year}`, ids.users.admin],
        );
        if (pr.staff_type === 'teacher' && year === today.getUTCFullYear()) {
          await client.query(
            `INSERT INTO leave_ledger (org_id, user_id, leave_type_id, year, kind, minutes, note, created_by, created_at) VALUES ($1, $2, $3, $4, 'carryover', $5, $6, $7, now())`,
            [ids.orgA, pr.user_id, annual, year, 3 * pr.day_minutes, `Carried from ${year - 1}`, ids.users.admin],
          );
        }
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}
