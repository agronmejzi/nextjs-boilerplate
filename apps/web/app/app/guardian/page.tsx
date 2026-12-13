"use client";

import { useEffect, useState } from "react";
import type { MessageKey, StudentSummary, TimelineEvent } from "@edu/shared";
import { useApi, useSession } from "@/lib/session";
import { MyCertificates } from "@/components/certificates";
import { Badge, Card, Empty, ErrorBox, Input, Loading, PageTitle, useFormat } from "@/components/ui";
import { AnnouncementList } from "@/components/announcements";
import { DailyReport, StudentInfoCenter } from "@/components/infocenter";
import { LearningRecord } from "@/components/learning";

export default function GuardianPage() {
  const { t } = useSession();
  const kids = useApi<(StudentSummary & { relationship: string })[]>("/v1/guardian/children");
  const [childId, setChildId] = useState<string | null>(null);
  const [reportDate, setReportDate] = useState<string>(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date()));
  // Links from the daily report notification: /app/guardian?child=<id>&report=<date>
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    if (q.get("child")) setChildId(q.get("child"));
    if (q.get("report") && /^\d{4}-\d{2}-\d{2}$/.test(q.get("report")!)) setReportDate(q.get("report")!);
  }, []);
  useEffect(() => { if (!childId && kids.data?.[0]) setChildId(kids.data[0].id); }, [kids.data, childId]);
  const child = kids.data?.find((k) => k.id === childId);
  return (
    <div>
      <PageTitle>{t("guardian.title")}</PageTitle>
      {kids.loading && <Loading />}
      {kids.error && <ErrorBox message={kids.error} onRetry={kids.reload} />}
      {kids.data && kids.data.length === 0 && <Empty>{t("guardian.noChildren")}</Empty>}
      {kids.data && kids.data.length > 0 && (
        <div role="tablist" aria-label={t("guardian.title")} className="mb-4 flex gap-2">
          {kids.data.map((k) => (
            <button key={k.id} role="tab" aria-selected={k.id === childId} onClick={() => setChildId(k.id)}
              className={`rounded-full px-4 py-2 text-sm font-semibold ${k.id === childId ? "bg-blue-700 text-white" : "bg-white text-slate-800 border border-slate-300"}`}>
              {k.firstName}
            </button>
          ))}
        </div>
      )}
      {child && (
        <div className="grid gap-4 lg:grid-cols-2">
          <div className="flex flex-col gap-4">
            <StudentInfoCenter studentId={child.id} />
            <Card title={t("report.title")} actions={<Input type="date" aria-label={t("campus.date")} value={reportDate} onChange={(e) => setReportDate(e.target.value)} />}>
              <DailyReport studentId={child.id} date={reportDate} />
            </Card>
            <AnnouncementList />
          </div>
          <div className="flex flex-col gap-4">
            <Timeline studentId={child.id} name={`${child.firstName} ${child.lastName}`} />
            <LearningRecord key={child.id} studentId={child.id} canSubmit={false} />
          </div>
        </div>
      )}
    </div>
  );
}

function Timeline({ studentId, name }: { studentId: string; name: string }) {
  const { t } = useSession();
  const fmt = useFormat();
  const tl = useApi<TimelineEvent[]>(`/v1/students/${studentId}/timeline`);
  useEffect(() => { const h = setInterval(tl.reload, 20000); return () => clearInterval(h); }, [studentId]); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <Card title={<span className="text-lg">{name}</span>}>
      <MyCertificates studentId={studentId} />
      <h3 className="mb-2 mt-3 text-sm font-semibold text-slate-700">{t("guardian.timeline")}</h3>
      {tl.loading && !tl.data && <Loading />}
      {tl.error && <ErrorBox message={tl.error} onRetry={tl.reload} />}
      {tl.data && tl.data.length === 0 && <Empty />}
      <ol className="flex flex-col gap-2">
        {tl.data?.map((e) => (
          <li key={e.id} className="rounded-md border border-slate-200 p-3">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-semibold">{t(`tl.${e.type}` as MessageKey)}</span>
              <time dateTime={e.occurredAt} className="text-base font-bold tabular-nums">{fmt.dateTime(e.occurredAt)}</time>
            </div>
            <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-slate-700">
              <span>{e.groupName}{e.roomName ? ` · ${e.roomName}` : ""}</span>
              {e.verification === "verified_teacher" ? <Badge tone="green">{t("guardian.verified")}</Badge> : <Badge>{t("guardian.classOnly")}</Badge>}
            </div>
          </li>
        ))}
      </ol>
    </Card>
  );
}
