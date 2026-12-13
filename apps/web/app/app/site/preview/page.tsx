"use client";

import { useEffect, useState } from "react";
import { referencedAssets, type PublicPage } from "@edu/shared";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { ErrorBox, Loading } from "@/components/ui";
import { SiteView } from "@/components/site-view";
import { useAssetUrls } from "@/components/site-editor-assets";

/** Draft preview with the public renderer (requirement 47). Only school staff with site.manage can open it. */
export default function SitePreviewPage() {
  const { can } = useSession();
  const [page, setPage] = useState("home");
  const [locale, setLocale] = useState<"sq" | "en">("sq");
  const [data, setData] = useState<PublicPage | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    setPage(q.get("page") ?? "home");
    if (q.get("lang") === "en") setLocale("en");
  }, []);
  useEffect(() => { api<PublicPage>(`/v1/site/preview/${page}`).then(setData, (e) => setError((e as Error).message)); }, [page]);
  const ids = data ? referencedAssets({ settings: data.settings, pages: [], staff: (data.staff ?? []).map((s) => ({ ...s })) as never, news: data.news ?? [], gallery: data.gallery ?? [] }) : [];
  const assetUrl = useAssetUrls(ids);
  if (!can("site.manage")) return <ErrorBox message="403" />;
  if (error) return <ErrorBox message={error} />;
  if (!data) return <Loading />;
  return (
    <div className="-mx-4 overflow-hidden rounded-lg border border-slate-300">
      <SiteView data={data} locale={locale} assetUrl={assetUrl}
        hrefFor={(slug) => `/app/site/preview?page=${slug}&lang=${locale}`} langHref={`/app/site/preview?page=${page}&lang=${locale === "en" ? "sq" : "en"}`} />
    </div>
  );
}
