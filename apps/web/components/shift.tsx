"use client";

import { useState } from "react";
import type { MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Table, useFormat } from "@/components/ui";

export interface StaffDay {
  userId: string; date: string; status: string; plannedStart: string | null; plannedEnd: string | null;
  workedMinutes: number; breakMinutes: number; personalMinutes: number; errandMinutes: number; teachingOverlapMinutes: number;
  shiftMinutes: number; contractedMinutes: number; differenceMinutes: number; lateMinutes: number; earlyDepartureMinutes: number;
  overtimeMinutes: number; open: boolean; firstIn: number | null; lastOut: number | null;
  leave: { type: string; minutes: number } | null;
  overtimeDecision: { approved: boolean; minutes: number; note: string | null; decidedBy: string } | null;
  events: { id: string; kind: string; at: string; source: string; note: string | null; recordedBy: string }[];
  actions?: string[];
}

const TONE: Record<string, "green" | "amber" | "red" | "blue" | "slate" | "purple"> = {
  working: "green", on_break: "amber", out: "amber", checked_out: "slate", absent: "red", on_leave: "purple", not_started: "blue", off: "slate", invalid: "red",
};

export function ShiftStatus({ status }: { status: string }) {
  const { t } = useSession();
  return <Badge tone={TONE[status] ?? "slate"}>{t(`shift.status.${status}` as MessageKey)}</Badge>;
}

const key = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`);

export function signedMinutes(m: number, fmt: ReturnType<typeof useFormat>) {
  return `${m < 0 ? "−" : m > 0 ? "+" : ""}${fmt.minutes(Math.abs(m))}`;
}

/** Figures of one day, shared by the personal card and the HR detail. */
export function DayFigures({ d }: { d: StaffDay }) {
  const { t } = useSession();
  const fmt = useFormat();
  return (
    <dl className="grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
      <dt className="text-slate-600">{t("shift.planned")}</dt>
      <dd>{d.plannedStart && d.plannedEnd ? `${fmt.time(d.plannedStart)}–${fmt.time(d.plannedEnd)}` : "—"}</dd>
      <dt className="text-slate-600">{t("shift.worked")}</dt><dd className="font-semibold">{fmt.minutes(d.shiftMinutes)}</dd>
      <dt className="text-slate-600">{t("shift.contracted")}</dt><dd>{fmt.minutes(d.contractedMinutes)}</dd>
      <dt className="text-slate-600">{t("shift.difference")}</dt><dd>{signedMinutes(d.differenceMinutes, fmt)}</dd>
      <dt className="text-slate-600">{t("shift.breaks")}</dt><dd>{fmt.minutes(d.breakMinutes)}</dd>
      <dt className="text-slate-600">{t("shift.personal")}</dt><dd>{fmt.minutes(d.personalMinutes)}</dd>
      <dt className="text-slate-600">{t("shift.errands")}</dt><dd>{fmt.minutes(d.errandMinutes)}</dd>
      <dt className="text-slate-600">{t("shift.late")}</dt><dd className={d.lateMinutes ? "text-red-700" : ""}>{d.lateMinutes ? fmt.minutes(d.lateMinutes) : "—"}</dd>
      <dt className="text-slate-600">{t("shift.early")}</dt><dd className={d.earlyDepartureMinutes ? "text-red-700" : ""}>{d.earlyDepartureMinutes ? fmt.minutes(d.earlyDepartureMinutes) : "—"}</dd>
      <dt className="text-slate-600">{t("shift.overtime")}</dt>
      <dd>{d.overtimeMinutes ? `${fmt.minutes(d.overtimeMinutes)}${d.overtimeDecision ? ` · ${t(d.overtimeDecision.approved ? "ot.approved" : "ot.declined")}` : ""}` : "—"}</dd>
      {d.teachingOverlapMinutes > 0 && <><dt className="text-slate-600">{t("shift.teachingOverlap")}</dt><dd>{fmt.minutes(d.teachingOverlapMinutes)}</dd></>}
    </dl>
  );
}

export function EventList({ d, onVoid }: { d: StaffDay; onVoid?: (id: string) => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  if (!d.events.length) return <Empty />;
  return (
    <ol className="grid gap-1 text-sm">
      {d.events.map((e) => (
        <li key={e.id} className="flex flex-wrap items-center gap-2">
          <span className="w-14 font-mono">{fmt.time(e.at)}</span>
          <span>{t(`shift.kind.${e.kind}` as MessageKey)}</span>
          {e.source === "manual" && <Badge tone="amber">{t("shift.manual")}: {e.recordedBy}</Badge>}
          {e.note && <span className="text-slate-600">“{e.note}”</span>}
          {onVoid && <Button variant="ghost" className="text-xs" onClick={() => onVoid(e.id)}>{t("shift.void")}</Button>}
        </li>
      ))}
    </ol>
  );
}

export function MyShiftCard({ onChange }: { onChange?: () => void }) {
  const { t } = useSession();
  const s = useApi<{ tracksShifts: boolean; day: StaffDay }>("/v1/me/shift");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const act = async (kind: string) => {
    setError(null); setDone(false);
    try { await api("/v1/me/shift-events", { body: { kind, idempotencyKey: key() } }); setDone(true); s.reload(); onChange?.(); }
    catch (e) { setError((e as Error).message); }
  };
  if (s.loading && !s.data) return <Card title={t("shift.today")}><Loading /></Card>;
  if (s.error) return <Card title={t("shift.today")}><ErrorBox message={s.error} onRetry={s.reload} /></Card>;
  if (!s.data) return null;
  if (!s.data.tracksShifts) return <Card title={t("shift.today")}><p className="text-sm text-slate-700">{t("shift.notTracked")}</p></Card>;
  const d = s.data.day;
  return (
    <Card title={t("shift.today")} actions={<ShiftStatus status={d.status} />}>
      <div className="mb-3 flex flex-wrap gap-2">
        {(d.actions ?? []).map((a) => (
          <Button key={a} variant={a === "check_in" || a === "check_out" ? "primary" : "secondary"} onClick={() => act(a)}>{t(`shift.action.${a}` as MessageKey)}</Button>
        ))}
        {done && <span role="status" className="self-center text-sm text-green-700">{t("shift.done")}</span>}
      </div>
      {error && <div className="mb-3"><ErrorBox message={error} /></div>}
      <DayFigures d={d} />
      <h3 className="mt-3 text-sm font-semibold">{t("shift.events")}</h3>
      <EventList d={d} />
      <p className="mt-2 text-xs text-slate-600">{t("shift.teachingNote")}</p>
    </Card>
  );
}

export function MonthAttendance({ userId }: { userId: string }) {
  const { t } = useSession();
  const fmt = useFormat();
  const r = useApi<{ tracksShifts: boolean; rows: StaffDay[]; totals: Record<string, number> }>(`/v1/staff/${userId}/attendance`);
  if (!r.data || !r.data.tracksShifts) return r.error ? <ErrorBox message={r.error} /> : null;
  const rows = r.data.rows.filter((x) => x.status !== "off" || x.events.length);
  return (
    <Card title={t("shift.month")}>
      <Table head={[t("case.date"), "", t("shift.in"), t("shift.out"), t("shift.worked"), t("shift.contracted"), t("shift.late"), t("shift.overtime")]}>
        {rows.map((d) => (
          <tr key={d.date}>
            <td className="px-2 py-1">{fmt.date(d.date)}</td>
            <td className="px-2 py-1"><ShiftStatus status={d.status} /></td>
            <td className="px-2 py-1">{d.events.find((e) => e.kind === "check_in") ? fmt.time(d.events.find((e) => e.kind === "check_in")!.at) : "—"}</td>
            <td className="px-2 py-1">{[...d.events].reverse().find((e) => e.kind === "check_out") ? fmt.time([...d.events].reverse().find((e) => e.kind === "check_out")!.at) : d.events.length ? t("shift.open") : "—"}</td>
            <td className="px-2 py-1">{fmt.minutes(d.shiftMinutes)}</td>
            <td className="px-2 py-1">{fmt.minutes(d.contractedMinutes)}</td>
            <td className="px-2 py-1">{d.lateMinutes ? fmt.minutes(d.lateMinutes) : "—"}</td>
            <td className="px-2 py-1">{d.overtimeMinutes ? fmt.minutes(d.overtimeMinutes) : "—"}</td>
          </tr>
        ))}
      </Table>
      <p className="mt-2 text-sm">{t("shift.worked")}: <b>{fmt.minutes(r.data.totals.shiftMinutes ?? 0)}</b> · {t("shift.contracted")}: {fmt.minutes(r.data.totals.contractedMinutes ?? 0)} · {t("shift.difference")}: {signedMinutes(r.data.totals.differenceMinutes ?? 0, fmt)}</p>
    </Card>
  );
}

export function ShiftSettingsCard({ userId, tracks, times, grace, onSaved }: { userId: string; tracks: boolean; times: Record<string, { start: string; end: string }>; grace: number; onSaved: () => void }) {
  const { t } = useSession();
  const first = Object.values(times)[0];
  const [on, setOn] = useState(tracks);
  const [start, setStart] = useState(first?.start ?? "08:00");
  const [end, setEnd] = useState(first?.end ?? "16:00");
  const [days, setDays] = useState<string[]>(Object.keys(times).length ? Object.keys(times) : ["1", "2", "3", "4", "5"]);
  const [g, setG] = useState(String(grace));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const save = async () => {
    setError(null); setSaved(false);
    try {
      await api(`/v1/staff/${userId}/shift-settings`, { body: { tracksShifts: on, shiftTimes: Object.fromEntries(days.map((d) => [d, { start, end }])), lateGraceMinutes: Number(g) } });
      setSaved(true); onSaved();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <Card title={t("shift.settings")}>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={on} onChange={(e) => setOn(e.target.checked)} />{t("shift.tracks")}</label>
      {on && (
        <div className="mt-2 grid gap-2 sm:grid-cols-3">
          <Field label={t("shift.start")}><Input type="time" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
          <Field label={t("shift.end")}><Input type="time" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>
          <Field label={t("shift.grace")}><Input inputMode="numeric" value={g} onChange={(e) => setG(e.target.value)} /></Field>
          <div className="flex flex-wrap gap-2 text-sm sm:col-span-3">
            {["1", "2", "3", "4", "5", "6", "7"].map((d) => (
              <label key={d} className="flex items-center gap-1">
                <input type="checkbox" checked={days.includes(d)} onChange={(e) => setDays(e.target.checked ? [...days, d] : days.filter((x) => x !== d))} />
                {t(`staff.wd.${d}` as MessageKey)}
              </label>
            ))}
          </div>
        </div>
      )}
      <div className="mt-3 flex items-center gap-3">
        <Button onClick={save}>{t("staff.save")}</Button>
        {saved && <span role="status" className="text-sm text-green-700">{t("shift.done")}</span>}
      </div>
      {error && <div className="mt-2"><ErrorBox message={error} /></div>}
    </Card>
  );
}
