"use client";

import { useState } from "react";
import type { MessageKey } from "@edu/shared";
import { api, download } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat, DateInput, TimeInput, MonthInput } from "@/components/ui";
import { DayFigures, EventList, ShiftStatus, type StaffDay } from "@/components/shift";
import { CaseList } from "@/components/hr-cases";

type Tab = "dashboard" | "attendance" | "overtime" | "reminders" | "cases" | "summary";

const localToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date());

export default function HrPage() {
  const { t, can } = useSession();
  const hr = can("hr.read");
  const tabs: Tab[] = hr ? ["dashboard", "attendance", "overtime", "reminders", "cases", "summary"] : ["reminders", "summary"];
  const [tab, setTab] = useState<Tab>(tabs[0]!);
  return (
    <div>
      <PageTitle sub={t("hr.sub")}>{t("hr.title")}</PageTitle>
      <div role="tablist" className="mb-4 flex flex-wrap gap-2">
        {tabs.map((x) => (
          <Button key={x} role="tab" aria-selected={tab === x} variant={tab === x ? "primary" : "secondary"} onClick={() => setTab(x)}>{t(`hr.tab.${x}` as MessageKey)}</Button>
        ))}
      </div>
      {tab === "dashboard" && <Dashboard />}
      {tab === "attendance" && <Attendance />}
      {tab === "overtime" && <Overtime />}
      {tab === "reminders" && <Reminders />}
      {tab === "cases" && <CaseList scope="all" title={t("hr.tab.cases")} />}
      {tab === "summary" && <Summary />}
    </div>
  );
}

interface DashboardData {
  date: string; totalStaff: number; headcount: Record<string, number>;
  people: { userId: string; fullName: string; department: string | null; bucket: string; teachingToday: boolean; lateMinutes: number }[];
  leaveByType: { code: string; name: string; nameEn: string; count: number }[];
  indicators: {
    late: { fullName: string; minutes: number }[]; earlyDeparture: { fullName: string; minutes: number }[];
    pendingLeaveRequests: { count: number; oldest: string | null };
    expiring: { fullName: string; kind: string; date: string }[];
    staffingGaps: { classesWithoutCover: number; first: string | null };
    overtimeAwaitingApproval: { count: number; minutes: number };
  };
}

const BUCKETS = ["present", "not_yet_in", "absent", "on_leave", "scheduled_off", "not_tracked"] as const;
const BUCKET_TONE: Record<string, string> = { present: "border-green-300 bg-green-50", absent: "border-red-300 bg-red-50", on_leave: "border-purple-300 bg-purple-50", not_yet_in: "border-blue-300 bg-blue-50" };

function Dashboard() {
  const { t, locale } = useSession();
  const fmt = useFormat();
  const [date, setDate] = useState(localToday());
  const d = useApi<DashboardData>(`/v1/hr/dashboard?date=${date}`);
  return (
    <div className="grid gap-4">
      <div className="flex items-end gap-2"><Field label={t("case.date")}><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field></div>
      {d.loading && !d.data && <Loading />}
      {d.error && <ErrorBox message={d.error} onRetry={d.reload} />}
      {d.data && (
        <>
          <Card title={t("hr.headcount")} actions={<span className="text-sm text-slate-600">{t("hr.headcountTotal").replace("{n}", String(d.data.totalStaff))}</span>}>
            <ul className="grid gap-2 sm:grid-cols-3 lg:grid-cols-6">
              {BUCKETS.map((b) => (
                <li key={b} className={`rounded-[10px] border p-3 ${BUCKET_TONE[b] ?? "border-line"}`}>
                  <div className="text-2xl font-bold">{d.data!.headcount[b] ?? 0}</div>
                  <div className="text-xs text-slate-700">{t(`hr.bucket.${b}` as MessageKey)}</div>
                </li>
              ))}
            </ul>
            <details className="mt-3 text-sm">
              <summary className="cursor-pointer text-blue-700">{t("nav.staff")}</summary>
              <ul className="mt-2 grid gap-1 sm:grid-cols-2">
                {d.data.people.map((p) => (
                  <li key={p.userId}>{p.fullName} · {t(`hr.bucket.${p.bucket}` as MessageKey)}{p.teachingToday ? ` · ${t("hr.teachingToday")}` : ""}</li>
                ))}
              </ul>
            </details>
          </Card>
          <Card title={t("hr.indicators")}>
            <div className="grid gap-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
              <Indicator title={t("hr.lateToday")} value={d.data.indicators.late.length}>
                {d.data.indicators.late.map((x) => <li key={x.fullName}>{x.fullName} · {fmt.minutes(x.minutes)}</li>)}
              </Indicator>
              <Indicator title={t("hr.earlyToday")} value={d.data.indicators.earlyDeparture.length}>
                {d.data.indicators.earlyDeparture.map((x) => <li key={x.fullName}>{x.fullName} · {fmt.minutes(x.minutes)}</li>)}
              </Indicator>
              <Indicator title={t("hr.pendingLeave")} value={d.data.indicators.pendingLeaveRequests.count} />
              <Indicator title={t("hr.expiring")} value={d.data.indicators.expiring.length}>
                {d.data.indicators.expiring.map((x, i) => <li key={i}>{x.fullName} · {t(`hr.kind.${x.kind}` as MessageKey)} · {fmt.date(x.date)}</li>)}
              </Indicator>
              <Indicator title={t("hr.gaps")} value={d.data.indicators.staffingGaps.classesWithoutCover} />
              <Indicator title={t("hr.overtimeWaiting")} value={d.data.indicators.overtimeAwaitingApproval.count}>
                {d.data.indicators.overtimeAwaitingApproval.minutes > 0 && <li>{fmt.minutes(d.data.indicators.overtimeAwaitingApproval.minutes)}</li>}
              </Indicator>
            </div>
          </Card>
          <Card title={t("hr.leaveByType")}>
            {d.data.leaveByType.length === 0 ? <Empty>{t("hr.none")}</Empty> : (
              <ul className="flex flex-wrap gap-2 text-sm">
                {d.data.leaveByType.map((l) => <li key={l.code}><Badge tone="purple">{locale === "en" ? l.nameEn : l.name}: {l.count}</Badge></li>)}
              </ul>
            )}
          </Card>
        </>
      )}
    </div>
  );
}

function Indicator({ title, value, children }: { title: string; value: number; children?: React.ReactNode }) {
  return (
    <div className="rounded-[10px] border border-line p-3">
      <div className="flex items-baseline justify-between gap-2"><span className="text-slate-700">{title}</span><span className={`text-xl font-bold ${value ? "text-amber-700" : ""}`}>{value}</span></div>
      {children && <ul className="mt-1 text-slate-700">{children}</ul>}
    </div>
  );
}

function Attendance() {
  const { t } = useSession();
  const fmt = useFormat();
  const [date, setDate] = useState(localToday());
  const [open, setOpen] = useState<string | null>(null);
  const board = useApi<{ rows: (StaffDay & { fullName: string })[] }>(`/v1/staff-attendance/day?date=${date}`);
  return (
    <div className="grid gap-4">
      <div className="flex items-end gap-2"><Field label={t("case.date")}><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field></div>
      <Card title={t("hr.tab.attendance")}>
        {board.loading && !board.data && <Loading />}
        {board.error && <ErrorBox message={board.error} onRetry={board.reload} />}
        {board.data && board.data.rows.length === 0 && <Empty />}
        {board.data && board.data.rows.length > 0 && (
          <Table head={[t("nav.staff"), "", t("shift.in"), t("shift.out"), t("shift.worked"), t("shift.late"), t("shift.overtime"), ""]}>
            {board.data.rows.map((r) => (
              <tr key={r.userId} className="align-top">
                <td className="px-2 py-1">{r.fullName}</td>
                <td className="px-2 py-1"><ShiftStatus status={r.status} /></td>
                <td className="px-2 py-1">{r.events.find((e) => e.kind === "check_in") ? fmt.time(r.events.find((e) => e.kind === "check_in")!.at) : "—"}</td>
                <td className="px-2 py-1">{[...r.events].reverse().find((e) => e.kind === "check_out") ? fmt.time([...r.events].reverse().find((e) => e.kind === "check_out")!.at) : "—"}</td>
                <td className="px-2 py-1">{fmt.minutes(r.shiftMinutes)}</td>
                <td className="px-2 py-1">{r.lateMinutes ? fmt.minutes(r.lateMinutes) : "—"}</td>
                <td className="px-2 py-1">{r.overtimeMinutes ? fmt.minutes(r.overtimeMinutes) : "—"}</td>
                <td className="px-2 py-1"><Button variant="ghost" aria-expanded={open === r.userId} onClick={() => setOpen(open === r.userId ? null : r.userId)}>{t("shift.events")}</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {open && board.data?.rows.find((r) => r.userId === open) && (
        <PersonDay day={board.data.rows.find((r) => r.userId === open)!} onChange={board.reload} />
      )}
    </div>
  );
}

function PersonDay({ day, onChange }: { day: StaffDay & { fullName: string }; onChange: () => void }) {
  const { t, me } = useSession();
  const fmt = useFormat();
  const [kind, setKind] = useState("check_out");
  const [time, setTime] = useState("16:00");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const self = me?.userId === day.userId;
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); setNote(""); onChange(); } catch (e) { setError((e as Error).message); }
  };
  // The local time is turned into an instant for the campus time zone (Europe/Belgrade) on the board's date.
  const occurredAt = () => {
    const guess = new Date(`${day.date}T${time}:00Z`);
    const local = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Belgrade", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(guess);
    const diff = (Number(local.slice(0, 2)) * 60 + Number(local.slice(3, 5))) - (Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)));
    return new Date(guess.getTime() - diff * 60_000).toISOString();
  };
  return (
    <Card title={`${day.fullName} · ${fmt.date(day.date)}`} actions={<ShiftStatus status={day.status} />}>
      <DayFigures d={day} />
      <h3 className="mt-3 text-sm font-semibold">{t("shift.events")}</h3>
      <EventList d={day} onVoid={self ? undefined : (id) => {
        const why = window.prompt(t("shift.voidNote"));
        if (why) void run(() => api(`/v1/shift-events/${id}/void`, { body: { note: why } }));
      }} />
      {!self && (
        <div className="mt-3 grid gap-2 rounded-[10px] border border-line p-3">
          <h4 className="text-sm font-semibold">{t("shift.manualEntry")}</h4>
          <p className="text-xs text-slate-600">{t("shift.manualHint")}</p>
          <div className="grid gap-2 sm:grid-cols-[12rem_8rem_1fr_auto] sm:items-end">
            <Field label={t("case.category")}>
              <Select value={kind} onChange={(e) => setKind(e.target.value)}>
                {["check_in", "break_start", "break_end", "exit_personal", "exit_errand", "return", "check_out"].map((k) => <option key={k} value={k}>{t(`shift.kind.${k}` as MessageKey)}</option>)}
              </Select>
            </Field>
            <Field label={t("shift.when")}><TimeInput value={time} onChange={(e) => setTime(e.target.value)} /></Field>
            <Field label={t("case.details")}><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <Button disabled={note.trim().length < 3} onClick={() => run(() => api(`/v1/staff/${day.userId}/shift-events`, { body: { kind, occurredAt: occurredAt(), note } }))}>{t("case.addComment")}</Button>
          </div>
        </div>
      )}
      {error && <div className="mt-2"><ErrorBox message={error} /></div>}
    </Card>
  );
}

function Overtime() {
  const { t } = useSession();
  const fmt = useFormat();
  const list = useApi<{ userId: string; fullName: string; date: string; overtimeMinutes: number; shiftMinutes: number; contractedMinutes: number; teachingOverlapMinutes: number }[]>("/v1/overtime/pending");
  const [error, setError] = useState<string | null>(null);
  const decide = async (userId: string, workDate: string, approve: boolean) => {
    setError(null);
    const note = approve ? undefined : window.prompt(t("ot.declineNote")) ?? undefined;
    if (!approve && !note) return;
    try { await api("/v1/overtime/decisions", { body: { userId, workDate, approve, note } }); list.reload(); }
    catch (e) { setError((e as Error).message); }
  };
  return (
    <Card title={t("hr.tab.overtime")}>
      {list.loading && !list.data && <Loading />}
      {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
      {list.data && list.data.length === 0 && <Empty>{t("ot.none")}</Empty>}
      {list.data && list.data.length > 0 && (
        <Table head={[t("nav.staff"), t("case.date"), t("shift.worked"), t("shift.contracted"), t("shift.teachingOverlap"), t("ot.minutes"), ""]}>
          {list.data.map((o) => (
            <tr key={`${o.userId}${o.date}`}>
              <td className="px-2 py-1">{o.fullName}</td>
              <td className="px-2 py-1">{fmt.date(o.date)}</td>
              <td className="px-2 py-1">{fmt.minutes(o.shiftMinutes)}</td>
              <td className="px-2 py-1">{fmt.minutes(o.contractedMinutes)}</td>
              <td className="px-2 py-1">{o.teachingOverlapMinutes ? fmt.minutes(o.teachingOverlapMinutes) : "—"}</td>
              <td className="px-2 py-1 font-semibold">{fmt.minutes(o.overtimeMinutes)}</td>
              <td className="flex gap-2 px-2 py-1">
                <Button onClick={() => decide(o.userId, o.date, true)}>{t("ot.approve")}</Button>
                <Button variant="secondary" onClick={() => decide(o.userId, o.date, false)}>{t("ot.decline")}</Button>
              </td>
            </tr>
          ))}
        </Table>
      )}
      <p className="mt-2 text-xs text-slate-600">{t("shift.teachingNote")}</p>
      {error && <ErrorBox message={error} />}
    </Card>
  );
}

function Reminders() {
  const { t } = useSession();
  const fmt = useFormat();
  const [status, setStatus] = useState<"open" | "done">("open");
  const list = useApi<{ id: string; kind: string; text: string; dueOn: string | null; createdAt: string; closedBy: string | null }[]>(`/v1/hr/reminders?status=${status}`);
  return (
    <Card title={t("hr.tab.reminders")} actions={
      <Select aria-label={t("hr.tab.reminders")} value={status} onChange={(e) => setStatus(e.target.value as "open" | "done")}>
        <option value="open">{t("rem.open")}</option><option value="done">{t("rem.done")}</option>
      </Select>}>
      {list.loading && !list.data && <Loading />}
      {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
      {list.data && list.data.length === 0 && <Empty />}
      <ul className="divide-y divide-line text-sm">
        {list.data?.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <span><Badge tone="amber">{t(`rem.kind.${r.kind}` as MessageKey)}</Badge> {r.text}{r.dueOn ? ` · ${fmt.date(r.dueOn)}` : ""}</span>
            {status === "open" ? <Button variant="secondary" onClick={() => api(`/v1/hr/reminders/${r.id}/done`, { body: {} }).then(list.reload)}>{t("rem.markDone")}</Button>
              : <span className="text-xs text-slate-600">{r.closedBy}</span>}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Summary() {
  const { t } = useSession();
  const fmt = useFormat();
  const now = localToday();
  const prev = new Date(`${now.slice(0, 7)}-01T00:00:00Z`);
  prev.setUTCMonth(prev.getUTCMonth() - 1);
  const [month, setMonth] = useState(prev.toISOString().slice(0, 7));
  const s = useApi<{ rows: { userId: string; fullName: string; role: string; contractedMinutes: number; shiftMinutes: number; approvedOvertimeMinutes: number; lateDays: number; absentDays: number; paidLeaveMinutes: number; unpaidLeaveMinutes: number; teachingMinutes: number; teachingGrossCents: number }[] }>(`/v1/hr/monthly-summary/${month}`);
  const h = (m: number) => fmt.hours(m);
  return (
    <Card title={`${t("hr.tab.summary")} · ${fmt.month(month)}`} actions={
      <div className="flex gap-2">
        <MonthInput aria-label={t("hr.tab.summary")} value={month} onChange={(e) => setMonth(e.target.value)} />
        <Button variant="secondary" onClick={() => download(`/v1/hr/monthly-summary/${month}/export.xlsx`, `staff-${month}.xlsx`)}>{t("sum.download")}</Button>
      </div>}>
      {s.loading && !s.data && <Loading />}
      {s.error && <ErrorBox message={s.error} onRetry={s.reload} />}
      {s.data && (
        <Table head={[t("nav.staff"), t("sum.contracted"), t("sum.shift"), t("sum.overtime"), t("sum.lateDays"), t("sum.absentDays"), t("sum.paidLeave"), t("sum.unpaidLeave"), t("sum.teaching"), t("sum.teachingGross")]}>
          {s.data.rows.map((r) => (
            <tr key={r.userId}>
              <td className="px-2 py-1">{r.fullName}</td>
              <td className="px-2 py-1">{h(r.contractedMinutes)}</td>
              <td className="px-2 py-1">{h(r.shiftMinutes)}</td>
              <td className="px-2 py-1">{h(r.approvedOvertimeMinutes)}</td>
              <td className="px-2 py-1">{r.lateDays}</td>
              <td className="px-2 py-1">{r.absentDays}</td>
              <td className="px-2 py-1">{h(r.paidLeaveMinutes)}</td>
              <td className="px-2 py-1">{h(r.unpaidLeaveMinutes)}</td>
              <td className="px-2 py-1">{h(r.teachingMinutes)}</td>
              <td className="px-2 py-1">{(r.teachingGrossCents / 100).toFixed(2)} €</td>
            </tr>
          ))}
        </Table>
      )}
      <p className="mt-2 text-xs text-slate-600">{t("sum.note")}</p>
    </Card>
  );
}
