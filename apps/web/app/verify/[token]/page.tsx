"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import type { MessageKey, PublicCertificate } from "@edu/shared";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { LocaleSwitch } from "@/components/shell";
import { useFormat } from "@/components/ui";

/** Public certificate verification (requirement 39): opened from the QR code; shows only the minimum. */
export default function VerifyPage() {
  const { t } = useSession();
  const f = useFormat();
  const { token } = useParams<{ token: string }>();
  const [c, setC] = useState<PublicCertificate | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    api<PublicCertificate>(`/v1/public/certificates/${encodeURIComponent(token)}`).then(setC).catch(() => setMissing(true));
  }, [token]);
  const tone = c?.valid ? "border-green-400 bg-green-50" : "border-red-400 bg-red-50";
  return (
    <main className="mx-auto flex min-h-screen max-w-xl flex-col gap-4 p-6">
      <div className="flex justify-end"><LocaleSwitch /></div>
      <h1 className="text-2xl font-semibold">{t("cert.verifyTitle")}</h1>
      {missing && <div role="alert" className="rounded-md border border-red-400 bg-red-50 p-4">{t("cert.notFound")}</div>}
      {c && (
        <div role="status" className={`rounded-md border-2 p-4 ${tone}`}>
          <div className="text-xl font-bold">{t(`cert.public.${c.status}` as MessageKey)}</div>
          <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
            <dt className="text-slate-600">{t("cert.holder")}</dt><dd className="font-medium">{c.holder}</dd>
            <dt className="text-slate-600">{t("cert.titleLabel")}</dt><dd>{c.title}</dd>
            <dt className="text-slate-600">{t("cert.school")}</dt><dd>{c.school}</dd>
            <dt className="text-slate-600">{t("cert.serial")}</dt><dd className="font-mono">{c.serial}</dd>
            <dt className="text-slate-600">{t("cert.issued")}</dt><dd>{f.date(c.issuedOn)}</dd>
            {c.expiresOn && <><dt className="text-slate-600">{t("cert.expires")}</dt><dd>{f.date(c.expiresOn)}</dd></>}
          </dl>
        </div>
      )}
      <p className="text-xs text-slate-600">{t("cert.verifyNote")}</p>
    </main>
  );
}
