"use client";

import { useState } from "react";
import type { MessageKey } from "@edu/shared";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Loading, PageTitle, useFormat } from "@/components/ui";
import { AnnouncementList } from "@/components/announcements";

interface Occ {
  id: string; localDate: string; startsAt: string; endsAt: string; plannedBreakMinutes: number; status: string; cancelReason: string | null;
  groupName: string; roomName: string; campusName: string; rescheduled: boolean; sessionState: string | null;
}
interface TeacherInfo {
  from: string; to: string; schedule: Occ[]; nonWorkingDays: { id: string; title: string; startsOn: string; endsOn: string }[];
  recentChanges: { kind: string; reason: string | null; at: string; groupName: string }[];
  totals: { classes: number; cancelled: number; plannedMinutes: number };
  leave: { id: string; number: string; typeSq: string; typeEn: string; startDate: string; endDate: string; status: string }[];
  substitutions: { id: string; status: string; role: "given" | "covering"; startsAt: string; groupName: string; originalTeacher: string; substituteTeacher: string | null }[];
}

function range(kind: "week" | "month", offset: number) {
  const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date());
  const d = new Date(`${today}T00:00:00Z`);
  if (kind === "week") {
    const dow = (d.getUTCDay() + 6) % 7;
    d.setUTCDate(d.getUTCDate() - dow + offset * 7);
    const end = new Date(d); end.setUTCDate(end.getUTCDate() + 6);
    return { from: d.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
  }
  const start = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset, 1));
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + offset + 1, 0));
  return { from: start.toISOString().slice(0, 10), to: end.toISOString().slice(0, 10) };
}

export default function TeacherInfoPage() {
  const { t, locale } = useSession();
  const fmt = useFormat();
  const [kind, setKind] = useState<"week" | "month">("week");
  const [offset, setOffset] = useState(0);
  const r = range(kind, offset);
  const info = useApi<TeacherInfo>(`/v1/teacher/info-center?from=${r.from}&to=${r.to}`);
  const byDay = new Map<string, Occ[]>();
  for (const o of info.data?.schedule ?? []) byDay.set(o.localDate, [...(byDay.get(o.localDate) ?? []), o]);
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={`${fmt.date(r.from)} – ${fmt.date(r.to)}`}>{t("info.title")}</PageTitle>
      <div className="flex flex-wrap gap-2">
        <Button variant={kind === "week" ? "primary" : "secondary"} onClick={() => { setKind("week"); setOffset(0); }}>{t("tinfo.week")}</Button>
        <Button variant={kind === "month" ? "primary" : "secondary"} onClick={() => { setKind("month"); setOffset(0); }}>{t("tinfo.month")}</Button>
        <Button variant="secondary" aria-label="‹" onClick={() => setOffset(offset - 1)}>‹</Button>
        <Button variant="secondary" aria-label="›" onClick={() => setOffset(offset + 1)}>›</Button>
      </div>
      {info.loading && !info.data && <Loading />}
      {info.error && <ErrorBox message={info.error} onRetry={info.reload} />}
      {info.data && (
        <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
          <Card title={`${t("tinfo.classes")}: ${info.data.totals.classes} · ${t("tinfo.planned")}: ${fmt.minutes(info.data.totals.plannedMinutes)}`}>
            {byDay.size === 0 && <Empty />}
            <ul className="flex flex-col gap-3">
              {[...byDay.entries()].map(([day, list]) => (
                <li key={day}>
                  <h3 className="mb-1 text-sm font-semibold text-slate-700">{fmt.date(day)}</h3>
                  <ul className="flex flex-col gap-1">
                    {list.map((o) => (
                      <li key={o.id} className={`flex flex-wrap items-center gap-2 rounded border p-2 text-sm ${o.status === "cancelled" ? "border-slate-200 text-slate-500" : "border-slate-200"}`}>
                        <span className="tabular-nums font-medium">{fmt.time(o.startsAt)}–{fmt.time(o.endsAt)}</span>
                        <span>{o.groupName}</span>
                        <span className="text-slate-600">{o.roomName} · {o.campusName}</span>
                        {o.plannedBreakMinutes > 0 && <Badge>{t("info.break").replace("{m}", String(o.plannedBreakMinutes))}</Badge>}
                        {o.status === "cancelled" && <Badge tone="red">{t("info.cancelled")}{o.cancelReason ? `: ${o.cancelReason}` : ""}</Badge>}
                        {o.rescheduled && <Badge tone="amber">{t("info.rescheduled")}</Badge>}
                        {o.sessionState && <Badge tone="green">{t(`state.${o.sessionState}` as MessageKey)}</Badge>}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          </Card>
          <div className="flex flex-col gap-4">
            <AnnouncementList />
            <Card title={t("tinfo.leave")}>
              {info.data.leave.length === 0 ? <Empty /> : (
                <ul className="flex flex-col gap-1 text-sm">{info.data.leave.map((l) => (
                  <li key={l.id} className="flex flex-wrap items-center gap-2">
                    <span>{locale === "en" ? l.typeEn : l.typeSq}: {fmt.date(l.startDate)}{l.endDate !== l.startDate ? ` – ${fmt.date(l.endDate)}` : ""}</span>
                    <Badge tone={l.status === "approved" ? "green" : l.status === "declined" || l.status === "cancelled" ? "slate" : "amber"}>{t(`leave.status.${l.status}` as MessageKey)}</Badge>
                  </li>
                ))}</ul>
              )}
            </Card>
            <Card title={t("tinfo.subs")}>
              {info.data.substitutions.length === 0 ? <Empty /> : (
                <ul className="flex flex-col gap-1 text-sm">{info.data.substitutions.map((x) => (
                  <li key={x.id} className="flex flex-wrap items-center gap-2">
                    <span className="tabular-nums">{fmt.dateTime(x.startsAt)}</span><span>{x.groupName}</span>
                    <span className="text-slate-600">{x.role === "given" ? `${t("tinfo.subGiven")}: ${x.substituteTeacher ?? t("tinfo.subNone")}` : `${t("tinfo.subCovering")}: ${x.originalTeacher}`}</span>
                    <Badge tone={x.status === "confirmed" ? "green" : x.status === "uncovered" ? "red" : "amber"}>{t(`sub.status.${x.status}` as MessageKey)}</Badge>
                  </li>
                ))}</ul>
              )}
            </Card>
            <Card title={t("tinfo.nonWorking")}>
              {info.data.nonWorkingDays.length === 0 ? <Empty /> : (
                <ul className="text-sm">{info.data.nonWorkingDays.map((d) => <li key={d.id}>{fmt.date(d.startsOn)}{d.endsOn !== d.startsOn ? ` – ${fmt.date(d.endsOn)}` : ""}: {d.title}</li>)}</ul>
              )}
            </Card>
            <Card title={t("tinfo.changes")}>
              {info.data.recentChanges.length === 0 ? <Empty /> : (
                <ul className="text-sm">{info.data.recentChanges.map((c, i) => <li key={i}>{c.groupName}: {t(c.kind === "cancelled" ? "info.cancelled" : "info.rescheduled")}{c.reason ? ` (${c.reason})` : ""}</li>)}</ul>
              )}
            </Card>
          </div>
        </div>
      )}
    </div>
  );
}
