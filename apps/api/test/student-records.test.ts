/** Requirement 01: documents in private storage, signed links, emergency contacts, CSV import. */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('synthetic-image-bytes')]);
const PDF = Buffer.from('%PDF-1.4\n% synthetic test document\n');

const download = async (url: string) => {
  const r = await ctx.app.inject({ method: 'GET', url });
  return { status: r.statusCode, headers: r.headers, raw: r.rawPayload };
};

describe('student documents', () => {
  it('stores a validated file privately and serves it only through a short-lived signed link', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const up = await admin.post(`/v1/students/${ctx.ids.studentElira}/documents`, {
      kind: 'photo', filename: 'elira.png', contentType: 'image/png', dataBase64: PNG.toString('base64'),
    });
    expect(up.status).toBe(201);

    const list = await admin.get(`/v1/students/${ctx.ids.studentElira}/documents`);
    expect(list.body).toEqual([expect.objectContaining({ id: up.body.id, kind: 'photo', sizeBytes: PNG.length })]);

    const link = await admin.post(`/v1/documents/${up.body.id}/link`);
    expect(link.status).toBe(200);
    const ok = await download(link.body.url);
    expect(ok.status).toBe(200);
    expect(ok.headers['content-type']).toBe('image/png');
    expect(ok.headers['x-content-type-options']).toBe('nosniff');
    expect(ok.raw.equals(PNG)).toBe(true);

    // Tampered links fail.
    const [body, sig] = link.body.url.replace('/v1/files/', '').split('.');
    expect((await download(`/v1/files/${body}.${sig.slice(0, -2)}xx`)).status).toBe(404);
    // Expired links fail.
    ctx.clock.advanceMinutes(6);
    expect((await download(link.body.url)).status).toBe(404);
  });

  it('rejects files whose content does not match the declared type', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const bad = await admin.post(`/v1/students/${ctx.ids.studentElira}/documents`, {
      kind: 'id_document', filename: 'id.pdf', contentType: 'application/pdf', dataBase64: Buffer.from('<html>not a pdf</html>').toString('base64'),
    });
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('file_type_mismatch');
    const photoPdf = await admin.post(`/v1/students/${ctx.ids.studentElira}/documents`, {
      kind: 'photo', filename: 'x.pdf', contentType: 'application/pdf', dataBase64: PDF.toString('base64'),
    });
    expect(photoPdf.body.error.code).toBe('photo_type');
  });

  it('hides medical documents from staff without the sensitive-documents permission', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const med = await admin.post(`/v1/students/${ctx.ids.studentElira}/documents`, {
      kind: 'medical', filename: 'allergy.pdf', contentType: 'application/pdf', dataBase64: PDF.toString('base64'),
    });
    expect(med.status).toBe(201);
    const manager = await ctx.as('manager@scantech.test');
    expect((await manager.get(`/v1/students/${ctx.ids.studentElira}/documents`)).body).toEqual([]);
    expect((await manager.post(`/v1/documents/${med.body.id}/link`)).status).toBe(404);
    // Teachers cannot read student documents at all; guardians neither.
    expect((await (await ctx.as('teacher@scantech.test')).get(`/v1/students/${ctx.ids.studentElira}/documents`)).status).toBe(403);
    expect((await (await ctx.as('guardian@scantech.test')).post(`/v1/documents/${med.body.id}/link`)).status).toBe(403);
  });

  it('never serves a document across tenants (scenario G)', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const doc = await admin.post(`/v1/students/${ctx.ids.studentElira}/documents`, {
      kind: 'contract', filename: 'contract.pdf', contentType: 'application/pdf', dataBase64: PDF.toString('base64'),
    });
    const other = await ctx.as('admin@demo-two.test');
    expect((await other.post(`/v1/documents/${doc.body.id}/link`)).status).toBe(404);
    expect((await other.get(`/v1/students/${ctx.ids.studentElira}/documents`)).body).toEqual([]);
    // Uploading to another tenant's student fails too.
    const cross = await other.post(`/v1/students/${ctx.ids.studentElira}/documents`, {
      kind: 'other', filename: 'x.pdf', contentType: 'application/pdf', dataBase64: PDF.toString('base64'),
    });
    expect(cross.status).toBe(404);
  });
});

describe('emergency contacts', () => {
  it('adds and lists contacts in priority order, tenant-scoped', async () => {
    const admin = await ctx.as('admin@scantech.test');
    await admin.post(`/v1/students/${ctx.ids.studentDren}/contacts`, { name: 'Gjyshja Hana', relationship: 'grandmother', phone: '+383 44 000 002', priority: 2 });
    await admin.post(`/v1/students/${ctx.ids.studentDren}/contacts`, { name: 'Xhaxhai Besnik', relationship: 'uncle', phone: '+383 44 000 001', priority: 1 });
    const list = await admin.get(`/v1/students/${ctx.ids.studentDren}/contacts`);
    expect(list.body.map((c: any) => c.name)).toEqual(['Xhaxhai Besnik', 'Gjyshja Hana']);
    expect((await (await ctx.as('admin@demo-two.test')).post(`/v1/students/${ctx.ids.studentDren}/contacts`, { name: 'X', relationship: 'y', phone: '+38344000000' })).status).toBe(404);
  });
});

describe('CSV import', () => {
  const csv = [
    'first_name;last_name;date_of_birth;email;phone;campus',
    'Arta;Krasniqi;14.03.2014;;+38344111222;Prishtinë',
    'Blend;Hoxha;2013-09-01;not-an-email;;Prishtinë',
    'Era;Morina;2012-01-01;;;Gjakovë',
    'Elira;Berisha;12.04.2011;;;Prishtinë',
    'Arta;Krasniqi;2014-03-14;;;Prizren',
  ].join('\n');

  it('previews with per-row errors, duplicates and a downloadable error file, then imports only valid rows', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const preview = await admin.post('/v1/students/import/preview', { csv });
    expect(preview.status).toBe(200);
    expect(preview.body).toMatchObject({ total: 5, ok: 1, duplicates: 1, errors: 3 });
    const byLine = Object.fromEntries(preview.body.rows.map((r: any) => [r.line, r]));
    expect(byLine[2].status).toBe('ok');
    expect(byLine[2].values.date_of_birth).toBe('2014-03-14');
    expect(byLine[3].errors.join()).toContain('email');
    expect(byLine[4].errors.join()).toContain('campus');
    expect(byLine[6].errors.join()).toContain('duplicate of line 2');
    expect(preview.body.errorCsv).toContain('line');
    // Nothing is written by a preview.
    const before = (await admin.get('/v1/students')).body.length;

    const commit = await admin.post('/v1/students/import/commit', { csv });
    expect(commit.body.created).toBe(1);
    const after = (await admin.get('/v1/students')).body;
    expect(after.length).toBe(before + 1);
    expect(after.some((s: any) => s.firstName === 'Arta')).toBe(true);
  });

  it('flags a match with an existing student as a duplicate, imported only when confirmed', async () => {
    const admin = await ctx.as('admin@scantech.test');
    const existing = (await admin.get(`/v1/students/${ctx.ids.studentElira}`)).body;
    const one = `first_name,last_name,date_of_birth,campus\n${existing.firstName},${existing.lastName},${existing.dateOfBirth},Prishtinë`;
    const p = await admin.post('/v1/students/import/preview', { csv: one });
    expect(p.body.rows[0]).toMatchObject({ status: 'duplicate', duplicateOf: [existing.studentNumber] });
    expect((await admin.post('/v1/students/import/commit', { csv: one })).body.created).toBe(0);
    expect((await admin.post('/v1/students/import/commit', { csv: one, includeDuplicates: true })).body.created).toBe(1);
  });

  it('rejects files missing required columns, and staff without write permission', async () => {
    const admin = await ctx.as('admin@scantech.test');
    expect((await admin.post('/v1/students/import/preview', { csv: 'name,email\nA,b@c.d' })).body.error.code).toBe('missing_columns');
    expect((await (await ctx.as('manager@scantech.test')).post('/v1/students/import/preview', { csv })).status).toBe(403);
  });
});
