/** Public school site (requirement 47), server-rendered for search engines. `ref` is the slug or `~domain`. */
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { pick, type PublicPage } from "@edu/shared";
import { SiteView } from "@/components/site-view";

const API = process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
const PUBLIC_API = process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";
type Params = { params: Promise<{ ref: string; page?: string[] }>; searchParams: Promise<{ lang?: string }> };

async function load(ref: string, page: string): Promise<PublicPage | null> {
  if (!/^[a-z0-9-]{1,40}$/.test(page)) return null;
  const res = await fetch(`${API}/v1/public/sites/${encodeURIComponent(ref)}/pages/${page}`, { cache: "no-store" });
  return res.ok ? res.json() : null;
}
const decode = (ref: string) => decodeURIComponent(ref);
const isDomain = (ref: string) => ref.startsWith("~");

export async function generateMetadata({ params, searchParams }: Params): Promise<Metadata> {
  const { ref, page } = await params;
  const { lang } = await searchParams;
  const data = await load(decode(ref), page?.[0] ?? "home");
  if (!data) return { title: "404" };
  const locale = lang === "en" ? "en" : data.settings.defaultLocale;
  const title = pick(data.page.seoTitle, locale) || `${pick(data.page.title, locale)} · ${pick(data.settings.seoTitle, locale) || data.schoolName}`;
  const description = pick(data.page.seoDescription, locale) || pick(data.settings.seoDescription, locale) || pick(data.settings.tagline, locale);
  return {
    title, description,
    robots: data.settings.allowIndexing ? { index: true, follow: true } : { index: false, follow: false },
    openGraph: { title, description, siteName: data.schoolName, locale: locale === "en" ? "en_GB" : "sq_AL", type: "website" },
    alternates: { languages: { sq: "?lang=sq", en: "?lang=en" } },
  };
}

export default async function SitePage({ params, searchParams }: Params) {
  const { ref: raw, page } = await params;
  const { lang } = await searchParams;
  const ref = decode(raw);
  const data = await load(ref, page?.[0] ?? "home");
  if (!data) notFound();
  const locale = lang === "en" ? "en" : lang === "sq" ? "sq" : data.settings.defaultLocale;
  // On a verified custom domain the paths are clean (/kurset); on the platform they live under /s/<slug>.
  const base = isDomain(ref) ? "" : `/s/${ref}`;
  const q = lang ? `?lang=${locale}` : "";
  return (
    <SiteView data={data} locale={locale}
      assetUrl={(id) => `${PUBLIC_API}/v1/public/sites/${encodeURIComponent(ref)}/assets/${id}`}
      hrefFor={(slug) => `${base}/${slug === "home" ? "" : slug}${q}` || "/"}
      langHref={`${base}/${data.page.slug === "home" ? "" : data.page.slug}?lang=${locale === "en" ? "sq" : "en"}`} />
  );
}
