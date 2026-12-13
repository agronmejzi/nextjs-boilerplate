"use client";

import { useState } from "react";
import type { MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Loading, PageTitle, useFormat } from "@/components/ui";

interface Pending {
  id: string; child: string; title: string; kind: string; description: string; location: string; paid: boolean; hoursPerWeek: number | null;
  employerName: string; sector: string; employerVerifiedAt: string; coverNote: string; sharedCredentials: number; createdAt: string;
}

/** Requirement 45, guardian side: a minor's application reaches the employer only after this consent. */
export default function CareerConsentsPage() {
  const { t } = useSession();
  const f = useFormat();
  const d = useApi<Pending[]>("/v1/careers/consents");
  const [error, setError] = useState<string | null>(null);
  async function decide(id: string, decision: "approve" | "decline") {
    setError(null);
    try { await api(`/v1/careers/consents/${id}`, { body: { decision } }); d.reload(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("car.consentSub")}>{t("car.consentTitle")}</PageTitle>
      {d.loading && !d.data && <Loading />}
      {(d.error || error) && <ErrorBox message={(d.error ?? error)!} onRetry={d.reload} />}
      {d.data && !d.data.length && <Empty>{t("car.noConsents")}</Empty>}
      {d.data?.map((a) => (
        <Card key={a.id} title={<span className="flex items-center gap-2">{a.child} · {a.title} <Badge tone="purple">{t(`car.kind.${a.kind}` as MessageKey)}</Badge></span>}>
          <dl className="grid gap-2 text-sm sm:grid-cols-2">
            <div><dt className="text-slate-600">{t("car.employer")}</dt><dd>{a.employerName} ({a.sector}) · {t("car.verifiedOn")} {f.date(a.employerVerifiedAt)}</dd></div>
            <div><dt className="text-slate-600">{t("car.location")}</dt><dd>{a.location}{a.hoursPerWeek ? ` · ${a.hoursPerWeek} ${t("car.hoursWeek")}` : ""} · {a.paid ? t("car.paid") : t("car.unpaid")}</dd></div>
            <div className="sm:col-span-2"><dt className="text-slate-600">{t("car.description")}</dt><dd>{a.description}</dd></div>
            {a.coverNote && <div className="sm:col-span-2"><dt className="text-slate-600">{t("car.coverNote")}</dt><dd>{a.coverNote}</dd></div>}
            <div className="sm:col-span-2"><dt className="text-slate-600">{t("car.willShare")}</dt><dd>{t("car.willShareText")} {a.sharedCredentials ? `${t("car.plusCredentials")} ${a.sharedCredentials}` : ""}</dd></div>
          </dl>
          <div className="mt-3 flex gap-2">
            <Button onClick={() => decide(a.id, "approve")}>{t("car.approve")}</Button>
            <Button variant="secondary" onClick={() => decide(a.id, "decline")}>{t("car.decline")}</Button>
          </div>
        </Card>
      ))}
    </div>
  );
}
