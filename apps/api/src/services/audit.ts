import type { Db } from '../db';

export async function audit(
  db: Db,
  orgId: string,
  actorUserId: string | null,
  action: string,
  entityType: string,
  entityId: string,
  data: Record<string, unknown> = {},
): Promise<void> {
  await db.query(
    `INSERT INTO audit_events (org_id, actor_user_id, action, entity_type, entity_id, data)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [orgId, actorUserId, action, entityType, entityId, JSON.stringify(data)],
  );
}

/** Enqueue a domain event in the same transaction as the change that caused it. */
export async function enqueue(
  db: Db,
  orgId: string,
  eventType: string,
  dedupeKey: string,
  payload: Record<string, unknown>,
): Promise<void> {
  await db.query(
    `INSERT INTO outbox (org_id, event_type, dedupe_key, payload) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, dedupe_key) DO NOTHING`,
    [orgId, eventType, dedupeKey, JSON.stringify(payload)],
  );
}

export async function nextCounter(db: Db, orgId: string, key: string): Promise<number> {
  const r = await db.query(
    `INSERT INTO org_counters (org_id, key, value) VALUES ($1, $2, 1)
     ON CONFLICT (org_id, key) DO UPDATE SET value = org_counters.value + 1 RETURNING value`,
    [orgId, key],
  );
  return Number(r.rows[0].value);
}
