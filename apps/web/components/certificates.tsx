"use client";

import { useState } from "react";
import type { CertificateRow, MessageKey } from "@edu/shared";
import { download } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, ErrorBox, useFormat } from "@/components/ui";

export function certStatus(c: Pick<CertificateRow, "status" | "expired">): { key: MessageKey; tone: "green" | "red" | "slate" | "amber" } {
  if (c.status === "revoked") return { key: "cert.st.revoked", tone: "red" };
  if (c.status === "superseded") return { key: "cert.st.superseded", tone: "slate" };
  if (c.expired) return { key: "cert.st.expired", tone: "amber" };
  return { key: "cert.st.valid", tone: "green" };
}

/** Certificates of one student, for the student and their guardians (requirement 39). */
export function MyCertificates({ studentId }: { studentId: string }) {
  const { t } = useSession();
  const f = useFormat();
  const list = useApi<CertificateRow[]>(`/v1/students/${studentId}/certificates`);
  const [error, setError] = useState<string | null>(null);
  if (!list.data?.length) return null;
  return (
    <section aria-label={t("cert.mine")} className="mt-3">
      <h3 className="mb-2 text-sm font-semibold text-slate-700">{t("cert.mine")}</h3>
      {error && <ErrorBox message={error} />}
      <ul className="flex flex-col gap-2 text-sm">
        {list.data.map((c) => {
          const st = certStatus(c);
          return (
            <li key={c.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 p-2">
              <span><span className="font-medium">{c.title}</span> · {c.programName ?? ""} · {f.date(c.issuedOn)} · {c.serial} <Badge tone={st.tone}>{t(st.key)}</Badge></span>
              <Button variant="secondary" onClick={() => void download(`/v1/certificates/${c.id}/pdf`, `${c.serial}.pdf`).catch((e: Error) => setError(e.message))}>{t("cert.pdf")}</Button>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
