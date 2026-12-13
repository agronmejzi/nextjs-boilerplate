"use client";

import { useEffect, useState } from "react";
import type { MessageKey } from "@edu/shared";
import { useApi, useSession } from "@/lib/session";
import { Badge, Card, Empty, ErrorBox, Loading, useFormat } from "@/components/ui";

interface Occ {
  id: string; localDate: string; startsAt: string; endsAt: string; plannedBreakMinutes: number; status: string; cancelReason: string | null;
  groupName: string; roomName: string; teacherName: string; campusName: string; rescheduled: boolean; sessionState: string | null;
  startedLateMinutes: number | null; notStartedYet: boolean;
}
interface StudentInfo {
  current: Occ | null; next: (Occ & { startsInSeconds: number }) | null; upcoming: Occ[];
  calendar: { id: string; kind: string; title: string; startsOn: string; endsOn: string }[];
  attendanceLast30Days: { present: number; late: number; absent: number };
  certificates: { id: string; serial: string; title: string; issuedOn: string; expiresOn: string | null; status: string }[];
}

const CERT_TONE: Record<string, "green" | "red" | "slate" | "amber"> = { valid: "green", revoked: "red", superseded: "slate", expired: "amber" };

function Countdown({ seconds }: { seconds: number }) {
  const [left, setLeft] = useState(seconds);
  useEffect(() => { setLeft(seconds); const h = setInterval(() => setLeft((s) => Math.max(0, s - 1)), 1000); return () => clearInterval(h); }, [seconds]);
  const d = Math.floor(left / 86400), h = Math.floor((left % 86400) / 3600), m = Math.floor((left % 3600) / 60);
  return <span className="tabular-nums">{d > 0 ? `${d}d ` : ""}{h}h {String(m).padStart(2, "0")}m</span>;
}

function LessonLine({ o }: { o: Occ }) {
  const { t } = useSession();
  const fmt = useFormat();
  return (
    <div className="flex flex-col gap-1">
      <div className="font-semibold">{o.groupName}</div>
      <div className="text-sm text-slate-700">{fmt.dateTime(o.startsAt)}–{fmt.time(o.endsAt)} · {o.roomName} · {o.teacherName}</div>
      <div className="flex flex-wrap gap-1">
        {o.plannedBreakMinutes > 0 && <Badge>{t("info.break").replace("{m}", String(o.plannedBreakMinutes))}</Badge>}
        {o.notStartedYet && <Badge tone="amber">{t("info.notStarted")}</Badge>}
        {o.startedLateMinutes !== null && o.startedLateMinutes > 0 && <Badge tone="amber">{t("info.startedLate").replace("{m}", String(o.startedLateMinutes))}</Badge>}
        {o.rescheduled && <Badge tone="amber">{t("info.rescheduled")}</Badge>}
      </div>
    </div>
  );
}

export function StudentInfoCenter({ studentId }: { studentId: string }) {
  const { t } = useSession();
  const fmt = useFormat();
  const info = useApi<StudentInfo>(`/v1/students/${studentId}/info-center`);
  useEffect(() => { const h = setInterval(info.reload, 60000); return () => clearInterval(h); }, [studentId]); // eslint-disable-line react-hooks/exhaustive-deps
  if (info.loading && !info.data) return <Loading />;
  if (info.error) return <ErrorBox message={info.error} onRetry={info.reload} />;
  if (!info.data) return null;
  const d = info.data;
  const later = d.upcoming.filter((o) => o.id !== d.current?.id && o.id !== d.next?.id).slice(0, 6);
  return (
    <Card title={t("info.title")}>
      <div className="flex flex-col gap-3">
        {d.current && (
          <section className="rounded-md border border-green-300 bg-green-50 p-3">
            <h3 className="mb-1 text-xs font-semibold uppercase text-green-900">{t("info.now")}</h3>
            <LessonLine o={d.current} />
          </section>
        )}
        {d.next && (
          <section className="rounded-md border border-blue-200 bg-blue-50 p-3">
            <h3 className="mb-1 text-xs font-semibold uppercase text-blue-900">{t("info.next")} · {t("info.startsIn")} <Countdown seconds={d.next.startsInSeconds} /></h3>
            <LessonLine o={d.next} />
          </section>
        )}
        {!d.current && !d.next && <Empty />}
        {later.length > 0 && (
          <section>
            <h3 className="mb-1 text-sm font-semibold text-slate-700">{t("info.upcoming")}</h3>
            <ul className="flex flex-col gap-1 text-sm">
              {later.map((o) => (
                <li key={o.id} className={o.status === "cancelled" ? "text-slate-500 line-through" : ""}>
                  {fmt.dateTime(o.startsAt)} · {o.groupName}{o.status === "cancelled" ? ` (${t("info.cancelled")}${o.cancelReason ? `: ${o.cancelReason}` : ""})` : ""}
                </li>
              ))}
            </ul>
          </section>
        )}
        {d.calendar.length > 0 && (
          <section>
            <h3 className="mb-1 text-sm font-semibold text-slate-700">{t("info.calendar")}</h3>
            <ul className="text-sm">{d.calendar.map((c) => <li key={c.id}>{fmt.date(c.startsOn)}{c.endsOn !== c.startsOn ? ` – ${fmt.date(c.endsOn)}` : ""}: {c.title}</li>)}</ul>
          </section>
        )}
        <p className="text-sm text-slate-700">
          {t("info.attendance30")}: {d.attendanceLast30Days.present} {t("detail.present")} · {d.attendanceLast30Days.late} {t("detail.late")} · {d.attendanceLast30Days.absent} {t("detail.absent")}
        </p>
        <section>
          <h3 className="mb-1 text-sm font-semibold text-slate-700">{t("info.certificates")}</h3>
          {d.certificates.length === 0 ? <p className="text-xs text-slate-500">{t("info.noCertificates")}</p> : (
            <ul className="flex flex-col gap-1 text-sm">
              {d.certificates.map((c) => (
                <li key={c.id} className="flex flex-wrap items-center gap-2">
                  <span>{c.title}</span><span className="font-mono text-xs text-slate-600">{c.serial}</span>
                  <span className="text-slate-600">{fmt.date(c.issuedOn)}{c.expiresOn ? ` – ${fmt.date(c.expiresOn)}` : ""}</span>
                  <Badge tone={CERT_TONE[c.status] ?? "slate"}>{t(`cert.st.${c.status}` as MessageKey)}</Badge>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>
    </Card>
  );
}

interface Report {
  date: string;
  campus: { entry: { at: string; source: string } | null; exit: { at: string; source: string } | null; entryStatus: string; exitStatus: string };
  lessons: (Occ & { attendance: string })[];
  counts: Record<string, number>;
  tomorrow: { date: string; lessons: Occ[]; calendar: { kind: string; title: string }[] };
  grades: { items: { title: string; kind: string; groupName: string; score: number | null; excused: boolean; corrected: boolean; maxValue: number }[] };
  homework: { items: { id: string; title: string; kind: string; groupName: string; dueAt: string | null; scheduledAt: string | null; assignedToday: boolean; submitted: boolean }[] };
}

const ATT_TONE: Record<string, "green" | "amber" | "red" | "slate"> = { present: "green", late: "amber", absent: "red", unconfirmed: "amber", cancelled: "slate", upcoming: "slate" };

export function DailyReport({ studentId, date }: { studentId: string; date: string }) {
  const { t, locale } = useSession();
  const fmt = useFormat();
  const r = useApi<Report>(`/v1/students/${studentId}/daily-report?date=${date}`);
  if (r.loading && !r.data) return <Loading />;
  if (r.error) return <ErrorBox message={r.error} onRetry={r.reload} />;
  if (!r.data) return null;
  const d = r.data;
  const gate = (label: string, e: { at: string; source: string } | null, status: string) => (
    <div className="flex flex-wrap items-center gap-2 text-sm">
      <span className="font-medium">{label}:</span>
      {e ? <><span className="tabular-nums">{fmt.time(e.at)}</span><Badge tone="green">{t(`kind.${e.source}` as MessageKey)}</Badge></>
        : <Badge tone="amber" >{t("report.unconfirmed")}</Badge>}
      {status === "unconfirmed" && <span className="text-xs text-slate-600">{t("report.unconfirmedHint")}</span>}
    </div>
  );
  return (
    <div className="flex flex-col gap-3">
      {gate(t("report.entry"), d.campus.entry, d.campus.entryStatus)}
      {gate(t("report.exit"), d.campus.exit, d.campus.exitStatus)}
      <section>
        <h3 className="mb-1 text-sm font-semibold text-slate-700">{t("report.lessons")}</h3>
        {d.lessons.length === 0 ? <Empty /> : (
          <ul className="flex flex-col gap-1 text-sm">
            {d.lessons.map((l) => (
              <li key={l.id} className="flex flex-wrap items-center gap-2">
                <span className="tabular-nums">{fmt.time(l.startsAt)}</span><span>{l.groupName}</span>
                <Badge tone={ATT_TONE[l.attendance] ?? "slate"}>{t(`att.${l.attendance}` as MessageKey)}</Badge>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className="mb-1 text-sm font-semibold text-slate-700">{t("report.grades")}</h3>
        {d.grades.items.length === 0 ? <p className="text-sm text-slate-600">{t("report.gradesNone")}</p> : (
          <ul className="text-sm">{d.grades.items.map((g, i) => (
            <li key={i}>{g.groupName} · {g.title}: <strong>{g.excused ? t("learn.excused") : String(g.score).replace(".", locale === "en" ? "." : ",")}</strong>{g.corrected ? ` (${t("my.corrected")})` : ""}</li>
          ))}</ul>
        )}
      </section>
      <section>
        <h3 className="mb-1 text-sm font-semibold text-slate-700">{t("report.homework")}</h3>
        {d.homework.items.length === 0 ? <p className="text-sm text-slate-600">{t("report.homeworkNone")}</p> : (
          <ul className="text-sm">{d.homework.items.map((h) => (
            <li key={h.id} className="flex flex-wrap items-center gap-2">
              <span>{h.groupName} · {h.title}</span>
              {h.assignedToday && <Badge tone="blue">{t("report.newToday")}</Badge>}
              {!h.assignedToday && <Badge tone="amber">{t("report.dueTomorrow")}</Badge>}
              {h.submitted && <Badge tone="green">{t("my.status.submitted")}</Badge>}
            </li>
          ))}</ul>
        )}
      </section>
      <section>
        <h3 className="mb-1 text-sm font-semibold text-slate-700">{t("report.tomorrow")} ({fmt.date(d.tomorrow.date)})</h3>
        {d.tomorrow.calendar.map((c) => <p key={c.title} className="text-sm font-medium text-amber-900">{c.title}</p>)}
        {d.tomorrow.lessons.length === 0 ? <p className="text-sm text-slate-600">{t("report.nothingTomorrow")}</p> : (
          <ul className="text-sm">{d.tomorrow.lessons.map((o) => <li key={o.id}>{fmt.time(o.startsAt)}–{fmt.time(o.endsAt)} · {o.groupName} · {o.roomName}{o.status === "cancelled" ? ` (${t("info.cancelled")})` : ""}</li>)}</ul>
        )}
      </section>
    </div>
  );
}
