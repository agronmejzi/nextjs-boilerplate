/** Requirement 47: draft, preview and publish; live catalog; assets; verified domains; tenant isolation; public marketing. */
import pg from 'pg';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { setup, type Ctx } from './helpers';
import { TEST_ADMIN_URL } from './global-setup';
import { setTxtResolver } from '../src/services/site';

let ctx: Ctx;
beforeEach(async () => { ctx = await setup('2027-01-08T10:00:00Z'); });
afterEach(async () => { setTxtResolver(null); await ctx.close(); });

const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('IHDR-demo-image-bytes')]);
const pub = (url: string) => ctx.app.inject({ method: 'GET', url });

describe('school website', () => {
  it('publishes a draft, serves only published content per school, and verifies domains', async () => {
    const { ids } = ctx;
    const manager = await ctx.as('manager@scantech.test');
    expect((await (await ctx.as('teacher@scantech.test')).get('/v1/site')).status).toBe(403);
    const state = (await manager.get('/v1/site')).body;
    expect(state.draft.pages[0].slug).toBe('home');
    expect(state.published).toBeNull();

    // Images: PNG accepted (deduplicated), anything else refused.
    const logo = await manager.post('/v1/site/assets', { mime: 'image/png', dataBase64: PNG.toString('base64'), alt: 'Logo' });
    expect(logo.status).toBe(201);
    expect((await manager.post('/v1/site/assets', { mime: 'image/png', dataBase64: PNG.toString('base64') })).body.id).toBe(logo.body.id);
    expect((await manager.post('/v1/site/assets', { mime: 'image/png', dataBase64: Buffer.from('<svg onload=alert(1)>').toString('base64') })).status).toBe(415);
    const spare = (await manager.post('/v1/site/assets', { mime: 'image/jpeg', dataBase64: Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]).toString('base64') })).body.id;

    const doc = structuredClone(state.draft);
    doc.settings.logoAssetId = logo.body.id;
    doc.settings.primaryColor = '#0f766e';
    doc.staff = [{ teacherId: ids.teacherArben, role: { sq: 'Instruktor Python', en: 'Python instructor' }, bio: { sq: 'Programues me 10 vjet përvojë.', en: '' }, photoAssetId: null }];
    doc.news = [
      { id: 'n1', date: '2027-01-05', title: { sq: 'Regjistrimet e reja', en: 'New enrollments' }, body: { sq: 'Grupet e shkurtit janë hapur.', en: '' }, imageAssetId: null },
      { id: 'n2', date: '2027-03-01', title: { sq: 'Lajm i ardhshëm', en: '' }, body: { sq: 'Ende jo publik.', en: '' }, imageAssetId: null },
    ];
    expect((await manager.put('/v1/site/draft', { ...doc, pages: [{ slug: 'rreth', title: { sq: 'Rreth nesh' } }] })).status).toBe(400);
    expect((await manager.put('/v1/site/draft', { ...doc, settings: { ...doc.settings, logoAssetId: '00000000-0000-4000-8000-000000000000' } })).body.error.code).toBe('unknown_asset');
    expect((await manager.put('/v1/site/draft', doc)).status).toBe(200);

    // Nothing public before publishing; the preview shows the draft including future news.
    expect((await pub('/v1/public/sites/scantech/pages/home')).statusCode).toBe(404);
    const preview = (await manager.get('/v1/site/preview/home')).body;
    expect(preview).toMatchObject({ preview: true, schoolName: 'Scantech Academy' });
    expect(preview.news.map((n: any) => n.id)).toEqual(['n2', 'n1']);

    expect((await manager.post('/v1/site/publish', {})).body).toEqual({ version: 1 });
    const home = (await pub('/v1/public/sites/scantech/pages/home')).json();
    expect(home).toMatchObject({ preview: false, version: 1, settings: { primaryColor: '#0f766e' }, enrollUrl: expect.stringMatching(/^\/enroll\?k=/) });
    expect(home.news.map((n: any) => n.id)).toEqual(['n1']);
    expect(Array.isArray(home.courses)).toBe(true);
    const staffPage = (await pub('/v1/public/sites/scantech/pages/stafi')).json();
    expect(staffPage.staff).toEqual([expect.objectContaining({ name: expect.any(String), role: { sq: 'Instruktor Python', en: 'Python instructor' } })]);
    expect((await pub('/v1/public/sites/scantech/pages/nope')).statusCode).toBe(404);

    // Draft edits stay private until the next publish.
    await manager.put('/v1/site/draft', { ...doc, settings: { ...doc.settings, primaryColor: '#7c3aed' } });
    expect((await pub('/v1/public/sites/scantech/pages/home')).json().settings.primaryColor).toBe('#0f766e');

    // Only published, referenced images are public.
    const img = await pub(`/v1/public/sites/scantech/assets/${logo.body.id}`);
    expect(img.statusCode).toBe(200);
    expect(img.headers['content-type']).toBe('image/png');
    expect((await pub(`/v1/public/sites/scantech/assets/${spare}`)).statusCode).toBe(404);

    // Another school publishes its own site; it cannot serve Scantech's images or domains.
    const other = await ctx.as('admin@demo-two.test');
    await other.get('/v1/site');
    expect((await other.post('/v1/site/publish', {})).body).toEqual({ version: 1 });
    expect((await pub('/v1/public/sites/demo-two/pages/home')).json().schoolName).toBe('Akademia Demo Dy');
    expect((await pub(`/v1/public/sites/demo-two/assets/${logo.body.id}`)).statusCode).toBe(404);
    expect((await other.get(`/v1/site/assets/${logo.body.id}`)).status).toBe(404);

    // Custom domain: a TXT record proves control; a domain belongs to one school.
    const dom = (await manager.post('/v1/site/domains', { domain: 'www.scantech-demo.test' })).body;
    expect(dom).toMatchObject({ txtHost: '_edu-verify.www.scantech-demo.test', txtValue: expect.stringMatching(/^edu-verify=/) });
    expect((await other.post('/v1/site/domains', { domain: 'www.scantech-demo.test' })).body.error.code).toBe('domain_taken');
    expect((await pub('/v1/public/sites/~www.scantech-demo.test/pages/home')).statusCode).toBe(404);
    setTxtResolver(async () => [['something-else']]);
    expect((await manager.post(`/v1/site/domains/${dom.id}/verify`, {})).body).toEqual({ verified: false, error: 'token_not_found' });
    setTxtResolver(async (host) => (host === '_edu-verify.www.scantech-demo.test' ? [[dom.txtValue.slice(0, 20), dom.txtValue.slice(20)]] : []));
    expect((await manager.post(`/v1/site/domains/${dom.id}/verify`, {})).body).toEqual({ verified: true, error: null });
    expect((await pub('/v1/public/sites/~www.scantech-demo.test/pages/home')).json().schoolName).toBe('Scantech Academy');

    // Unpublishing takes the site down; the publication log is append-only.
    await manager.post('/v1/site/unpublish', {});
    expect((await pub('/v1/public/sites/scantech/pages/home')).statusCode).toBe(404);
    const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await c.connect();
    const log = (await c.query(`SELECT action, version FROM site_publications WHERE org_id = $1 ORDER BY id`, [ids.orgA])).rows;
    await c.end();
    expect(log).toEqual([{ action: 'publish', version: 1 }, { action: 'unpublish', version: 1 }]);
  });

  it('shows plans without unapproved prices and records demo requests for the owner only', async () => {
    const plans = (await pub('/v1/public/plans')).json();
    expect(plans.length).toBeGreaterThan(2);
    expect(plans.every((p: any) => p.priceStatus === 'on_request' && p.monthlyCents === null)).toBe(true);
    const body = { schoolName: 'Shkolla Test', contactName: 'Drita Test', email: 'drita@example.test', country: 'Kosovë', students: 120, consentContact: true };
    expect((await ctx.app.inject({ method: 'POST', url: '/v1/public/demo-requests', payload: body })).statusCode).toBe(202);
    expect((await ctx.app.inject({ method: 'POST', url: '/v1/public/demo-requests', payload: { ...body, consentContact: false } })).statusCode).toBe(400);
    const admin = await ctx.as('admin@scantech.test');
    expect((await admin.get('/v1/platform/demo-requests')).status).toBe(403);
    const c = new pg.Client({ connectionString: TEST_ADMIN_URL });
    await c.connect();
    expect((await c.query(`SELECT school_name, status FROM platform_demo_requests`)).rows).toEqual([{ school_name: 'Shkolla Test', status: 'new' }]);
    await c.end();
  });
});
