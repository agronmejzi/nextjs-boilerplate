/**
 * Campus presence (requirement 13). Scanners, card readers and existing access
 * systems post events through one adapter endpoint; staff can record and
 * correct manually. Campus presence is kept apart from classroom attendance:
 * neither a schedule nor a gate scan proves a child was in class.
 */
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { CreateDeviceInput, DeviceScanInput, IssueCredentialInput, ManualPresenceInput } from '@edu/shared';
import { many, maybeOne, one, type Database, type Db } from '../db';
import { ApiError, badRequest, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit, enqueue } from './audit';
import { sendCorrection } from './notifications';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
/** Events older than this when they arrive are stored but not pushed to guardians as "live" alerts. */
const STALE_FOR_ALERTS_MS = 2 * 60 * 60_000;
const FUTURE_TOLERANCE_MS = 2 * 60_000;

type CredKind = 'qr' | 'rfid' | 'nfc';

function normalize(kind: CredKind, value: string) {
  // Card UIDs come as "04:A2:..." or "04a2..." depending on the reader.
  return kind === 'qr' ? value.trim() : value.replace(/[\s:-]/g, '').toUpperCase();
}
export const credentialHash = (orgId: string, kind: CredKind, value: string) => sha256(`${orgId}:${kind}:${normalize(kind, value)}`);

// ------------------------------------------------------------------ devices

export async function createDevice(db: Db, p: Principal, input: CreateDeviceInput) {
  const campus = await maybeOne(db, `SELECT id FROM campuses WHERE id = $1`, [input.campusId]);
  if (!campus) throw notFound('Campus');
  const secret = randomBytes(24).toString('base64url');
  const d = await one<{ id: string }>(
    db,
    `INSERT INTO access_devices (org_id, campus_id, name, kind, direction_mode, secret_hash, created_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
    [p.orgId, input.campusId, input.name, input.kind, input.directionMode, sha256(secret), p.userId],
  );
  await audit(db, p.orgId, p.userId, 'access_device.created', 'access_device', d.id, { name: input.name, kind: input.kind });
  // The key is shown once; only its hash is stored.
  return { id: d.id, deviceKey: `${d.id}.${secret}` };
}

export async function listDevices(db: Db) {
  return many(
    db,
    `SELECT d.id, d.name, d.kind, d.direction_mode AS "directionMode", d.active, d.last_seen_at AS "lastSeenAt",
            c.name AS "campusName", d.campus_id AS "campusId"
     FROM access_devices d JOIN campuses c ON c.id = d.campus_id ORDER BY c.name, d.name`,
  );
}

export async function deactivateDevice(db: Db, p: Principal, id: string) {
  const r = await db.query(`UPDATE access_devices SET active = false WHERE id = $1 AND active RETURNING id`, [id]);
  if (!r.rowCount) throw notFound('Device');
  await audit(db, p.orgId, p.userId, 'access_device.deactivated', 'access_device', id);
  return { ok: true };
}

export interface DeviceAuth { orgId: string; deviceId: string }

/** `X-Device-Key: <deviceId>.<secret>`. The tenant comes from the device record, never from the request. */
export async function authenticateDevice(database: Database, header: string | undefined): Promise<DeviceAuth> {
  const fail = () => new ApiError(401, 'invalid_device_key', 'Unknown or inactive device');
  const [deviceId, secret] = (header ?? '').split('.');
  if (!deviceId || !secret || !/^[0-9a-f-]{36}$/.test(deviceId)) throw fail();
  const orgId = await database.withUser(null, async (db) => (await maybeOne<{ org: string | null }>(db, `SELECT device_org($1) AS org`, [deviceId]))?.org ?? null);
  if (!orgId) throw fail();
  const ok = await database.withTenant({ orgId, userId: null }, async (db) => {
    const d = await maybeOne<{ secret_hash: string }>(db, `SELECT secret_hash FROM access_devices WHERE id = $1 AND active`, [deviceId]);
    if (!d) return false;
    const a = Buffer.from(d.secret_hash, 'hex');
    const b = Buffer.from(sha256(secret), 'hex');
    return a.length === b.length && timingSafeEqual(a, b);
  });
  if (!ok) throw fail();
  return { orgId, deviceId };
}

// ------------------------------------------------------------------ credentials

export async function issueCredential(db: Db, p: Principal, studentId: string, input: IssueCredentialInput) {
  const s = await maybeOne(db, `SELECT id FROM students WHERE id = $1`, [studentId]);
  if (!s) throw notFound('Student');
  let value: string;
  let label: string;
  if (input.kind === 'qr') {
    // One active QR per student: issuing a new one retires the old card.
    await db.query(`UPDATE student_credentials SET active = false, revoked_at = now() WHERE student_id = $1 AND kind = 'qr' AND active`, [studentId]);
    value = `EDU1.${randomBytes(18).toString('base64url')}`;
    label = 'QR';
  } else {
    value = input.value;
    const n = normalize(input.kind, value);
    label = input.label || `•••${n.slice(-4)}`;
  }
  const c = await one<{ id: string }>(
    db,
    `INSERT INTO student_credentials (org_id, student_id, kind, credential_hash, label, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
    [p.orgId, studentId, input.kind, credentialHash(p.orgId, input.kind, value), label, p.userId],
  );
  await audit(db, p.orgId, p.userId, 'student_credential.issued', 'student_credential', c.id, { studentId, kind: input.kind });
  // The QR content is returned once so it can be printed; it is not stored in readable form.
  return { id: c.id, kind: input.kind, label, qrValue: input.kind === 'qr' ? value : undefined };
}

export async function listCredentials(db: Db, studentId: string) {
  return many(
    db,
    `SELECT id, kind, label, active, created_at AS "createdAt", revoked_at AS "revokedAt" FROM student_credentials
     WHERE student_id = $1 ORDER BY active DESC, created_at DESC`,
    [studentId],
  );
}

export async function revokeCredential(db: Db, p: Principal, id: string) {
  const r = await db.query(`UPDATE student_credentials SET active = false, revoked_at = now() WHERE id = $1 AND active RETURNING student_id`, [id]);
  if (!r.rowCount) throw notFound('Credential');
  await audit(db, p.orgId, p.userId, 'student_credential.revoked', 'student_credential', id);
  return { ok: true };
}

// ------------------------------------------------------------------ events

interface NewEvent {
  campusId: string;
  studentId: string;
  direction?: 'entry' | 'exit';
  directionMode?: 'entry' | 'exit' | 'both';
  source: 'qr' | 'rfid' | 'nfc' | 'access_system' | 'manual';
  deviceId?: string | null;
  deviceEventId?: string | null;
  actorUserId?: string | null;
  occurredAt: Date;
  receivedAt: Date;
  note?: string | null;
}

/** Last effective (not duplicate, not voided) entry/exit for a student at a campus, up to a time. */
async function lastEffective(db: Db, studentId: string, campusId: string, before: Date) {
  return maybeOne<{ id: string; direction: 'entry' | 'exit'; occurred_at: Date }>(
    db,
    `SELECT p.id, p.direction, p.occurred_at FROM campus_presence_events p
     WHERE p.student_id = $1 AND p.campus_id = $2 AND p.direction IN ('entry','exit') AND p.duplicate_of IS NULL
       AND p.occurred_at <= $3 AND NOT EXISTS (SELECT 1 FROM campus_presence_events v WHERE v.voids_event_id = p.id)
     ORDER BY p.occurred_at DESC LIMIT 1`,
    [studentId, campusId, before],
  );
}

async function recordEvent(db: Db, orgId: string, e: NewEvent) {
  const org = await one<{ duplicate_scan_seconds: number }>(db, `SELECT duplicate_scan_seconds FROM organizations WHERE id = $1`, [orgId]);
  const campus = await one<{ name: string; timezone: string }>(db, `SELECT name, timezone FROM campuses WHERE id = $1`, [e.campusId]);
  const last = await lastEffective(db, e.studentId, e.campusId, e.occurredAt);
  // A two-way reader without a direction button alternates: inside → exit, outside → entry.
  const direction = e.direction ?? (e.directionMode === 'entry' || e.directionMode === 'exit' ? e.directionMode : last?.direction === 'entry' ? 'exit' : 'entry');
  const isDuplicate = !!last && last.direction === direction && e.occurredAt.getTime() - last.occurred_at.getTime() <= org.duplicate_scan_seconds * 1000;
  const row = await one<{ id: string }>(
    db,
    `INSERT INTO campus_presence_events (org_id, campus_id, student_id, direction, source, device_id, device_event_id, actor_user_id,
                                         occurred_at, received_at, duplicate_of, note)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12) RETURNING id`,
    [orgId, e.campusId, e.studentId, direction, e.source, e.deviceId ?? null, e.deviceEventId ?? null, e.actorUserId ?? null,
      e.occurredAt, e.receivedAt, isDuplicate ? last!.id : null, e.note ?? null],
  );
  const delayedMs = e.receivedAt.getTime() - e.occurredAt.getTime();
  const stale = delayedMs > STALE_FOR_ALERTS_MS;
  if (!isDuplicate && !stale) {
    const type = direction === 'entry' ? 'campus_entry' : 'campus_exit';
    await enqueue(db, orgId, type, `${type}:${row.id}`, { studentId: e.studentId, at: e.occurredAt.toISOString(), campus: campus.name });
  }
  return { id: row.id, direction, status: isDuplicate ? 'duplicate' as const : 'accepted' as const, delayed: delayedMs > 5 * 60_000, alerted: !isDuplicate && !stale };
}

export async function ingestScans(database: Database, dev: DeviceAuth, input: DeviceScanInput, now: Date) {
  return database.withTenant({ orgId: dev.orgId, userId: null }, async (db) => {
    const device = await one<{ campus_id: string; kind: string; direction_mode: 'entry' | 'exit' | 'both' }>(
      db, `SELECT campus_id, kind, direction_mode FROM access_devices WHERE id = $1`, [dev.deviceId]);
    await db.query(`UPDATE access_devices SET last_seen_at = $2 WHERE id = $1`, [dev.deviceId, now]);
    const kinds: CredKind[] = device.kind === 'access_system' ? ['rfid', 'nfc', 'qr'] : [device.kind as CredKind];
    const results = [];
    // Oldest first, so a batch from a device that was offline is replayed in order.
    for (const ev of [...input.events].sort((a, b) => a.occurredAt.localeCompare(b.occurredAt))) {
      const occurredAt = new Date(ev.occurredAt);
      if (occurredAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) {
        results.push({ deviceEventId: ev.deviceEventId, status: 'rejected_future_time' });
        continue;
      }
      const replay = await maybeOne(db, `SELECT id FROM campus_presence_events WHERE device_id = $1 AND device_event_id = $2`, [dev.deviceId, ev.deviceEventId]);
      if (replay) {
        results.push({ deviceEventId: ev.deviceEventId, status: 'replayed', id: replay.id });
        continue;
      }
      let student: { student_id: string; kind: CredKind } | null = null;
      for (const k of kinds) {
        student = await maybeOne(db, `SELECT student_id, kind FROM student_credentials WHERE kind = $1 AND credential_hash = $2 AND active`, [k, credentialHash(dev.orgId, k, ev.credential)]);
        if (student) break;
      }
      if (!student) {
        results.push({ deviceEventId: ev.deviceEventId, status: 'unknown_credential' });
        continue;
      }
      const r = await recordEvent(db, dev.orgId, {
        campusId: device.campus_id, studentId: student.student_id, direction: ev.direction, directionMode: device.direction_mode,
        source: device.kind === 'access_system' ? 'access_system' : student.kind, deviceId: dev.deviceId, deviceEventId: ev.deviceEventId,
        occurredAt, receivedAt: now,
      });
      results.push({ deviceEventId: ev.deviceEventId, ...r });
    }
    return { results };
  });
}

export async function recordManual(db: Db, p: Principal, input: ManualPresenceInput, now: Date) {
  const s = await maybeOne(db, `SELECT id FROM students WHERE id = $1`, [input.studentId]);
  if (!s) throw notFound('Student');
  const c = await maybeOne(db, `SELECT id FROM campuses WHERE id = $1`, [input.campusId]);
  if (!c) throw notFound('Campus');
  const occurredAt = input.occurredAt ? new Date(input.occurredAt) : now;
  if (occurredAt.getTime() > now.getTime() + FUTURE_TOLERANCE_MS) throw badRequest('future_time', 'The time cannot be in the future');
  const r = await recordEvent(db, p.orgId, {
    campusId: input.campusId, studentId: input.studentId, direction: input.direction, source: 'manual',
    actorUserId: p.userId, occurredAt, receivedAt: now, note: input.note,
  });
  await audit(db, p.orgId, p.userId, 'campus_presence.manual', 'campus_presence_event', r.id, { direction: r.direction, occurredAt: occurredAt.toISOString() });
  return r;
}

/** Voids a wrong event (e.g. a card used by a sibling). Guardians who were alerted get a correction. */
export async function voidEvent(db: Db, p: Principal, id: string, reason: string, now: Date) {
  const e = await maybeOne(db, `SELECT * FROM campus_presence_events WHERE id = $1 AND direction IN ('entry','exit')`, [id]);
  if (!e) throw notFound('Event');
  const done = await maybeOne(db, `SELECT id FROM campus_presence_events WHERE voids_event_id = $1`, [id]);
  if (done) throw badRequest('already_voided', 'This event was already corrected');
  const v = await one<{ id: string }>(
    db,
    `INSERT INTO campus_presence_events (org_id, campus_id, student_id, direction, source, actor_user_id, occurred_at, received_at, voids_event_id, note)
     VALUES ($1, $2, $3, 'void', 'manual', $4, $5, $5, $6, $7) RETURNING id`,
    [p.orgId, e.campus_id, e.student_id, p.userId, now, id, reason],
  );
  const type = e.direction === 'entry' ? 'campus_entry' : 'campus_exit';
  const sent = await many<{ id: string; locale: string }>(
    db, `SELECT id, locale FROM notifications WHERE event_key = $1 AND status IN ('sent','delivered','read') AND correction_of IS NULL`, [`${type}:${id}`]);
  for (const n of sent) {
    await sendCorrection(db, p, n.id, n.locale === 'en'
      ? 'Please disregard the previous campus notice: it was recorded by mistake and has been cancelled by staff.'
      : 'Ju lutemi mos e merrni parasysh njoftimin e mëparshëm për kampusin: u regjistrua gabimisht dhe stafi e anuloi.', now);
  }
  await audit(db, p.orgId, p.userId, 'campus_presence.voided', 'campus_presence_event', id, { reason, corrections: sent.length });
  return { id: v.id, corrections: sent.length };
}

// ------------------------------------------------------------------ reads

function localParts(at: Date, tz: string) {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const o = Object.fromEntries(f.formatToParts(at).map((x) => [x.type, x.value]));
  return { date: `${o.year}-${o.month}-${o.day}`, time: `${o.hour}:${o.minute}` };
}

/** Who is on campus for a local date: last effective event per student, with a missing-exit flag after closing. */
export async function presence(db: Db, campusId: string, date: string, now: Date) {
  const campus = await maybeOne<{ timezone: string; closing: string }>(
    db, `SELECT c.timezone, to_char(o.campus_closing_time, 'HH24:MI') AS closing FROM campuses c JOIN organizations o ON o.id = c.org_id WHERE c.id = $1`, [campusId]);
  if (!campus) throw notFound('Campus');
  const events = await many(
    db,
    `SELECT p.id, p.student_id AS "studentId", s.first_name || ' ' || s.last_name AS "studentName", s.student_number AS "studentNumber",
            p.direction, p.source, p.occurred_at AS "occurredAt", p.received_at AS "receivedAt", d.name AS "deviceName",
            u.full_name AS "actorName", p.duplicate_of AS "duplicateOf", p.note,
            (SELECT v.note FROM campus_presence_events v WHERE v.voids_event_id = p.id) AS "voidReason",
            EXISTS (SELECT 1 FROM campus_presence_events v WHERE v.voids_event_id = p.id) AS voided
     FROM campus_presence_events p JOIN students s ON s.id = p.student_id
     LEFT JOIN access_devices d ON d.id = p.device_id LEFT JOIN users u ON u.id = p.actor_user_id
     WHERE p.campus_id = $1 AND p.direction IN ('entry','exit') AND (p.occurred_at AT TIME ZONE $3)::date = $2::date
     ORDER BY p.occurred_at`,
    [campusId, date, campus.timezone],
  );
  const nowLocal = localParts(now, campus.timezone);
  const dayOver = date < nowLocal.date || (date === nowLocal.date && nowLocal.time >= campus.closing);
  type Row = { studentId: string; studentName: string; studentNumber: string; state: string; since: string | null; events: Record<string, unknown>[] };
  const byStudent = new Map<string, Row>();
  for (const e of events) {
    const row: Row = byStudent.get(e.studentId) ?? { studentId: e.studentId, studentName: e.studentName, studentNumber: e.studentNumber, state: 'left', since: null, events: [] };
    const delayed = e.receivedAt.getTime() - e.occurredAt.getTime() > 5 * 60_000;
    row.events.push({ ...e, occurredAt: e.occurredAt.toISOString(), receivedAt: e.receivedAt.toISOString(), delayed });
    if (!e.voided && !e.duplicateOf) {
      row.state = e.direction === 'entry' ? (dayOver ? 'exit_missing' : 'on_campus') : 'left';
      row.since = e.occurredAt.toISOString();
    }
    byStudent.set(e.studentId, row);
  }
  const students = [...byStudent.values()].filter((r) => r.since !== null);
  return {
    date, campusId, closingTime: campus.closing,
    counts: { onCampus: students.filter((s) => s.state === 'on_campus').length, left: students.filter((s) => s.state === 'left').length, exitMissing: students.filter((s) => s.state === 'exit_missing').length },
    students: [...byStudent.values()],
  };
}

// ------------------------------------------------------------------ worker: entered but not confirmed in class

export async function runUnconfirmedScan(database: Database, now: Date): Promise<number> {
  const rows = await database.withUser(null, (db) =>
    many<{ org_id: string; occurrence_id: string; student_id: string; entry_event_id: string }>(db, `SELECT * FROM unconfirmed_after_entry($1)`, [now]));
  let n = 0;
  for (const r of rows) {
    await database.withTenant({ orgId: r.org_id, userId: null }, async (db) => {
      const ins = await db.query(
        `INSERT INTO campus_unconfirmed_alerts (org_id, occurrence_id, student_id, entry_event_id, created_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING`,
        [r.org_id, r.occurrence_id, r.student_id, r.entry_event_id, now]);
      if (!ins.rowCount) return;
      const info = await one(db,
        `SELECT o.starts_at, p.occurred_at AS entered_at, c.name AS campus FROM occurrences o, campus_presence_events p, campuses c
         WHERE o.id = $1 AND p.id = $2 AND c.id = p.campus_id`, [r.occurrence_id, r.entry_event_id]);
      const payload = { studentId: r.student_id, occurrenceId: r.occurrence_id, at: info.starts_at.toISOString(), enteredAt: info.entered_at.toISOString(), campus: info.campus };
      await enqueue(db, r.org_id, 'campus_unconfirmed', `campus_unconfirmed:${r.occurrence_id}:${r.student_id}`, payload);
      await enqueue(db, r.org_id, 'campus_unconfirmed_staff', `campus_unconfirmed_staff:${r.occurrence_id}:${r.student_id}`, payload);
      n++;
    });
  }
  return n;
}

export function campusLocalDate(at: Date, tz = 'Europe/Belgrade') {
  return localParts(at, tz).date;
}
