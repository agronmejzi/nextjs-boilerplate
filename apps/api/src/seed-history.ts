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
import { END_OF_COURSE_QUESTIONS, enabledModules, grossEarningCents, periodEnd, starterSite } from '@edu/shared';
import { DEMO_PASSWORD, type SeedIds } from './seed';
import { hashPassword } from './auth';
import type { Db } from './db';
import { ensureLeaveTypes } from './services/hr';
import { ensureScales } from './services/learning';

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
    // Course profitability demo (requirement 24): last month's Python group as a one-month course. Three of the
    // seeded students are enrolled at the group fee, two have paid (one in part), plus room rates and cost entries.
    const fee = Number((await client.query(`SELECT fee_cents FROM groups WHERE id = $1`, [ids.groupPython])).rows[0].fee_cents);
    const students = (await client.query(`SELECT id FROM students WHERE org_id = $1 ORDER BY student_number LIMIT 3`, [ids.orgA])).rows;
    for (const [i, st] of students.entries()) {
      const enr = (await client.query(
        `INSERT INTO enrollments (org_id, student_id, group_id, status, start_date, end_date) VALUES ($1, $2, $3, 'completed', $4, $5) RETURNING id`,
        [ids.orgA, st.id, ids.groupPython, iso(first), iso(last)])).rows[0].id;
      const inv = (await client.query(
        `INSERT INTO invoices (org_id, number, student_id, enrollment_id, description, issue_date, due_date, total_cents)
         VALUES ($1, $2, $3, $4, 'Python Fillestar A (demo)', $5, $6, $7) RETURNING id`,
        [ids.orgA, `DEMO-${String(i + 1).padStart(4, '0')}`, st.id, enr, iso(first), iso(last), fee])).rows[0].id;
      await client.query(`INSERT INTO invoice_installments (org_id, invoice_id, seq, due_date, amount_cents) VALUES ($1, $2, 1, $3, $4)`, [ids.orgA, inv, iso(last), fee]);
      const paid = i === 0 ? fee : i === 1 ? Math.round(fee / 2) : 0;
      if (paid) {
        const pay = (await client.query(
          `INSERT INTO payments (org_id, student_id, kind, amount_cents, method, received_on, idempotency_key, recorded_by)
           VALUES ($1, $2, 'payment', $3, 'bank_transfer', $4, $5, $6) RETURNING id`,
          [ids.orgA, st.id, paid, iso(new Date(first.getTime() + 9 * 86_400_000)), `seed-pay-${inv}`, ids.users.finance])).rows[0].id;
        await client.query(`INSERT INTO payment_allocations (org_id, payment_id, invoice_id, amount_cents) VALUES ($1, $2, $3, $4)`, [ids.orgA, pay, inv, paid]);
      }
    }
    await client.query(`UPDATE rooms SET hourly_cost_cents = 600 WHERE id = $1`, [ids.roomA1]);
    await client.query(`UPDATE rooms SET hourly_cost_cents = 400 WHERE id = $1`, [ids.roomA2]);
    await client.query(
      `INSERT INTO group_costs (org_id, group_id, kind, amount_cents, incurred_on, note, created_by, created_at) VALUES ($1, $2, 'material', 4500, $3, 'Arduino starter kits', $4, now())`,
      [ids.orgA, ids.groupPython, iso(first), ids.users.finance]);
    await client.query(
      `INSERT INTO overhead_costs (org_id, month, campus_id, amount_cents, note, created_by, created_at) VALUES ($1, $2, NULL, 40000, 'Rent and utilities share (demo)', $3, now())`,
      [ids.orgA, iso(first), ids.users.finance]);

    // Admissions (34): a small pipeline last month and this month, with ad spend, so the report has figures.
    const programPy = (await client.query(`SELECT program_id FROM groups WHERE id = $1`, [ids.groupPython])).rows[0].program_id as string;
    const lead = async (n: number, source: string, campaign: string | null, first: string, last: string, phone: string, stage: string, daysAgo: number, assignee: string) => {
      const at = new Date(today.getTime() - daysAgo * 86400000);
      const id = (await client.query(
        `INSERT INTO leads (org_id, number, source, campaign, first_name, last_name, phone, program_id, campus_id, stage, lost_reason, assigned_user_id, consent_contact, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, true, $13, $13) RETURNING id`,
        [ids.orgA, `LEAD-${String(n).padStart(5, '0')}`, source, campaign, first, last, phone, programPy, ids.campusPristina, stage,
          stage === 'lost' ? 'Zgjodhi një kurs tjetër (demo)' : null, assignee, at])).rows[0].id as string;
      await client.query(`INSERT INTO lead_activities (org_id, lead_id, kind, body, data, at) VALUES ($1, $2, 'inquiry', $3, $4, $5)`,
        [ids.orgA, id, 'Pyetje për kursin e Python (demo)', JSON.stringify({ source, campaign }), at]);
      return id;
    };
    const mgr = ids.users.manager!;
    const leadsDemo: [string, string | null, string, string, string, string, number][] = [
      ['facebook', 'Python vjeshtë', 'Arta', 'Kelmendi', '38344100201', 'new', 2],
      ['facebook', 'Python vjeshtë', 'Ilir', 'Shala', '38344100202', 'contacted', 6],
      ['instagram', 'Python vjeshtë', 'Era', 'Morina', '38344100203', 'appointment', 9],
      ['web_form', null, 'Gent', 'Hoti', '38344100204', 'applied', 12],
      ['whatsapp', null, 'Lira', 'Bajrami', '38344100205', 'lost', 20],
      ['facebook', 'Python vjeshtë', 'Valon', 'Rama', '38344100206', 'lost', 35],
      ['walk_in', null, 'Drita', 'Kastrati', '38344100207', 'contacted', 40],
    ];
    for (const [i, l] of leadsDemo.entries()) await lead(i + 1, ...l, mgr);
    await client.query(`INSERT INTO org_counters (org_id, key, value) VALUES ($1, 'lead', $2) ON CONFLICT (org_id, key) DO UPDATE SET value = $2`, [ids.orgA, leadsDemo.length]);
    await client.query(
      `INSERT INTO campaign_costs (org_id, source, campaign, month, amount_cents, note, created_by, created_at) VALUES
         ($1, 'facebook', 'Python vjeshtë', $2, 12000, 'Facebook ads (demo)', $3, now()), ($1, 'instagram', 'Python vjeshtë', $2, 6000, 'Instagram ads (demo)', $3, now())`,
      [ids.orgA, iso(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1))), mgr]);

    // Online enrollment (35): Web Frontend B opens on Saturdays 10:00-12:00 from next Saturday for 12 weeks.
    const web = (await client.query(`SELECT id FROM groups WHERE org_id = $1 AND name = 'Web Frontend B'`, [ids.orgA])).rows[0].id as string;
    const sat = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
    do sat.setUTCDate(sat.getUTCDate() + 1); while (sat.getUTCDay() !== 6);
    const satEnd = new Date(sat.getTime() + 11 * 7 * 86400000);
    const webSeries = (await client.query(
      `INSERT INTO schedule_series (org_id, group_id, teacher_id, room_id, weekday, start_time, end_time, timezone, effective_from, effective_to, created_by)
       VALUES ($1, $2, $3, $4, 6, '10:00', '12:00', 'Europe/Belgrade', $5, $6, $7) RETURNING id`,
      [ids.orgA, web, ids.teacherVesa, ids.roomA2, iso(sat), iso(satEnd), ids.users.admin])).rows[0].id as string;
    for (let d = new Date(sat); d <= satEnd; d.setUTCDate(d.getUTCDate() + 7)) {
      await client.query(
        `INSERT INTO occurrences (org_id, series_id, group_id, teacher_id, room_id, local_date, starts_at, ends_at)
         VALUES ($1, $2, $3, $4, $5, $6::date, ($6::date + time '10:00') AT TIME ZONE 'Europe/Belgrade', ($6::date + time '12:00') AT TIME ZONE 'Europe/Belgrade')`,
        [ids.orgA, webSeries, web, ids.teacherVesa, ids.roomA2, iso(d)]);
    }

    // Group formation (37): 47 synthetic applicants waiting for Python in Prishtinë (a third only on Saturdays,
    // a third only on weekday evenings, the rest flexible) and two advanced applicants.
    const pyProg = (await client.query(`SELECT id FROM programs WHERE org_id = $1 AND code = 'PY'`, [ids.orgA])).rows[0].id as string;
    const firstNames = ['Arta', 'Blerim', 'Dafina', 'Egzon', 'Fjolla', 'Gent', 'Hana', 'Ilir', 'Jeta', 'Kushtrim', 'Liridona', 'Mal', 'Nora', 'Orges', 'Pranvera', 'Rron'];
    const lastNames = ['Berisha', 'Gashi', 'Hoxha', 'Krasniqi', 'Morina', 'Shala', 'Kelmendi', 'Rama'];
    const evenings = [1, 2, 3, 4].map((d) => ({ weekday: d, from: '16:30', to: '20:30' }));
    for (let i = 0; i < 49; i++) {
      const availability = i % 3 === 0 ? [{ weekday: 6, from: '09:00', to: '14:00' }] : i % 3 === 1 ? evenings : [];
      await client.query(
        `INSERT INTO waitlist_entries (org_id, program_id, campus_id, level, first_name, last_name, date_of_birth, availability, notes, created_by, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'DEMO', $9, now() - make_interval(days => $10), now() - make_interval(days => $10))`,
        [ids.orgA, pyProg, ids.campusPristina, i >= 47 ? 'advanced' : 'beginner', firstNames[i % firstNames.length], lastNames[(Math.floor(i / firstNames.length) * 3 + i) % lastNames.length],
          `${1995 + (i % 12)}-0${1 + (i % 9)}-1${i % 9}`, JSON.stringify(availability), ids.users.admin, 60 - i]);
    }

    // Student support (38): Dren follows Web Frontend B (DEMO enrollment, no invoice). His last two tests are well
    // below the earlier four and two homeworks are past due without a submission, so a support check flags both.
    const dayAgo = (n: number) => new Date(today.getTime() - n * 86400000);
    await client.query(`INSERT INTO enrollments (org_id, student_id, group_id, status, start_date) VALUES ($1, $2, $3, 'active', $4)`,
      [ids.orgA, ids.studentDren, web, iso(dayAgo(70))]);
    await ensureScales(client as unknown as Db, ids.orgA);
    const scale = (await client.query(`SELECT id, max_value FROM grading_scales WHERE org_id = $1 AND kind = 'percentage' ORDER BY is_default DESC LIMIT 1`, [ids.orgA])).rows[0]
      ?? (await client.query(`SELECT id, max_value FROM grading_scales WHERE org_id = $1 AND is_default`, [ids.orgA])).rows[0];
    const tests: [string, number, number][] = [['Testi 1: HTML', 56, 85], ['Testi 2: CSS', 49, 80], ['Testi 3: Flexbox', 42, 90], ['Testi 4: Grid', 35, 85], ['Testi 5: JavaScript', 14, 58], ['Testi 6: DOM', 7, 52]];
    for (const [title, ago, pct] of tests) {
      const a = (await client.query(
        `INSERT INTO assessments (org_id, group_id, scale_id, kind, title, scheduled_at, accepts_submissions, status, published_at, created_by, created_at)
         VALUES ($1, $2, $3, 'test', $4, $5, false, 'published', $5, $6, $5) RETURNING id`,
        [ids.orgA, web, scale.id, `${title} (DEMO)`, dayAgo(ago), ids.users.admin])).rows[0].id;
      await client.query(
        `INSERT INTO grades (org_id, assessment_id, student_id, score, status, published_at, published_by, updated_by, updated_at) VALUES ($1, $2, $3, $4, 'published', $5, $6, $6, $5)`,
        [ids.orgA, a, ids.studentDren, Math.round(Number(scale.max_value) * pct) / 100, dayAgo(ago - 1), ids.users.admin]);
    }
    for (const [title, ago] of [['Detyra: faqja personale', 10], ['Detyra: formulari i kontaktit', 3]] as const) {
      await client.query(
        `INSERT INTO assessments (org_id, group_id, scale_id, kind, title, due_at, status, published_at, created_by, created_at)
         VALUES ($1, $2, $3, 'homework', $4, $5, 'published', $6, $7, $6)`,
        [ids.orgA, web, scale.id, `${title} (DEMO)`, dayAgo(ago), dayAgo(ago + 7), ids.users.admin]);
    }

    // Assets (42), DEMO: equipment in Prishtinë, one laptop on an overdue loan, markers below the reorder level.
    const roomLab = (await client.query(`SELECT id FROM rooms WHERE org_id = $1 AND name LIKE 'Salla 1%'`, [ids.orgA])).rows[0]?.id ?? null;
    const demoAssets: [string, string, string | null, number, string | null, number | null][] = [
      ['Laptop Dell Latitude 5440', 'computer', 'DL-5440-0091', 89900, iso(dayAgo(-20)), 12],
      ['Laptop Dell Latitude 5440', 'computer', 'DL-5440-0092', 89900, iso(dayAgo(-400)), 12],
      ['Projektor Epson EB-W51', 'projector', 'EPS-W51-3321', 52900, iso(dayAgo(-200)), 6],
      ['Printer 3D Prusa MK4', 'lab_equipment', 'PRU-MK4-118', 109900, null, 3],
      ['Libër: Python Crash Course', 'book', null, 3500, null, null],
    ];
    for (const [i, [name, category, serial, price, warranty, every]] of demoAssets.entries()) {
      const a = (await client.query(
        `INSERT INTO assets (org_id, tag, name, category, serial_number, campus_id, room_id, custodian_user_id, purchase_date, purchase_price_cents,
           warranty_until, maintenance_every_months, notes, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'DEMO', now(), now()) RETURNING id`,
        [ids.orgA, `A-${String(i + 1).padStart(6, '0')}`, name, category, serial, ids.campusPristina, roomLab, ids.users.admin,
          iso(dayAgo(300)), price, warranty, every])).rows[0].id as string;
      await client.query(`INSERT INTO asset_events (org_id, asset_id, kind, on_date, note, data, created_by, created_at) VALUES ($1, $2, 'created', $3, '', '{}', $4, now())`,
        [ids.orgA, a, iso(dayAgo(300)), ids.users.admin]);
      if (i === 1) {
        await client.query(
          `INSERT INTO asset_loans (org_id, asset_id, borrower_student_id, out_at, due_on, condition_out, created_by) VALUES ($1, $2, $3, $4, $5, 'Në rregull, me karikues', $6)`,
          [ids.orgA, a, ids.studentElira, dayAgo(10), iso(dayAgo(3)), ids.users.admin]);
        await client.query(`UPDATE assets SET status = 'on_loan' WHERE id = $1`, [a]);
      }
    }
    await client.query(`INSERT INTO org_counters (org_id, key, value) VALUES ($1, 'asset', $2) ON CONFLICT (org_id, key) DO UPDATE SET value = $2`, [ids.orgA, demoAssets.length]);
    for (const [name, unit, level, qty] of [['Markera për tabelë', 'copë', 10, 6], ['Letër A4', 'pako', 5, 18]] as const) {
      const it = (await client.query(`INSERT INTO stock_items (org_id, name, unit, campus_id, reorder_level, created_at) VALUES ($1, $2, $3, $4, $5, now()) RETURNING id`,
        [ids.orgA, name, unit, ids.campusPristina, level])).rows[0].id;
      await client.query(`INSERT INTO stock_movements (org_id, item_id, kind, delta, reason, created_by, created_at) VALUES ($1, $2, 'in', $3, 'Gjendja fillestare (DEMO)', $4, now())`,
        [ids.orgA, it, qty, ids.users.admin]);
    }

    // Staff tasks (43), DEMO: one objective, tasks across the board, one overdue, one weekly recurring, some done last week.
    const objective = (await client.query(
      `INSERT INTO objectives (org_id, title, description, owner_user_id, due_on, status, created_by, created_at, updated_at)
       VALUES ($1, 'Gati për semestrin e ri', 'DEMO', $2, $3, 'active', $2, now(), now()) RETURNING id`, [ids.orgA, ids.users.manager, iso(dayAgo(-30))])).rows[0].id;
    const demoTasks: [string, string | undefined, string, string, number, boolean, object | null, [string, boolean][]][] = [
      ['Përditëso planin e kursit Python', ids.users.teacher, 'in_progress', 'high', -3, true, null, [['Java 1-4', true], ['Java 5-8', true], ['Projekti final', false], ['Rishikimi', false]]],
      ['Kontrollo regjistrin e prezencës', ids.users.teacher2, 'todo', 'normal', -4, false, { freq: 'weekly', interval: 1 }, []],
      ['Porosit materiale për laboratorin', ids.users.manager, 'blocked', 'normal', 5, true, null, []],
      ['Dërgo ftesat për takimin me prindërit', ids.users.manager, 'todo', 'urgent', 2, false, null, []],
      ['Përgatit testin përfundimtar Web Frontend', ids.users.teacher2, 'todo', 'high', -10, true, null, []],
      ['Rinovo sigurimin e pajisjeve', ids.users.admin, 'done', 'normal', -6, false, null, []],
      ['Mbledh vlerësimet e studentëve', ids.users.teacher, 'done', 'normal', -8, true, null, []],
    ];
    for (const [i, [title, assignee, status, priority, dueIn, withObjective, recurrence, checklist]] of demoTasks.entries()) {
      const tk = (await client.query(
        `INSERT INTO tasks (org_id, number, title, description, status, priority, assignee_user_id, created_by, due_on, objective_id, recurrence, checklist,
           position, completed_at, created_at, updated_at)
         VALUES ($1, $2, $3, 'DEMO', $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $14) RETURNING id`,
        [ids.orgA, `T-${String(i + 1).padStart(6, '0')}`, title, status, priority, assignee, ids.users.manager, iso(dayAgo(-dueIn)),
          withObjective ? objective : null, recurrence ? JSON.stringify(recurrence) : null,
          JSON.stringify(checklist.map(([text, done]) => ({ text, done }))), i, status === 'done' ? dayAgo(7) : null, dayAgo(14)])).rows[0].id;
      if (recurrence) await client.query(`UPDATE tasks SET series_id = id WHERE id = $1`, [tk]);
      await client.query(`INSERT INTO task_comments (org_id, task_id, kind, body, author_id, created_at) VALUES ($1, $2, 'event', 'created', $3, $4)`,
        [ids.orgA, tk, ids.users.manager, dayAgo(14)]);
      if (i === 0) {
        await client.query(`INSERT INTO task_comments (org_id, task_id, kind, body, author_id, created_at) VALUES ($1, $2, 'comment', $3, $4, $5)`,
          [ids.orgA, tk, 'Projekti final pret miratimin e menaxherit. (DEMO)', ids.users.teacher, dayAgo(2)]);
      }
    }
    await client.query(`INSERT INTO org_counters (org_id, key, value) VALUES ($1, 'task', $2) ON CONFLICT (org_id, key) DO UPDATE SET value = $2`, [ids.orgA, demoTasks.length]);

    // Quality (44), DEMO: monthly learner surveys over the last 3 months with synthetic answers for both campuses
    // (Prizren below the threshold in one month), plus three feedback items.
    const questions = JSON.stringify(END_OF_COURSE_QUESTIONS.filter((q) => q.type !== 'text'));
    let seed = 7;
    const rnd = () => { seed = (seed * 9301 + 49297) % 233280; return seed / 233280; };
    for (const [ago, nP, nZ, base] of [[2, 14, 6, 3.6], [1, 16, 3, 3.9], [0, 12, 7, 4.2]] as const) {
      const month = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() - ago, 1));
      const opens = iso(month);
      const closes = iso(new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), ago === 0 ? Math.max(1, today.getUTCDate() - 1) : 20)));
      const label = month.toLocaleDateString('sq', { month: 'long', year: 'numeric', timeZone: 'UTC' });
      const sv = (await client.query(
        `INSERT INTO surveys (org_id, title, kind, audience, opens_on, closes_on, min_responses, questions, status, created_by, created_at)
         VALUES ($1, $2, 'periodic', 'learners', $3, $4, 5, $5, 'closed', $6, now()) RETURNING id`,
        [ids.orgA, `Kënaqësia e studentëve, ${label} (DEMO)`, opens, closes, questions, ids.users.manager])).rows[0].id;
      for (const [campus, n, shift] of [[ids.campusPristina, nP, 0.2], [ids.campusPrizren, nZ, -0.4]] as const) {
        for (let k = 0; k < n; k++) {
          const r = () => Math.max(1, Math.min(5, Math.round(base + shift + (rnd() - 0.5) * 2.2)));
          const answers = { overall: r(), instructor: r(), clarity: r(), facility: Math.max(1, r() - (campus === ids.campusPrizren ? 1 : 0)), recommend: Math.max(0, Math.min(10, Math.round((base + shift) * 2 + (rnd() - 0.5) * 4))) };
          await client.query(`INSERT INTO survey_responses (org_id, survey_id, campus_id, answers, submitted_on) VALUES ($1, $2, $3, $4, $5)`,
            [ids.orgA, sv, campus, JSON.stringify(answers), closes]);
        }
      }
    }
    const fbItems: [string, string, string, string, string, boolean, string, number][] = [
      ['complaint', 'safety', ids.campusPrizren, 'Dalja emergjente e bllokuar', 'Dalja emergjente në katin e dytë është e bllokuar me karrige të vjetra. (DEMO)', true, 'high', 2],
      ['suggestion', 'instruction', ids.campusPristina, 'Më shumë ushtrime praktike', 'Do të ishte mirë të kishim më shumë ushtrime praktike në fund të çdo ore. (DEMO)', false, 'low', 5],
      ['compliment', 'communication', ids.campusPristina, 'Faleminderit për njoftimet', 'Njoftimet ditore për prezencën janë shumë të dobishme. (DEMO)', false, 'low', 9],
    ];
    for (const [i, [kind, category, campus, subject, body, anonymous, severity, ago]] of fbItems.entries()) {
      await client.query(
        `INSERT INTO feedback_items (org_id, number, kind, category, campus_id, subject, body, submitted_by, submitter_role, severity, submitted_on, created_at, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'guardian', $9, $10, $11, $11)`,
        [ids.orgA, `F-${String(i + 1).padStart(6, '0')}`, kind, category, campus, subject, body, anonymous ? null : ids.users.guardian, severity, iso(dayAgo(ago)), dayAgo(ago)]);
    }
    await client.query(`INSERT INTO org_counters (org_id, key, value) VALUES ($1, 'feedback', $2) ON CONFLICT (org_id, key) DO UPDATE SET value = $2`, [ids.orgA, fbItems.length]);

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
    // DEMO subscription (49): the second school is a paying-style customer on Professional with illustrative invoices
    // (pricing not approved) and an open request to move to Business with WhatsApp. Scantech stays a pilot.
    {
      const monthStart = `${iso(today).slice(0, 7)}-01`;
      const prevStart = iso(first);
      const pe = (start: string) => periodEnd(start, 'monthly');
      await client.query(
        `UPDATE subscriptions SET plan_code = 'professional', status = 'active', addons = '{}', enabled_modules = $2, price_cents = 14900, addon_prices = '{}',
           illustrative = true, current_period_start = $3, current_period_end = $4, processed_on = $5 WHERE org_id = $1`,
        [ids.orgB, enabledModules('active', ['payroll', 'analytics'], []), monthStart, pe(monthStart), iso(today)]);
      for (const [n, start] of [[1, prevStart], [2, monthStart]] as const) {
        await client.query(
          `INSERT INTO subscription_invoices (org_id, number, period_start, period_end, issued_on, due_on, lines, total_cents, status, created_at)
           VALUES ($1, $2, $3, $4, $3, $3::date + 14, $5, 14900, 'illustrative', now())`,
          [ids.orgB, `SUB-ADD-0000${n}`, start, pe(start), JSON.stringify([{ description: 'Professional (monthly)', amountCents: 14900 }])]);
      }
      await client.query(`INSERT INTO org_counters (org_id, key, value) VALUES ($1, 'subscription_invoice', 2)`, [ids.orgB]);
      await client.query(
        `INSERT INTO subscription_change_requests (org_id, plan_code, interval, addons, note, requested_by, created_at)
         VALUES ($1, 'business', 'monthly', '{}', 'DEMO: duam WhatsApp dhe asistentin për prindërit.', $2, now())`,
        [ids.orgB, ids.users.adminB]);
    }

    // DEMO transport (40): one afternoon route home from the Prishtinë campus, driven by Arben, with two riders.
    {
      const veh = (await client.query(`INSERT INTO transport_vehicles (org_id, plate, capacity, notes, created_at) VALUES ($1, '01-DEMO-01', 18, 'DEMO minibus', now()) RETURNING id`, [ids.orgA])).rows[0].id;
      const drv = (await client.query(`INSERT INTO transport_drivers (org_id, name, phone, user_id, created_at) VALUES ($1, 'Arben Krasniqi', '+383 44 000 001', $2, now()) RETURNING id`, [ids.orgA, ids.users.teacher])).rows[0].id;
      const route = (await client.query(
        `INSERT INTO transport_routes (org_id, name, campus_id, direction, vehicle_id, driver_id, departure_time, weekdays, monthly_fare_cents, created_at)
         VALUES ($1, 'Linja Veternik (pasdite)', $2, 'from_school', $3, $4, '17:00', '{1,2,3,4,5,6,7}', 2500, now()) RETURNING id`,
        [ids.orgA, ids.campusPristina, veh, drv])).rows[0].id;
      const stopIds: string[] = [];
      for (const [i, [name, off]] of ([['Kampusi Prishtinë', 0], ['Dardania', 12], ['Veternik', 25]] as const).entries()) {
        stopIds.push((await client.query(`INSERT INTO transport_stops (org_id, route_id, position, name, offset_minutes) VALUES ($1,$2,$3,$4,$5) RETURNING id`, [ids.orgA, route, i + 1, name, off])).rows[0].id);
      }
      for (const [student, stop] of [[ids.studentElira, stopIds[1]], [ids.studentDren, stopIds[2]]] as const) {
        await client.query(`INSERT INTO transport_assignments (org_id, student_id, route_id, stop_id, valid_from, fare_cents, created_by, created_at) VALUES ($1,$2,$3,$4,$5,2500,$6,now())`,
          [ids.orgA, student, route, stop, iso(first), ids.users.admin]);
      }
    }

    // DEMO attendance for last month's held classes, so branch analytics (48) and dashboards show a realistic rate.
    // Deterministic: roughly 1 in 10 absent and 1 in 10 late.
    await client.query(
      `INSERT INTO attendance_records (org_id, occurrence_id, student_id, status, source, confirmed_by, confirmed_at)
       SELECT o.org_id, o.id, e.student_id,
              CASE abs(hashtext(o.id::text || e.student_id::text)) % 10 WHEN 0 THEN 'absent' WHEN 1 THEN 'late' ELSE 'present' END,
              'teacher_manual', $2, o.ends_at
       FROM occurrences o
       JOIN teaching_sessions ts ON ts.occurrence_id = o.id AND ts.state = 'ended'
       JOIN enrollments e ON e.group_id = o.group_id AND e.start_date <= o.local_date AND (e.end_date IS NULL OR e.end_date >= o.local_date)
       WHERE o.org_id = $1 AND o.local_date >= $3::date AND o.local_date <= $4::date
       ON CONFLICT (occurrence_id, student_id) DO NOTHING`,
      [ids.orgA, ids.users.teacher, iso(first), iso(last)],
    );
    // Student wallet (41), DEMO and simulated: Merita topped up Elira's wallet two days ago; two cafeteria purchases
    // since, one partly refunded. Limits: EUR 5 a day, excursions blocked.
    {
      const dAgo = (d: number, h: number) => `(now() - make_interval(days => ${d}) )::date + time '${h}:00' - interval '1 hour'`;
      const top = (await client.query(
        `INSERT INTO wallet_topups (org_id, student_id, guardian_user_id, amount_cents, status, provider, provider_ref, idempotency_key, created_at, confirmed_at)
         VALUES ($1, $2, $3, 2000, 'confirmed', 'sandbox', 'sbx_demo_0001', 'demo-topup-1', ${dAgo(2, 19)}, ${dAgo(2, 19)}) RETURNING id, confirmed_at`,
        [ids.orgA, ids.studentElira, ids.users.guardian])).rows[0];
      const entry = async (kind: string, cents: number, at: string, extra: { category?: string; merchant?: string; topupId?: string; refundOf?: string; reason?: string }, key: string) =>
        (await client.query(
          `INSERT INTO wallet_entries (org_id, student_id, kind, amount_cents, category, merchant, topup_id, refund_of, reason, local_date, recorded_by, idempotency_key, at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, ((${at}) AT TIME ZONE 'Europe/Belgrade')::date, $10, $11, ${at}) RETURNING id`,
          [ids.orgA, ids.studentElira, kind, cents, extra.category ?? null, extra.merchant ?? null, extra.topupId ?? null, extra.refundOf ?? null, extra.reason ?? null,
            kind === 'topup' ? ids.users.guardian : ids.users.finance, key])).rows[0].id as string;
      await entry('topup', 2000, dAgo(2, 19), { topupId: top.id }, 'demo-wallet-1');
      const lunch = await entry('purchase', -350, dAgo(1, 13), { category: 'cafeteria', merchant: 'Kafeteria (DEMO)' }, 'demo-wallet-2');
      await entry('purchase', -180, dAgo(1, 10), { category: 'cafeteria', merchant: 'Kafeteria (DEMO)' }, 'demo-wallet-3');
      await entry('refund', 100, dAgo(1, 14), { category: 'cafeteria', merchant: 'Kafeteria (DEMO)', refundOf: lunch, reason: 'Pije e munguar (DEMO)' }, 'demo-wallet-4');
      await client.query(
        `INSERT INTO wallet_settings (org_id, student_id, daily_limit_cents, category_limits, blocked_categories, low_balance_cents, updated_by, updated_at)
         VALUES ($1, $2, 500, '{}'::jsonb, '{excursion}', 500, $3, now())`, [ids.orgA, ids.studentElira, ids.users.guardian]);
    }
    // Career center (45), DEMO: one verified employer with a login (employer@scantech.test), one awaiting verification,
    // an internship open from 15 and a job from 18. Elira has a short CV so the match shows.
    {
      const mkEmp = async (name: string, reg: string, sector: string, verified: boolean) => (await client.query(
        `INSERT INTO career_employers (org_id, name, registration_no, sector, description, status, verification_note, verified_by, verified_at, created_by, created_at)
         VALUES ($1, $2, $3, $4, 'Biznes DEMO për pilotin', $5, $6, $7, $8, $7, now() - interval '20 days') RETURNING id`,
        [ids.orgA, name, reg, sector, verified ? 'verified' : 'pending', verified ? 'ARBK: biznes aktiv (DEMO)' : null, ids.users.manager, verified ? new Date(Date.now() - 15 * 86_400_000) : null])).rows[0].id as string;
      const kodi = await mkEmp('Kodi Labs (DEMO)', '810000001', 'Software', true);
      await mkEmp('Dizajn Studio (DEMO)', '810000002', 'Dizajn', false);
      const u = (await client.query(`INSERT INTO users (email, full_name, password_hash) VALUES ('employer@scantech.test', 'Besa Kodra', $1) RETURNING id`, [await hashPassword(DEMO_PASSWORD)])).rows[0].id;
      await client.query(`INSERT INTO memberships (org_id, user_id, role) VALUES ($1, $2, 'employer')`, [ids.orgA, u]);
      await client.query(`INSERT INTO career_employer_users (org_id, employer_id, user_id) VALUES ($1, $2, $3)`, [ids.orgA, kodi, u]);
      const vac = `INSERT INTO career_vacancies (org_id, employer_id, kind, title, description, location, skills, min_age, paid, hours_per_week, closes_on, created_by, created_at)
                   VALUES ($1, $2, $3, $4, $5, 'Prishtinë', $6, $7, $8, $9, (now() + interval '45 days')::date, $10, now() - interval '10 days')`;
      await client.query(vac, [ids.orgA, kodi, 'internship', 'Praktikë verore në Python (DEMO)', 'Katër javë me mentor në ekipin e automatizimit. Përshtatet për nxënës që kanë përfunduar Python Fillestar.', ['Python', 'Git', 'HTML'], 15, true, 20, u]);
      await client.query(vac, [ids.orgA, kodi, 'job', 'Zhvillues/e junior web (DEMO)', 'Punë me orar të plotë në ekipin web.', ['JavaScript', 'HTML', 'CSS'], 18, true, 40, u]);
      await client.query(`INSERT INTO career_profiles (org_id, student_id, headline, summary, skills, languages, experience, updated_at)
        VALUES ($1, $2, 'Nxënëse e programimit', 'Më pëlqen të ndërtoj faqe të vogla dhe skripta.', '{Python,HTML}', '{Shqip,Anglisht}', '[]', now())`, [ids.orgA, ids.studentElira]);
    }
    // School website (47), DEMO: Scantech's site published once (version 1) with Arben's profile and two news posts.
    {
      const doc = starterSite('Scantech Academy');
      doc.settings.contactPhone = '+383 44 000 000 (DEMO)';
      doc.settings.address = 'Prishtinë (DEMO)';
      doc.staff = [{ teacherId: ids.teacherArben, role: { sq: 'Instruktor i Python', en: 'Python instructor' }, bio: { sq: 'Programues me përvojë në automatizim (profil DEMO).', en: 'Developer with automation experience (DEMO profile).' }, photoAssetId: null }];
      const day = (d: number) => new Date(Date.now() - d * 86_400_000).toISOString().slice(0, 10);
      doc.news = [
        { id: 'demo-1', date: day(3), title: { sq: 'Hapen grupet e reja të Python (DEMO)', en: 'New Python groups open (DEMO)' }, body: { sq: 'Regjistrimet janë të hapura online.', en: 'Enrollment is open online.' }, imageAssetId: null },
        { id: 'demo-2', date: day(20), title: { sq: 'Certifikatat e para (DEMO)', en: 'First certificates (DEMO)' }, body: { sq: 'Urime të diplomuarve!', en: 'Congratulations to our graduates!' }, imageAssetId: null },
      ];
      await client.query(`INSERT INTO site_content (org_id, draft, draft_updated_at, draft_updated_by, published, published_version, published_at, published_by)
        VALUES ($1, $2, now(), $3, $2, 1, now(), $3)`, [ids.orgA, JSON.stringify(doc), ids.users.manager]);
      await client.query(`INSERT INTO site_publications (org_id, version, action, snapshot, actor_user_id, at) VALUES ($1, 1, 'publish', $2, $3, now())`, [ids.orgA, JSON.stringify(doc), ids.users.manager]);
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    await client.end();
  }
}
