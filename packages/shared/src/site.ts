/**
 * School website builder and white label (requirement 47). A school edits one draft document (settings, pages, staff
 * profiles, news, gallery); publishing freezes a copy that the public site serves. Live data (courses, fees, open
 * groups) is read at request time from the school's own records. Content is per tenant and per locale.
 */
import { z } from 'zod';
import type { GroupSlot } from './enrollment';

export const SITE_LOCALES = ['sq', 'en'] as const;
export type SiteLocale = (typeof SITE_LOCALES)[number];
export const SITE_BLOCKS = ['courses', 'staff', 'news', 'gallery', 'contact'] as const;
export type SiteBlock = (typeof SITE_BLOCKS)[number];
export const SITE_ASSET_MIME = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const SITE_ASSET_MAX_BYTES = 600_000;

const color = z.string().regex(/^#[0-9a-fA-F]{6}$/);
const slug = z.string().regex(/^[a-z0-9-]{1,40}$/);
const uuid = z.string().uuid();
/** Text in each site language; Albanian is required, English optional (falls back to Albanian). */
const tr = (max: number, min = 0) => z.object({ sq: z.string().trim().min(min).max(max), en: z.string().trim().max(max).default('') });
const optTr = (max: number) => tr(max).default({ sq: '', en: '' });

export const SitePageInput = z.object({
  slug, title: tr(80, 1), body: optTr(20_000), blocks: z.array(z.enum(SITE_BLOCKS)).max(5).default([]),
  inNav: z.boolean().default(true), seoTitle: optTr(70), seoDescription: optTr(160),
});
export const SiteDocInput = z.object({
  settings: z.object({
    tagline: optTr(160), primaryColor: color.default('#1e3a8a'), accentColor: color.default('#f59e0b'),
    logoAssetId: uuid.nullable().default(null), defaultLocale: z.enum(SITE_LOCALES).default('sq'),
    seoTitle: optTr(70), seoDescription: optTr(160), allowIndexing: z.boolean().default(true),
    contactEmail: z.string().trim().email().max(200).optional(), contactPhone: z.string().trim().max(40).optional(), address: z.string().trim().max(200).optional(),
  }),
  pages: z.array(SitePageInput).min(1).max(20).refine((p) => p[0]?.slug === 'home', 'The first page must have the slug "home"')
    .refine((p) => new Set(p.map((x) => x.slug)).size === p.length, 'Page slugs must be unique'),
  staff: z.array(z.object({ teacherId: uuid, role: optTr(80), bio: optTr(1000), photoAssetId: uuid.nullable().default(null) })).max(60).default([]),
  news: z.array(z.object({ id: z.string().min(1).max(40), date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), title: tr(120, 1), body: optTr(5000), imageAssetId: uuid.nullable().default(null) })).max(100).default([]),
  gallery: z.array(z.object({ assetId: uuid, caption: optTr(160) })).max(24).default([]),
});
export type SiteDoc = z.infer<typeof SiteDocInput>;
export const SiteAssetInput = z.object({ mime: z.enum(SITE_ASSET_MIME), dataBase64: z.string().min(10).max(Math.ceil(SITE_ASSET_MAX_BYTES * 4 / 3) + 4), alt: z.string().trim().max(160).default('') });
export const DomainInput = z.object({ domain: z.string().trim().toLowerCase().regex(/^(?=.{4,200}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/, 'Enter a domain like www.school.com')
  // Hosting domains belong to the platform (previews), never to one school.
  .refine((d) => !/(^|\.)(vercel\.app|onrender\.com|localhost)$/.test(d), 'This domain belongs to the hosting provider') });
export const DemoRequestInput = z.object({
  schoolName: z.string().trim().min(2).max(120), contactName: z.string().trim().min(2).max(120), email: z.string().trim().toLowerCase().email().max(200),
  phone: z.string().trim().max(40).optional(), country: z.string().trim().min(2).max(60), students: z.number().int().min(1).max(100_000).optional(),
  institutionType: z.string().trim().max(60).optional(), message: z.string().trim().max(2000).default(''), consentContact: z.literal(true),
  website: z.string().max(200).optional(),
});
export const DemoRequestStatusInput = z.object({ status: z.enum(['contacted', 'onboarded', 'declined']), note: z.string().trim().max(500).optional() });

/** Hostname that must carry the verification TXT record. */
export const verificationHost = (domain: string) => `_edu-verify.${domain}`;
/** Text in the requested locale, falling back to Albanian. */
export const pick = (t: { sq: string; en?: string } | undefined, locale: string) => (t ? (locale === 'en' && t.en ? t.en : t.sq) : '');

/** A minimal starting site so a school is never faced with an empty editor. */
export function starterSite(schoolName: string): SiteDoc {
  return SiteDocInput.parse({
    settings: { tagline: { sq: `Mirë se vini në ${schoolName}`, en: `Welcome to ${schoolName}` } },
    pages: [
      { slug: 'home', title: { sq: 'Ballina', en: 'Home' }, body: { sq: `${schoolName} ofron kurse praktike për të rinj dhe të rritur.`, en: `${schoolName} offers practical courses for young people and adults.` }, blocks: ['courses', 'news'] },
      { slug: 'kurset', title: { sq: 'Kurset', en: 'Courses' }, blocks: ['courses'] },
      { slug: 'stafi', title: { sq: 'Stafi', en: 'Staff' }, blocks: ['staff'] },
      { slug: 'kontakt', title: { sq: 'Kontakt', en: 'Contact' }, blocks: ['contact'] },
    ],
  });
}

/** Asset ids a document references; only these are served publicly once published. */
export function referencedAssets(doc: SiteDoc): string[] {
  return [...new Set([doc.settings.logoAssetId, ...doc.staff.map((s) => s.photoAssetId), ...doc.news.map((n) => n.imageAssetId), ...doc.gallery.map((g) => g.assetId)].filter((x): x is string => !!x))];
}

export interface PublicCourse { programId: string; programName: string; groups: { id: string; name: string; campusName: string; feeCents: number; seatsLeft: number; startsOn: string | null; slots: GroupSlot[] }[] }
export interface PublicStaff { teacherId: string; name: string; role: { sq: string; en: string }; bio: { sq: string; en: string }; photoAssetId: string | null }
export interface PublicSite {
  slug: string; schoolName: string; version: number; publishedAt: string; preview: boolean;
  settings: SiteDoc['settings']; nav: { slug: string; title: { sq: string; en: string } }[];
  enrollUrl: string | null; inquiryFormKey: string | null;
}
export interface PublicPage extends PublicSite {
  page: SiteDoc['pages'][number];
  courses?: PublicCourse[]; staff?: PublicStaff[]; news?: SiteDoc['news']; gallery?: SiteDoc['gallery'];
  programs?: { id: string; name: string }[];
}
