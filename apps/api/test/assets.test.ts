/** Requirement 42: assets with tags, loans and returns, maintenance history, consumable stock and alerts. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

describe('assets and inventory', () => {
  it('tracks an asset through moves, loans, damage, repair and maintenance, with stock and alerts', async () => {
    const { ids } = ctx;
    const manager = await ctx.as('manager@scantech.test');
    expect((await (await ctx.as('teacher@scantech.test')).get('/v1/assets')).status).toBe(403);

    const base = { category: 'projector', serialNumber: 'EPS-77821', campusId: ids.campusPristina, roomId: ids.roomA1, custodianUserId: ids.users.teacher,
      purchaseDate: '2026-02-01', purchasePriceCents: 64900, warrantyUntil: '2027-01-20', maintenanceEveryMonths: 6 };
    const created = await manager.post('/v1/assets', { name: 'Projektori Epson', ...base });
    expect(created.status).toBe(201);
    expect(created.body.tag).toBe('A-000001');
    expect((await manager.post('/v1/assets', { name: 'X', ...base, campusId: ids.campusPrizren })).body.error.code).toBe('room_campus');
    const id = created.body.id;

    // Move to another room: history records it. Scanning the QR tag finds the asset.
    await manager.put(`/v1/assets/${id}`, { name: 'Projektori Epson', ...base, roomId: ids.roomA2, location: 'Rafti majtas' });
    expect((await manager.get('/v1/assets?tag=A-000001')).body).toHaveLength(1);

    // Loan to a teacher, overdue, returned damaged -> in repair; repair and service logged.
    const loan = await manager.post(`/v1/assets/${id}/loan`, { borrowerUserId: ids.users.teacher, dueOn: '2027-01-10', conditionOut: 'Në rregull' });
    expect(loan.status).toBe(200);
    expect((await manager.post(`/v1/assets/${id}/loan`, { borrowerName: 'Dikush', dueOn: '2027-01-12' })).body.error.code).toBe('not_available');
    expect((await manager.post(`/v1/assets/${id}/status`, { status: 'retired', note: 'test' })).body.error.code).toBe('on_loan');
    ctx.clock.set('2027-01-12T09:00:00Z');
    let alerts = (await manager.get('/v1/assets/alerts')).body;
    expect(alerts.map((a: any) => a.kind).sort()).toEqual(['loan_overdue', 'maintenance_due', 'warranty_expiring']);
    expect((await manager.get(`/v1/assets/${id}`)).body.openLoan).toMatchObject({ dueOn: '2027-01-10', overdue: true });
    expect((await manager.post(`/v1/assets/${id}/return`, { conditionIn: 'Llamba nuk ndizet', damaged: true })).body.status).toBe('in_repair');
    await manager.post(`/v1/assets/${id}/events`, { kind: 'repair', on: '2027-01-14', note: 'U ndërrua llamba', costCents: 8500, vendor: 'Servisi ABC' });
    await manager.post(`/v1/assets/${id}/status`, { status: 'in_service', note: 'Riparuar' });
    const detail = (await manager.get(`/v1/assets/${id}`)).body;
    expect(detail.status).toBe('in_service');
    expect(detail.history.map((h: any) => h.kind)).toEqual(['status', 'repair', 'return', 'loan', 'moved', 'created']);
    expect(detail.loans[0]).toMatchObject({ damaged: true, conditionIn: 'Llamba nuk ndizet' });
    // Created 2026-02-01, every 6 months -> due 2026-08-01 (overdue); after a service it moves on.
    expect(detail.nextMaintenance).toBe('2026-08-01');
    await manager.post(`/v1/assets/${id}/events`, { kind: 'maintenance', on: '2027-01-15', note: 'Pastrim filtri' });
    expect((await manager.get(`/v1/assets/${id}`)).body.nextMaintenance).toBe('2027-07-15');

    // Consumables: in, out, refusal below zero, count adjustment, low-stock alert.
    const item = (await manager.post('/v1/stock-items', { name: 'Letër A4', unit: 'pako', campusId: ids.campusPristina, reorderLevel: 5 })).body.id;
    await manager.post(`/v1/stock-items/${item}/movements`, { kind: 'in', quantity: 20, reason: 'Blerje', unitCostCents: 450 });
    expect((await manager.post(`/v1/stock-items/${item}/movements`, { kind: 'out', quantity: 12, reason: 'Provimet' })).body.quantity).toBe(8);
    expect((await manager.post(`/v1/stock-items/${item}/movements`, { kind: 'out', quantity: 9, reason: 'Klasa 2' })).body.error.code).toBe('insufficient_stock');
    expect((await manager.post(`/v1/stock-items/${item}/movements`, { kind: 'adjust', quantity: 4, reason: 'Numërimi mujor' })).body.quantity).toBe(4);
    expect((await manager.get(`/v1/stock-items/${item}/movements`)).body.map((m: any) => m.balance)).toEqual([4, 8, 20]);
    alerts = (await manager.get('/v1/assets/alerts')).body;
    expect(alerts.map((a: any) => a.kind).sort()).toEqual(['low_stock', 'warranty_expiring']);

    // Daily digest to managers, once per day.
    await ctx.tick(); await ctx.drain(); await ctx.tick(); await ctx.drain();
    const notes = (await manager.get('/v1/notifications')).body.filter((n: any) => n.eventType === 'inventory_alerts');
    expect(notes).toHaveLength(1);
    expect(notes[0].body).toContain('0 / 1 / 0 / 1');

    // QR labels PDF; another school sees nothing.
    const pdf = await ctx.app.inject({ method: 'GET', url: `/v1/assets/labels.pdf?ids=${id}`, headers: { authorization: `Bearer ${manager.token}` } });
    expect(pdf.body.slice(0, 5)).toBe('%PDF-');
    expect((await (await ctx.as('admin@demo-two.test')).get(`/v1/assets/${id}`)).status).toBe(404);
  });
});
