/**
 * Assets and inventory (requirement 42). Every asset gets a tag (A-000001) printed as a QR label that opens the
 * asset in the staff app. Moves, custodian and status changes, loans, returns and maintenance are written to an
 * append-only history. Consumables keep quantity as the sum of stock movements. Alerts: overdue loans, warranties
 * ending within 30 days, maintenance due within 7 days, stock at or below the reorder level; managers get a
 * daily digest when there is anything to look at.
 */
import QRCode from 'qrcode';
import type { AssetInputT, AssetRow, InventoryAlert } from '@edu/shared';
import { addMonthsIso } from '@edu/shared';
import type { z } from 'zod';
import type * as S from '@edu/shared';
import { many, maybeOne, one, type Database, type Db } from '../db';
import { badRequest, conflict, notFound } from '../errors';
import type { Principal } from '../auth';
import { audit, enqueue, nextCounter } from './audit';
import { webUrl } from './invitations';
import { encode, pdfFromPages } from '../docs/pdf';

const ROW = `a.id, a.tag, a.name, a.category, a.serial_number AS "serialNumber", a.campus_id AS "campusId", c.name AS "campusName",
  a.room_id AS "roomId", r.name AS "roomName", a.location, a.custodian_user_id AS "custodianUserId", u.full_name AS "custodianName", a.status,
  to_char(a.purchase_date, 'YYYY-MM-DD') AS "purchaseDate", a.purchase_price_cents::int AS "purchasePriceCents",
  to_char(a.warranty_until, 'YYYY-MM-DD') AS "warrantyUntil", a.maintenance_every_months AS "maintenanceEveryMonths", a.notes,
  (SELECT to_char(max(e.on_date), 'YYYY-MM-DD') FROM asset_events e WHERE e.asset_id = a.id AND e.kind IN ('maintenance','inspection','created')) AS "lastService",
  (SELECT json_build_object('id', l.id, 'borrower', coalesce(bu.full_name, s.first_name || ' ' || s.last_name, l.borrower_name),
          'dueOn', to_char(l.due_on, 'YYYY-MM-DD'), 'overdue', l.due_on < $1::date)
     FROM asset_loans l LEFT JOIN users bu ON bu.id = l.borrower_user_id LEFT JOIN students s ON s.id = l.borrower_student_id
     WHERE l.asset_id = a.id AND l.returned_at IS NULL) AS "openLoan"`;
const FROM = `assets a JOIN campuses c ON c.id = a.campus_id LEFT JOIN rooms r ON r.id = a.room_id LEFT JOIN users u ON u.id = a.custodian_user_id`;

function withNext(r: AssetRow & { lastService: string | null }): AssetRow {
  const { lastService, ...rest } = r;
  return { ...rest, nextMaintenance: r.maintenanceEveryMonths && lastService ? addMonthsIso(lastService, r.maintenanceEveryMonths) : null };
}

export async function listAssets(db: Db, today: string, q: { q?: string; campusId?: string; status?: string; category?: string; tag?: string }) {
  const rows = await many<AssetRow & { lastService: string | null }>(db,
    `SELECT ${ROW} FROM ${FROM}
     WHERE ($2::text IS NULL OR a.name ILIKE '%' || $2 || '%' OR a.tag ILIKE '%' || $2 || '%' OR a.serial_number ILIKE '%' || $2 || '%')
       AND ($3::uuid IS NULL OR a.campus_id = $3) AND ($4::text IS NULL OR a.status = $4) AND ($5::text IS NULL OR a.category = $5)
       AND ($6::text IS NULL OR a.tag = $6)
     ORDER BY a.tag LIMIT 500`, [today, q.q ?? null, q.campusId ?? null, q.status ?? null, q.category ?? null, q.tag ?? null]);
  return rows.map(withNext);
}

export async function getAsset(db: Db, id: string, today: string) {
  const a = await maybeOne<AssetRow & { lastService: string | null }>(db, `SELECT ${ROW} FROM ${FROM} WHERE a.id = $2`, [today, id]);
  if (!a) throw notFound('Asset');
  const history = await many(db,
    `SELECT e.id, e.kind, to_char(e.on_date, 'YYYY-MM-DD') AS "on", e.note, e.cost_cents::int AS "costCents", e.vendor, e.data, u.full_name AS by
     FROM asset_events e LEFT JOIN users u ON u.id = e.created_by WHERE e.asset_id = $1 ORDER BY e.created_at DESC`, [id]);
  const loans = await many(db,
    `SELECT l.id, coalesce(bu.full_name, s.first_name || ' ' || s.last_name, l.borrower_name) AS borrower, l.out_at AS "outAt",
            to_char(l.due_on, 'YYYY-MM-DD') AS "dueOn", l.returned_at AS "returnedAt", l.condition_out AS "conditionOut", l.condition_in AS "conditionIn", l.damaged
     FROM asset_loans l LEFT JOIN users bu ON bu.id = l.borrower_user_id LEFT JOIN students s ON s.id = l.borrower_student_id
     WHERE l.asset_id = $1 ORDER BY l.out_at DESC`, [id]);
  return { ...withNext(a), history, loans, qrUrl: `${webUrl()}/app/assets?tag=${encodeURIComponent(a.tag)}` };
}

async function event(db: Db, p: Principal, assetId: string, kind: string, on: string, note: string, data: object = {}, cost: number | null = null, vendor: string | null = null, now = new Date()) {
  await db.query(
    `INSERT INTO asset_events (org_id, asset_id, kind, on_date, note, cost_cents, vendor, data, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [p.orgId, assetId, kind, on, note, cost, vendor, JSON.stringify(data), p.userId, now]);
}

async function checkRefs(db: Db, input: AssetInputT) {
  if (input.roomId) {
    const r = await maybeOne(db, `SELECT campus_id FROM rooms WHERE id = $1`, [input.roomId]);
    if (!r) throw notFound('Room');
    if (r.campus_id !== input.campusId) throw badRequest('room_campus', 'The room is on another campus');
  }
  if (input.custodianUserId && !(await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active'`, [input.custodianUserId]))) {
    throw badRequest('not_staff', 'The custodian must be active staff of this school');
  }
}

export async function createAsset(db: Db, p: Principal, input: AssetInputT, today: string, now: Date) {
  await checkRefs(db, input);
  const n = await nextCounter(db, p.orgId, 'asset');
  const tag = `A-${String(n).padStart(6, '0')}`;
  const a = await one<{ id: string }>(db,
    `INSERT INTO assets (org_id, tag, name, category, serial_number, campus_id, room_id, location, custodian_user_id, purchase_date, purchase_price_cents,
       warranty_until, maintenance_every_months, notes, created_at, updated_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$15) RETURNING id`,
    [p.orgId, tag, input.name, input.category, input.serialNumber, input.campusId, input.roomId, input.location, input.custodianUserId,
      input.purchaseDate, input.purchasePriceCents, input.warrantyUntil, input.maintenanceEveryMonths, input.notes, now]);
  await event(db, p, a.id, 'created', input.purchaseDate ?? today, '', { tag }, null, null, now);
  await audit(db, p.orgId, p.userId, 'asset.created', 'asset', a.id, { tag, name: input.name });
  return { id: a.id, tag };
}

export async function updateAsset(db: Db, p: Principal, id: string, input: AssetInputT, today: string, now: Date) {
  const cur = await maybeOne(db, `SELECT * FROM assets WHERE id = $1 FOR UPDATE`, [id]);
  if (!cur) throw notFound('Asset');
  await checkRefs(db, input);
  await db.query(
    `UPDATE assets SET name = $2, category = $3, serial_number = $4, campus_id = $5, room_id = $6, location = $7, custodian_user_id = $8,
       purchase_date = $9, purchase_price_cents = $10, warranty_until = $11, maintenance_every_months = $12, notes = $13, updated_at = $14 WHERE id = $1`,
    [id, input.name, input.category, input.serialNumber, input.campusId, input.roomId, input.location, input.custodianUserId,
      input.purchaseDate, input.purchasePriceCents, input.warrantyUntil, input.maintenanceEveryMonths, input.notes, now]);
  if (cur.campus_id !== input.campusId || cur.room_id !== input.roomId || (cur.location ?? null) !== input.location) {
    await event(db, p, id, 'moved', today, input.location ?? '', { from: { campusId: cur.campus_id, roomId: cur.room_id }, to: { campusId: input.campusId, roomId: input.roomId } }, null, null, now);
  }
  if (cur.custodian_user_id !== input.custodianUserId) {
    await event(db, p, id, 'custodian', today, '', { from: cur.custodian_user_id, to: input.custodianUserId }, null, null, now);
  }
  await audit(db, p.orgId, p.userId, 'asset.updated', 'asset', id, { name: input.name });
  return { ok: true };
}

export async function setStatus(db: Db, p: Principal, id: string, input: z.infer<typeof S.AssetStatusInput>, today: string, now: Date) {
  const cur = await maybeOne(db, `SELECT status FROM assets WHERE id = $1 FOR UPDATE`, [id]);
  if (!cur) throw notFound('Asset');
  if (cur.status === 'on_loan') throw conflict('on_loan', 'Record the return first');
  await db.query(`UPDATE assets SET status = $2, updated_at = $3 WHERE id = $1`, [id, input.status, now]);
  await event(db, p, id, 'status', today, input.note, { from: cur.status, to: input.status }, null, null, now);
  return { ok: true };
}

export async function addEvent(db: Db, p: Principal, id: string, input: z.infer<typeof S.AssetEventInput>, now: Date) {
  if (!(await maybeOne(db, `SELECT 1 FROM assets WHERE id = $1`, [id]))) throw notFound('Asset');
  await event(db, p, id, input.kind, input.on, input.note, {}, input.costCents, input.vendor, now);
  return { ok: true };
}

export async function lend(db: Db, p: Principal, id: string, input: z.infer<typeof S.LoanInput>, today: string, now: Date) {
  const a = await maybeOne(db, `SELECT status FROM assets WHERE id = $1 FOR UPDATE`, [id]);
  if (!a) throw notFound('Asset');
  if (a.status !== 'in_service') throw conflict('not_available', `The asset is not available (${a.status})`);
  if (input.dueOn < today) throw badRequest('due_in_past', 'The return date is in the past');
  if (input.borrowerStudentId && !(await maybeOne(db, `SELECT 1 FROM students WHERE id = $1`, [input.borrowerStudentId]))) throw notFound('Student');
  if (input.borrowerUserId && !(await maybeOne(db, `SELECT 1 FROM memberships WHERE user_id = $1 AND status = 'active'`, [input.borrowerUserId]))) throw notFound('Staff member');
  const l = await one<{ id: string }>(db,
    `INSERT INTO asset_loans (org_id, asset_id, borrower_user_id, borrower_student_id, borrower_name, out_at, due_on, condition_out, created_by)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id`,
    [p.orgId, id, input.borrowerUserId, input.borrowerStudentId, input.borrowerName, now, input.dueOn, input.conditionOut, p.userId]);
  await db.query(`UPDATE assets SET status = 'on_loan', updated_at = $2 WHERE id = $1`, [id, now]);
  await event(db, p, id, 'loan', today, input.conditionOut, { loanId: l.id, dueOn: input.dueOn }, null, null, now);
  return { loanId: l.id };
}

export async function returnLoan(db: Db, p: Principal, id: string, input: z.infer<typeof S.ReturnInput>, today: string, now: Date) {
  const l = await maybeOne(db, `SELECT id FROM asset_loans WHERE asset_id = $1 AND returned_at IS NULL FOR UPDATE`, [id]);
  if (!l) throw conflict('not_on_loan', 'The asset is not on loan');
  await db.query(`UPDATE asset_loans SET returned_at = $2, condition_in = $3, damaged = $4 WHERE id = $1`, [l.id, now, input.conditionIn, input.damaged]);
  const status = input.damaged ? 'in_repair' : 'in_service';
  await db.query(`UPDATE assets SET status = $2, updated_at = $3 WHERE id = $1`, [id, status, now]);
  await event(db, p, id, 'return', today, input.conditionIn, { loanId: l.id, damaged: input.damaged }, null, null, now);
  return { ok: true, status };
}

// ------------------------------------------------------------------ consumables

export async function listStock(db: Db) {
  return many(db,
    `SELECT i.id, i.name, i.sku, i.unit, i.campus_id AS "campusId", c.name AS "campusName", i.reorder_level AS "reorderLevel",
            coalesce(sum(m.delta), 0)::int AS quantity
     FROM stock_items i JOIN campuses c ON c.id = i.campus_id LEFT JOIN stock_movements m ON m.item_id = i.id
     GROUP BY i.id, c.name ORDER BY c.name, i.name`);
}
export async function createStockItem(db: Db, p: Principal, input: z.infer<typeof S.StockItemInput>, now: Date) {
  if (await maybeOne(db, `SELECT 1 FROM stock_items WHERE campus_id = $1 AND name = $2`, [input.campusId, input.name])) throw conflict('duplicate_item', 'This item exists on the campus');
  return one(db, `INSERT INTO stock_items (org_id, name, sku, unit, campus_id, reorder_level, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [p.orgId, input.name, input.sku, input.unit, input.campusId, input.reorderLevel, now]);
}
export async function moveStock(db: Db, p: Principal, itemId: string, input: z.infer<typeof S.StockMovementInput>, now: Date) {
  const item = await maybeOne(db, `SELECT id FROM stock_items WHERE id = $1 FOR UPDATE`, [itemId]);
  if (!item) throw notFound('Stock item');
  const onHand = (await one<{ q: number }>(db, `SELECT coalesce(sum(delta), 0)::int AS q FROM stock_movements WHERE item_id = $1`, [itemId])).q;
  const delta = input.kind === 'in' ? input.quantity : input.kind === 'out' ? -input.quantity : input.quantity - onHand;
  if (input.kind !== 'adjust' && input.quantity === 0) throw badRequest('zero_quantity', 'Give a quantity');
  if (onHand + delta < 0) throw conflict('insufficient_stock', `Only ${onHand} on hand`);
  await db.query(
    `INSERT INTO stock_movements (org_id, item_id, kind, delta, reason, unit_cost_cents, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [p.orgId, itemId, input.kind, delta, input.reason, input.unitCostCents, p.userId, now]);
  return { quantity: onHand + delta };
}
export async function stockHistory(db: Db, itemId: string) {
  return many(db,
    `SELECT m.id, m.kind, m.delta, m.reason, m.unit_cost_cents::int AS "unitCostCents", m.created_at AS at, u.full_name AS by,
            sum(m.delta) OVER (ORDER BY m.seq)::int AS balance
     FROM stock_movements m LEFT JOIN users u ON u.id = m.created_by WHERE m.item_id = $1 ORDER BY m.seq DESC LIMIT 200`, [itemId]);
}

// ------------------------------------------------------------------ alerts

export async function alerts(db: Db, today: string): Promise<InventoryAlert[]> {
  const out: InventoryAlert[] = [];
  const in30 = addMonthsIso(today, 1);
  for (const l of await many(db,
    `SELECT a.id, a.tag, a.name, to_char(l.due_on, 'YYYY-MM-DD') AS due, coalesce(bu.full_name, s.first_name || ' ' || s.last_name, l.borrower_name) AS who
     FROM asset_loans l JOIN assets a ON a.id = l.asset_id LEFT JOIN users bu ON bu.id = l.borrower_user_id LEFT JOIN students s ON s.id = l.borrower_student_id
     WHERE l.returned_at IS NULL AND l.due_on < $1::date ORDER BY l.due_on`, [today])) {
    out.push({ kind: 'loan_overdue', refId: l.id, label: `${l.tag} ${l.name}`, date: l.due, detail: l.who });
  }
  for (const a of await many(db,
    `SELECT id, tag, name, to_char(warranty_until, 'YYYY-MM-DD') AS w FROM assets
     WHERE status NOT IN ('retired','lost') AND warranty_until BETWEEN $1::date AND $2::date ORDER BY warranty_until`, [today, in30])) {
    out.push({ kind: 'warranty_expiring', refId: a.id, label: `${a.tag} ${a.name}`, date: a.w, detail: '' });
  }
  const in7 = new Date(Date.parse(`${today}T00:00:00Z`) + 7 * 86400000).toISOString().slice(0, 10);
  for (const a of (await listAssets(db, today, {})).filter((x) => x.nextMaintenance && x.nextMaintenance <= in7 && !['retired', 'lost'].includes(x.status))) {
    out.push({ kind: 'maintenance_due', refId: a.id, label: `${a.tag} ${a.name}`, date: a.nextMaintenance, detail: '' });
  }
  for (const s of (await listStock(db)).filter((x: { quantity: number; reorderLevel: number }) => x.quantity <= x.reorderLevel)) {
    out.push({ kind: 'low_stock', refId: s.id, label: `${s.name} (${s.campusName})`, date: null, detail: `${s.quantity} ${s.unit} / ${s.reorderLevel}` });
  }
  return out;
}

/** Worker: once a day per school, a digest for managers when there are alerts. */
export async function runInventoryDigests(database: Database, now: Date) {
  const day = now.toISOString().slice(0, 10);
  const due = await database.withUser(null, (db) => many<{ id: string }>(db, `SELECT * FROM orgs_due_inventory_digest($1)`, [day]));
  let sent = 0;
  for (const o of due) {
    await database.withTenant({ orgId: o.id, userId: null }, async (db) => {
      await db.query(`UPDATE organizations SET inventory_alerted_on = $2 WHERE id = $1`, [o.id, day]);
      const list = await alerts(db, day);
      if (!list.length) return;
      const count = (k: string) => list.filter((a) => a.kind === k).length;
      await enqueue(db, o.id, 'inventory_alerts', `inventory_alerts:${day}`, {
        title: String(list.length), reason: `${count('loan_overdue')} / ${count('warranty_expiring')} / ${count('maintenance_due')} / ${count('low_stock')}`,
      });
      sent++;
    });
  }
  return sent;
}

/** A4 sheet of QR labels (3 x 8), each opening the asset in the staff app. */
export async function labelsPdf(db: Db, ids: string[]) {
  const rows = await many<{ tag: string; name: string }>(db, `SELECT tag, name FROM assets WHERE id = ANY($1::uuid[]) ORDER BY tag`, [ids]);
  if (!rows.length) throw notFound('Assets');
  const pages: string[] = [];
  const per = 24, colW = 595 / 3, rowH = 842 / 8;
  for (let p = 0; p < rows.length; p += per) {
    const ops: string[] = ['0 0 0 rg'];
    rows.slice(p, p + per).forEach((a, i) => {
      const x = (i % 3) * colW + 14, yTop = 842 - Math.floor(i / 3) * rowH - 12;
      const qr = QRCode.create(`${webUrl()}/app/assets?tag=${encodeURIComponent(a.tag)}`, { errorCorrectionLevel: 'M' });
      const n = qr.modules.size, box = 78, cell = box / n;
      for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
        if (qr.modules.get(r, c)) ops.push(`${(x + c * cell).toFixed(2)} ${(yTop - (r + 1) * cell).toFixed(2)} ${cell.toFixed(2)} ${cell.toFixed(2)} re f`);
      }
      ops.push(`BT /F2 11 Tf ${(x + box + 6).toFixed(1)} ${(yTop - 20).toFixed(1)} Td (${encode(a.tag)}) Tj ET`);
      const name = a.name.length > 22 ? `${a.name.slice(0, 21)}…` : a.name;
      ops.push(`BT /F1 8 Tf ${(x + box + 6).toFixed(1)} ${(yTop - 34).toFixed(1)} Td (${encode(name)}) Tj ET`);
    });
    pages.push(ops.join('\n'));
  }
  return pdfFromPages(pages, 595, 842);
}

/** Active staff who can be custodians or borrowers. */
export async function staffList(db: Db) {
  return many(db, `SELECT DISTINCT u.id, u.full_name AS name FROM memberships m JOIN users u ON u.id = m.user_id
                   WHERE m.status = 'active' AND m.role NOT IN ('guardian','student') ORDER BY 2`);
}
