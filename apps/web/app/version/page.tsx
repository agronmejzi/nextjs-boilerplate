"use client";

import { useEffect, useState } from "react";
import { RELEASE } from "@edu/shared";
import { API_URL } from "@/lib/api";

/**
 * Staging check (docs/STAGING.md): shows the web build's commit beside the API's /version and says whether both run
 * the same revision. Public and read-only; it shows only commit ids, branch, release label and the newest migration.
 */
type ApiVersion = { release: string; revision: string; branch: string | null; environment: string; latestMigration: string | null };

const WEB = {
  release: RELEASE,
  revision: process.env.NEXT_PUBLIC_BUILD_SHA ?? "local",
  branch: process.env.NEXT_PUBLIC_BUILD_BRANCH ?? "",
};

export default function VersionPage() {
  const [api, setApi] = useState<ApiVersion | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    fetch(`${API_URL}/version`, { cache: "no-store" })
      .then(async (r) => (r.ok ? setApi(await r.json()) : setError(r.status === 404 ? "API-ja nuk ka /version: është version më i vjetër se V2.1." : `HTTP ${r.status}`)))
      .catch(() => setError("API-ja nuk u arrit. Në planin falas mund të duhet rreth një minutë që të zgjohet; rifreskoni faqen."));
  }, []);
  // same: one commit; release: different commits of the same release (Vercel skips a web build when a push changes
  // only the API, and the other way round); other: different releases.
  const verdict = !api ? null : api.revision === WEB.revision ? "same" : api.release === WEB.release ? "release" : "other";
  const short = (s: string) => (/^[0-9a-f]{40}$/.test(s) ? s.slice(0, 7) : s);
  return (
    <main className="mx-auto max-w-2xl p-8">
      <h1 className="mb-1 text-2xl font-semibold">Versioni</h1>
      <p className="mb-6 text-sm text-slate-600">Kontrollon nëse web-i dhe API-ja punojnë me të njëjtin revision.</p>
      <table className="w-full text-sm" aria-label="Versionet">
        <thead><tr className="border-b text-left text-slate-500"><th className="py-2"></th><th>Web</th><th>API</th></tr></thead>
        <tbody>
          <tr className="border-b"><th className="py-2 text-left font-medium">Release</th><td>{WEB.release}</td><td>{api?.release ?? "–"}</td></tr>
          <tr className="border-b"><th className="py-2 text-left font-medium">Commit</th><td data-testid="web-revision" title={WEB.revision}>{short(WEB.revision)}</td><td data-testid="api-revision" title={api?.revision}>{api ? short(api.revision) : "–"}</td></tr>
          <tr className="border-b"><th className="py-2 text-left font-medium">Dega</th><td>{WEB.branch || "–"}</td><td>{api?.branch ?? "–"}</td></tr>
          <tr className="border-b"><th className="py-2 text-left font-medium">Mjedisi</th><td>–</td><td>{api?.environment ?? "–"}</td></tr>
          <tr className="border-b"><th className="py-2 text-left font-medium">Migrimi i fundit</th><td>–</td><td>{api?.latestMigration ?? "–"}</td></tr>
          <tr><th className="py-2 text-left font-medium">API</th><td colSpan={2} className="break-all">{API_URL}</td></tr>
        </tbody>
      </table>
      <p role="status" className={`mt-6 rounded p-4 ${error || verdict === "release" ? "bg-amber-50 text-amber-900" : verdict === null ? "bg-slate-50 text-slate-700" : verdict === "same" ? "bg-green-50 text-green-900" : "bg-red-50 text-red-900"}`}>
        {error ?? (verdict === null ? "Duke pyetur API-në…"
          : verdict === "same" ? "Web-i dhe API-ja janë në të njëjtin revision."
          : verdict === "release" ? `I njëjti release (${WEB.release}), por commit-e të ndryshme. Ndodh kur një push ndryshon vetëm njërën anë ose kur njëra anë është ende duke u ndërtuar; rifreskoni pas disa minutash.`
          : "Kujdes: web-i dhe API-ja janë në release të ndryshme.")}
      </p>
    </main>
  );
}
