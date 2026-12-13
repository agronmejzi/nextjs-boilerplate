/** Sitemap for a published school site (requirement 47); empty when the school turned indexing off. */
const API = process.env.API_URL ?? process.env.NEXT_PUBLIC_API_URL ?? "http://localhost:4000";

export async function GET(req: Request, { params }: { params: Promise<{ ref: string }> }) {
  const ref = decodeURIComponent((await params).ref);
  const res = await fetch(`${API}/v1/public/sites/${encodeURIComponent(ref)}/sitemap`, { next: { revalidate: 300 } });
  if (!res.ok) return new Response("Not found", { status: 404 });
  const s = (await res.json()) as { allowIndexing: boolean; lastModified: string; pages: string[] };
  const origin = new URL(req.url).origin;
  const base = ref.startsWith("~") ? origin : `${origin}/s/${ref}`;
  const urls = s.allowIndexing ? s.pages.map((p) => `<url><loc>${base}/${p === "home" ? "" : p}</loc><lastmod>${s.lastModified.slice(0, 10)}</lastmod></url>`).join("") : "";
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls}</urlset>`, { headers: { "content-type": "application/xml" } });
}
