import type { NotificationView, TimelineEvent } from '@edu/shared';
import { many, maybeOne, type Database, type Db } from '../db';

/**
 * Local notification inbox (first delivery). Email and WhatsApp are NOT sent:
 * each delivery is stored with simulated = true and status "simulated_sent"
 * until provider credentials exist (docs/DECISIONS.md D-009).
 */
const CHANNELS = ['in_app', 'email', 'whatsapp'] as const;

type Locale = 'sq' | 'en';

const TEXT: Record<string, Record<Locale, (v: Record<string, string>) => { subject: string; body: string }>> = {
  class_started: {
    sq: (v) => ({ subject: `Mësimi filloi: ${v.group}`, body: `Mësimi i grupit ${v.group} në ${v.room} filloi në ${v.time}. Pjesëmarrja e ${v.child} konfirmohet veçmas nga mësuesi.` }),
    en: (v) => ({ subject: `Class started: ${v.group}`, body: `The ${v.group} class in ${v.room} started at ${v.time}. ${v.child}'s attendance is confirmed separately by the teacher.` }),
  },
  class_ended: {
    sq: (v) => ({ subject: `Mësimi përfundoi: ${v.group}`, body: `Mësimi i grupit ${v.group} përfundoi në ${v.time}.` }),
    en: (v) => ({ subject: `Class ended: ${v.group}`, body: `The ${v.group} class ended at ${v.time}.` }),
  },
  attendance_present: {
    sq: (v) => ({ subject: `${v.child} është i pranishëm`, body: `Mësuesi konfirmoi që ${v.child} është i pranishëm në ${v.group} (${v.time}).` }),
    en: (v) => ({ subject: `${v.child} is present`, body: `The teacher confirmed ${v.child} is present in ${v.group} (${v.time}).` }),
  },
  attendance_late: {
    sq: (v) => ({ subject: `${v.child} erdhi me vonesë`, body: `Mësuesi konfirmoi që ${v.child} erdhi me vonesë në ${v.group} (${v.time}).` }),
    en: (v) => ({ subject: `${v.child} arrived late`, body: `The teacher confirmed ${v.child} arrived late to ${v.group} (${v.time}).` }),
  },
  attendance_absent: {
    sq: (v) => ({ subject: `${v.child} mungon`, body: `Mësuesi shënoi ${v.child} si mungues në ${v.group} (${v.time}).` }),
    en: (v) => ({ subject: `${v.child} is absent`, body: `The teacher marked ${v.child} absent from ${v.group} (${v.time}).` }),
  },
  class_cancelled: {
    sq: (v) => ({ subject: `Ora u anulua: ${v.group}`, body: `Ora e grupit ${v.group} më ${v.time} u anulua (${v.reason}). Nuk do të shënohet mungesë.` }),
    en: (v) => ({ subject: `Class cancelled: ${v.group}`, body: `The ${v.group} class on ${v.time} is cancelled (${v.reason}). No absence will be recorded.` }),
  },
  payment_recorded: {
    sq: (v) => ({ subject: `Pagesa u regjistrua`, body: `U regjistrua një pagesë prej ${v.amount} për ${v.child}. Hyni në aplikacion për detaje.` }),
    en: (v) => ({ subject: `Payment recorded`, body: `A payment of ${v.amount} was recorded for ${v.child}. Sign in for details.` }),
  },
};

function fmtTime(at: string, tz: string, locale: Locale) {
  return new Intl.DateTimeFormat(locale === 'sq' ? 'sq-AL' : 'en-GB', {
    timeZone: tz, hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit',
  }).format(new Date(at));
}

/** Process one outbox item inside its own tenant context. */
async function processItem(db: Db, outboxId: number): Promise<void> {
  const item = await maybeOne(db, `SELECT * FROM outbox WHERE id = $1 AND processed_at IS NULL FOR UPDATE SKIP LOCKED`, [outboxId]);
  if (!item) return;
  const payload = item.payload as Record<string, string | number>;
  const templateKey = item.event_type === 'payment.recorded' ? 'payment_recorded' : item.event_type;
  const template = TEXT[templateKey];
  const studentId = payload.studentId as string | undefined;
  if (item.event_type === 'invitation') {
    const u = await maybeOne(db, `SELECT u.full_name, u.locale, o.name AS org FROM users u, organizations o WHERE u.id = $1 AND o.id = $2`, [payload.userId, item.org_id]);
    if (u) {
      const sq = u.locale !== 'en';
      await db.query(
        `INSERT INTO notifications (org_id, recipient_user_id, channel, event_type, event_key, locale, subject, body, status)
         VALUES ($1, $2, 'email', 'invitation', $3, $4, $5, $6, 'simulated_sent') ON CONFLICT DO NOTHING`,
        [item.org_id, payload.userId, item.dedupe_key, sq ? 'sq' : 'en',
          sq ? `Ftesë nga ${u.org}` : `Invitation from ${u.org}`,
          sq ? `Përshëndetje ${u.full_name}. Vendosni fjalëkalimin tuaj këtu (vlen 72 orë, një herë): ${payload.url}`
             : `Hello ${u.full_name}. Set your password here (valid 72 hours, single use): ${payload.url}`],
      );
    }
  } else if (template && studentId) {
    const ctx = await maybeOne(
      db,
      `SELECT s.first_name AS child, g.name AS "group", r.name AS room, c.timezone
       FROM students s LEFT JOIN occurrences o ON o.id = $2 LEFT JOIN groups g ON g.id = o.group_id
       LEFT JOIN rooms r ON r.id = o.room_id JOIN campuses c ON c.id = s.campus_id WHERE s.id = $1`,
      [studentId, payload.occurrenceId ?? null],
    );
    // Every guardian link, including revoked ones, so suppression is recorded and auditable.
    const recipients = await many(
      db,
      `SELECT g.guardian_user_id, g.status, g.receives_alerts, g.is_payer, u.locale FROM guardian_links g
       JOIN users u ON u.id = g.guardian_user_id WHERE g.student_id = $1 AND g.status <> 'pending' ORDER BY (g.status = 'verified') DESC`,
      [studentId],
    );
    for (const r of recipients) {
      if (templateKey === 'payment_recorded' && !r.is_payer) continue;
      const locale: Locale = r.locale === 'en' ? 'en' : 'sq';
      const amount = payload.amountCents != null
        ? new Intl.NumberFormat(locale === 'sq' ? 'sq-AL' : 'en-GB', { style: 'currency', currency: 'EUR' }).format(Number(payload.amountCents) / 100)
        : '';
      const at = (payload.at as string | undefined) ?? item.created_at.toISOString();
      const text = template[locale]({ child: ctx?.child ?? '', group: ctx?.group ?? '', room: ctx?.room ?? '', time: fmtTime(at, ctx?.timezone ?? 'Europe/Belgrade', locale), amount, reason: String(payload.reason ?? '') });
      const suppressed = r.status !== 'verified' ? 'guardian_link_revoked' : !r.receives_alerts ? 'alerts_disabled' : null;
      for (const channel of CHANNELS) {
        await db.query(
          `INSERT INTO notifications (org_id, recipient_user_id, student_id, channel, event_type, event_key, locale, subject, body, status, suppressed_reason)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
           ON CONFLICT (org_id, event_key, recipient_user_id, channel) DO NOTHING`,
          [item.org_id, r.guardian_user_id, studentId, channel, item.event_type, item.dedupe_key, locale, text.subject, text.body,
            suppressed ? 'suppressed' : 'simulated_sent', suppressed],
        );
      }
    }
  }
  await db.query(`UPDATE outbox SET processed_at = now(), attempts = attempts + 1 WHERE id = $1`, [outboxId]);
}

/** Drains pending outbox items. Each item runs in its own transaction and tenant context. */
export async function drainOutbox(database: Database, limit = 200): Promise<number> {
  const pending = await database.withUser(null, (db) => many<{ id: number; org_id: string }>(db, `SELECT * FROM pending_outbox($1)`, [limit]));
  for (const item of pending) {
    try {
      await database.withTenant({ orgId: item.org_id, userId: null }, (db) => processItem(db, Number(item.id)));
    } catch (err) {
      await database.withTenant({ orgId: item.org_id, userId: null }, (db) =>
        db.query(`UPDATE outbox SET attempts = attempts + 1, last_error = $2 WHERE id = $1`, [item.id, String(err)]),
      );
    }
  }
  return pending.length;
}

export async function listNotifications(db: Db, recipientUserId: string | null, viewerUserId: string): Promise<NotificationView[]> {
  const rows = await many(
    db,
    `SELECT n.id, u.full_name AS "recipientName", n.recipient_user_id AS "recipientUserId", n.channel, n.event_type AS "eventType",
            n.subject, n.body, n.status, n.simulated, n.suppressed_reason AS "suppressedReason", n.created_at AS "createdAt"
     FROM notifications n JOIN users u ON u.id = n.recipient_user_id
     WHERE ($1::uuid IS NULL OR (n.recipient_user_id = $1 AND n.status = 'simulated_sent'))
     ORDER BY n.created_at DESC, n.channel LIMIT 300`,
    [recipientUserId],
  );
  // Staff browsing all deliveries never see someone else's sign-in link.
  return rows.map((r) => ({
    ...r,
    body: r.eventType === 'invitation' && r.recipientUserId !== viewerUserId ? r.body.replace(/https?:\/\/\S+/g, '[link hidden]') : r.body,
    createdAt: r.createdAt.toISOString(),
  }));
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
