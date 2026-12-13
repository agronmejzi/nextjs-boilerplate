/**
 * School website builder and white label (requirement 47). Staff edit a draft document, preview it with the same
 * renderer as the public site, and publish a frozen copy. Public reads resolve the school by slug or verified domain
 * (site_org definer function) and then run under that school's tenant context, so content never crosses schools.
 */
import { createHash, randomBytes } from 'node:crypto';
import { promises as dns } from 'node:dns';
import * as S from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import type { Principal } from '../auth';
import { ApiError, conflict, notFound } from '../errors';
import { audit } from './audit';
import { enrollmentOptions } from './enrollment';
import { webUrl } from './invitations';

type TxtResolver = (host: string) => Promise<string[][]>;
let resolveTxt: TxtResolver = (host) => dns.resolveTxt(host);
/** Tests replace DNS; production uses the system resolver. */
export function setTxtResolver(fn: TxtResolver | null) { resolveTxt = fn ?? ((host) => dns.resolveTxt(host)); }

async function orgInfo(db: Db) {
  return one(db, `SELECT slug, name, lead_form_key FROM organizations WHERE id = current_setting('app.org_id')::uuid`);
}

async function ensureContent(db: Db, p: Principal, now: Date) {
  const c = await maybeOne(db, `SELECT * FROM site_content`);
  if (c) return c;
  const org = await orgInfo(db);
  return one(db, `INSERT INTO site_content (org_id, draft, draft_updated_at, draft_updated_by) VALUES ($1, $2, $3, $4) RETURNING *`,
    [p.orgId, JSON.stringify(S.starterSite(org.name)), now, p.userId]);
}

export async function editorState(db: Db, p: Principal, now: Date) {
  const c = await ensureContent(db, p, now);
  const org = await orgInfo(db);
  return {
    slug: org.slug, draft: c.draft as S.SiteDoc, draftUpdatedAt: c.draft_updated_at,
    published: c.published ? { version: c.published_version, at: c.published_at, url: `${webUrl()}/s/${org.slug}` } : null,
    unpublishedChanges: !c.published || JSON.stringify(c.published) !== JSON.stringify(c.draft),
    domains: await many(db, `SELECT id, domain, token, status, verified_at AS "verifiedAt", last_checked_at AS "lastCheckedAt", last_error AS "lastError" FROM site_domains ORDER BY created_at`),
    assets: await many(db, `SELECT id, mime, size, alt, created_at AS "createdAt" FROM site_assets ORDER BY created_at DESC`),
    teachers: await many(db, `SELECT t.id, t.display_name AS name FROM teachers t ORDER BY t.display_name`),
    history: await many(db, `SELECT version, action, at FROM site_publications ORDER BY id DESC LIMIT 10`),
  };
}

async function assertAssets(db: Db, doc: S.SiteDoc) {
  const ids = S.referencedAssets(doc);
  if (!ids.length) return;
  const n = (await one(db, `SELECT count(*)::int AS n FROM site_assets WHERE id = ANY($1)`, [ids])).n;
  if (n !== ids.length) throw conflict('unknown_asset', 'An image in the site is not one of this school\'s uploads');
}

export async function saveDraft(db: Db, p: Principal, doc: S.SiteDoc, now: Date) {
  await ensureContent(db, p, now);
  await assertAssets(db, doc);
  const teachers = doc.staff.map((s) => s.teacherId);
  if (teachers.length && (await one(db, `SELECT count(*)::int AS n FROM teachers WHERE id = ANY($1)`, [teachers])).n !== new Set(teachers).size) throw conflict('unknown_teacher', 'A staff profile refers to an unknown teacher');
  await db.query(`UPDATE site_content SET draft = $1, draft_updated_at = $2, draft_updated_by = $3`, [JSON.stringify(doc), now, p.userId]);
  return { ok: true };
}

export async function publish(db: Db, p: Principal, now: Date) {
  const c = await ensureContent(db, p, now);
  const doc = S.SiteDocInput.parse(c.draft);
  await assertAssets(db, doc);
  const version = c.published_version + 1;
  await db.query(`UPDATE site_content SET published = draft, published_version = $1, published_at = $2, published_by = $3, published_assets = $4`, [version, now, p.userId, S.referencedAssets(doc)]);
  await db.query(`INSERT INTO site_publications (org_id, version, action, snapshot, actor_user_id, at) VALUES ($1,$2,'publish',$3,$4,$5)`, [p.orgId, version, JSON.stringify(doc), p.userId, now]);
  await audit(db, p.orgId, p.userId, 'site.published', 'site', p.orgId, { version });
  return { version };
}

export async function unpublish(db: Db, p: Principal, now: Date) {
  const c = await maybeOne(db, `SELECT published_version FROM site_content WHERE published IS NOT NULL`);
  if (!c) throw conflict('not_published', 'The site is not published');
  await db.query(`UPDATE site_content SET published = NULL, published_assets = '{}'`);
  await db.query(`INSERT INTO site_publications (org_id, version, action, actor_user_id, at) VALUES ($1,$2,'unpublish',$3,$4)`, [p.orgId, c.published_version, p.userId, now]);
  await audit(db, p.orgId, p.userId, 'site.unpublished', 'site', p.orgId, {});
  return { ok: true };
}

/** Images only, checked by magic bytes as well as the declared type; SVG is refused (it can carry script). */
export async function uploadAsset(db: Db, p: Principal, input: ReturnType<typeof S.SiteAssetInput.parse>, now: Date) {
  const bytes = Buffer.from(input.dataBase64, 'base64');
  if (!bytes.length || bytes.length > S.SITE_ASSET_MAX_BYTES) throw new ApiError(413, 'asset_too_large', 'Images must be at most 600 KB');
  const sig = bytes.subarray(0, 12);
  const ok = input.mime === 'image/png' ? sig.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    : input.mime === 'image/jpeg' ? sig[0] === 0xff && sig[1] === 0xd8 && sig[2] === 0xff
    : sig.subarray(0, 4).toString('latin1') === 'RIFF' && sig.subarray(8, 12).toString('latin1') === 'WEBP';
  if (!ok) throw new ApiError(415, 'not_an_image', 'The file is not a PNG, JPEG or WebP image');
  const sha = createHash('sha256').update(bytes).digest('hex');
  const r = await maybeOne(db, `INSERT INTO site_assets (org_id, mime, bytes, size, sha256, alt, created_by, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
    ON CONFLICT (org_id, sha256) DO NOTHING RETURNING id`, [p.orgId, input.mime, bytes, bytes.length, sha, input.alt, p.userId, now]);
  return { id: r?.id ?? (await one(db, `SELECT id FROM site_assets WHERE sha256 = $1`, [sha])).id };
}

/** Staff preview may read any of the school's assets; the public only published ones. */
export async function asset(db: Db, id: string, publicOnly: boolean) {
  const a = await maybeOne(db, `SELECT a.mime, a.bytes FROM site_assets a WHERE a.id = $1
    AND (NOT $2 OR EXISTS (SELECT 1 FROM site_content c WHERE a.id = ANY(c.published_assets)))`, [id, publicOnly]);
  if (!a) throw notFound('Image');
  return a as { mime: string; bytes: Buffer };
}

// ------------------------------------------------------------------ domains
export async function addDomain(db: Db, p: Principal, domain: string, now: Date) {
  try {
    const r = await one(db, `INSERT INTO site_domains (org_id, domain, token, created_by, created_at) VALUES ($1,$2,$3,$4,$5) RETURNING id, token`,
      [p.orgId, domain, `edu-verify=${randomBytes(16).toString('hex')}`, p.userId, now]);
    await audit(db, p.orgId, p.userId, 'site.domain_added', 'site_domain', r.id, { domain });
    return { id: r.id, domain, txtHost: S.verificationHost(domain), txtValue: r.token };
  } catch (e) {
    if ((e as { code?: string }).code === '23505') throw conflict('domain_taken', 'This domain is already registered');
    throw e;
  }
}

/** Checks the TXT record `_edu-verify.<domain>`; only a matching token verifies the domain. */
export async function verifyDomain(db: Db, p: Principal, id: string, now: Date) {
  const d = await maybeOne(db, `SELECT * FROM site_domains WHERE id = $1`, [id]);
  if (!d) throw notFound('Domain');
  let error: string | null = null;
  try {
    const records = (await resolveTxt(S.verificationHost(d.domain))).map((parts) => parts.join(''));
    if (!records.includes(d.token)) error = 'token_not_found';
  } catch (e) {
    error = `dns_${(e as { code?: string }).code ?? 'error'}`;
  }
  await db.query(`UPDATE site_domains SET status = CASE WHEN $2::text IS NULL THEN 'verified' ELSE status END, verified_at = CASE WHEN $2::text IS NULL THEN $3 ELSE verified_at END,
                  last_checked_at = $3, last_error = $2 WHERE id = $1`, [id, error, now]);
  if (!error) await audit(db, p.orgId, p.userId, 'site.domain_verified', 'site_domain', id, { domain: d.domain });
  return { verified: !error, error };
}

export async function removeDomain(db: Db, p: Principal, id: string) {
  const d = await maybeOne(db, `DELETE FROM site_domains WHERE id = $1 RETURNING domain`, [id]);
  if (!d) throw notFound('Domain');
  await audit(db, p.orgId, p.userId, 'site.domain_removed', 'site_domain', id, { domain: d.domain });
  return { ok: true };
}

// ------------------------------------------------------------------ rendering (public and preview)
async function renderSite(db: Db, doc: S.SiteDoc, meta: { version: number; publishedAt: string; preview: boolean }): Promise<S.PublicSite> {
  const org = await orgInfo(db);
  return {
    slug: org.slug, schoolName: org.name, version: meta.version, publishedAt: meta.publishedAt, preview: meta.preview, settings: doc.settings,
    nav: doc.pages.filter((x) => x.inNav).map((x) => ({ slug: x.slug, title: x.title })),
    enrollUrl: org.lead_form_key ? `/enroll?k=${encodeURIComponent(org.lead_form_key)}` : null, inquiryFormKey: org.lead_form_key ?? null,
  };
}

async function renderPage(db: Db, doc: S.SiteDoc, pageSlug: string, meta: { version: number; publishedAt: string; preview: boolean }, today: string): Promise<S.PublicPage> {
  const page = doc.pages.find((x) => x.slug === pageSlug);
  if (!page) throw notFound('Page');
  const out: S.PublicPage = { ...(await renderSite(db, doc, meta)), page };
  const blocks = new Set(page.blocks);
  if (blocks.has('courses') || blocks.has('contact')) {
    const opts = await enrollmentOptions(db, today);
    out.programs = opts.programs;
    if (blocks.has('courses')) {
      out.courses = opts.programs.map((pr) => ({
        programId: pr.id, programName: pr.name,
        groups: opts.groups.filter((g) => g.programId === pr.id).map((g) => ({ id: g.id, name: g.name, campusName: g.campusName, feeCents: g.feeCents, seatsLeft: Math.max(0, g.seatsLeft), startsOn: g.startsOn ?? null, slots: g.slots })),
      })).filter((c) => c.groups.length);
    }
  }
  if (blocks.has('staff') && doc.staff.length) {
    const names = new Map((await many(db, `SELECT id, display_name AS full_name FROM teachers WHERE id = ANY($1)`, [doc.staff.map((s) => s.teacherId)])).map((r) => [r.id, r.full_name]));
    out.staff = doc.staff.filter((s) => names.has(s.teacherId)).map((s) => ({ teacherId: s.teacherId, name: names.get(s.teacherId)!, role: s.role, bio: s.bio, photoAssetId: s.photoAssetId }));
  }
  if (blocks.has('news')) out.news = [...doc.news].filter((n) => meta.preview || n.date <= today).sort((a, b) => b.date.localeCompare(a.date)).slice(0, 20);
  if (blocks.has('gallery')) out.gallery = doc.gallery;
  return out;
}

export async function publicPage(db: Db, pageSlug: string, today: string) {
  const c = await one(db, `SELECT published, published_version, published_at FROM site_content`);
  return renderPage(db, c.published, pageSlug, { version: c.published_version, publishedAt: c.published_at.toISOString(), preview: false }, today);
}

export async function previewPage(db: Db, p: Principal, pageSlug: string, now: Date, today: string) {
  const c = await ensureContent(db, p, now);
  return renderPage(db, S.SiteDocInput.parse(c.draft), pageSlug, { version: c.published_version, publishedAt: (c.published_at ?? now).toISOString(), preview: true }, today);
}

export async function sitemap(db: Db) {
  const c = await one(db, `SELECT published, published_at FROM site_content`);
  const doc = c.published as S.SiteDoc;
  return { allowIndexing: doc.settings.allowIndexing, lastModified: c.published_at.toISOString(), pages: doc.pages.map((x) => x.slug) };
}

// ------------------------------------------------------------------ platform marketing
/** Public price list: a price is shown only after the platform owner approved commercial pricing. */
export async function publicPlans(db: Db) {
  const rows = await many(db, `SELECT * FROM billing_plans WHERE active ORDER BY position, code`);
  return rows.map((r) => ({
    code: r.code, name: r.name, modules: r.modules, limits: r.limits, trialDays: r.trial_days,
    monthlyCents: r.pricing_status === 'approved' ? Number(r.monthly_cents) : null, annualCents: r.pricing_status === 'approved' && r.annual_cents !== null ? Number(r.annual_cents) : null,
    priceStatus: r.pricing_status === 'approved' ? 'published' : 'on_request',
  }));
}

export async function addDemoRequest(db: Db, input: ReturnType<typeof S.DemoRequestInput.parse>, now: Date) {
  const { website: _hp, consentContact: _c, ...data } = input;
  return { id: (await one(db, `SELECT platform_add_demo_request($1, $2) AS id`, [JSON.stringify(data), now])).id as string };
}
