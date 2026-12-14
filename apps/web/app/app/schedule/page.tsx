"use client";

import { useState, type FormEvent } from "react";
import type { Group, MessageKey, Occurrence, Room, ScheduleConflict, Teacher } from "@edu/shared";
import { api, ApiRequestError } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import type { Campus } from "@edu/shared";
import { Badge, Button, Card, Disclosure, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, Tabs, useFormat } from "@/components/ui";
import { ClosureCard, MakeupButton } from "@/components/closures";

interface Preview { timezone: string; occurrences: { localDate: string; startsAt: string; endsAt: string }[]; conflicts: ScheduleConflict[] }

function isoToday() { return new Date().toISOString().slice(0, 10); }
function plusDays(d: string, n: number) { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function isoWeekday(d: string) { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return w === 0 ? 7 : w; }

const ACCENTS = ["#2864f4", "#0aa890", "#8856de", "#df8b15", "#e0527a", "#5f6e88"];

export default function SchedulePage() {
  const { t } = useSession();
  const catalog = useApi<{ groups: Group[]; rooms: Room[]; teachers: Teacher[]; campuses: Campus[] }>("/v1/catalog");
  const today = isoToday();
  const [weekStart, setWeekStart] = useState(today);
  const [view, setView] = useState<"week" | "list">("week");
  const occ = useApi<Occurrence[]>(`/v1/occurrences?from=${weekStart}&to=${plusDays(weekStart, 6)}`);
  const fmt = useFormat();
  const days = Array.from({ length: 7 }, (_, i) => plusDays(weekStart, i));
  const sorted = [...(occ.data ?? [])].sort((x, y) => x.startsAt.localeCompare(y.startsAt));
  // One colour per group, so a group is recognisable across the week.
  const groupColor = (id: string) => ACCENTS[Math.abs([...id].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 0)) % ACCENTS.length]!;
  const status = (o: Occurrence) => o.status === "cancelled"
    ? <><Badge tone="red">✕ {t("state.cancelled")}</Badge><MakeupButton occurrence={o} onDone={occ.reload} /></>
    : <Badge tone={o.teaching?.state === "ended" ? "green" : o.teaching ? "blue" : "slate"}>{t(`state.${o.teaching?.state ?? "not_started"}` as MessageKey)}</Badge>;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle actions={
        <Tabs label={t("schedule.view")} value={view} onChange={(v) => setView(v as "week" | "list")}
          tabs={[{ id: "week", label: t("schedule.viewWeek") }, { id: "list", label: t("schedule.viewList") }]} />
      }>{t("schedule.title")}</PageTitle>
      <Card>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <Button variant="secondary" onClick={() => setWeekStart(plusDays(weekStart, -7))} aria-label="−7">‹</Button>
          <Input type="date" value={weekStart} onChange={(e) => setWeekStart(e.target.value)} aria-label={t("schedule.from")} />
          <Button variant="secondary" onClick={() => setWeekStart(plusDays(weekStart, 7))} aria-label="+7">›</Button>
          {weekStart !== today && <Button variant="ghost" onClick={() => setWeekStart(today)}>{t("schedule.today")}</Button>}
          <span className="ml-auto text-[13px] text-slate-600 tabular-nums">{fmt.date(days[0]!)} – {fmt.date(days[6]!)}</span>
        </div>
        {occ.loading && <Loading />}
        {occ.error && <ErrorBox message={occ.error} onRetry={occ.reload} />}
        {occ.data && occ.data.length === 0 && <Empty />}
        {occ.data && occ.data.length > 0 && view === "week" && (
          <>
            {/* Desktop: one column per day. Phone: an agenda grouped by day. */}
            <div className="hidden grid-cols-7 gap-2 md:grid">
              {days.map((d) => {
                const list = sorted.filter((o) => o.localDate === d);
                return (
                  <div key={d} className={`min-w-0 rounded-xl border p-1.5 ${d === today ? "border-blue-200 bg-blue-50/50" : "border-line-soft bg-slate-50/60"}`}>
                    <h3 className="px-1.5 pt-1 pb-2 text-xs font-semibold text-slate-700">
                      <span className="block">{t(`weekday.${isoWeekday(d)}` as MessageKey)}</span>
                      <span className="font-normal text-slate-600 tabular-nums">{fmt.date(d)}</span>
                    </h3>
                    <ul className="flex flex-col gap-1.5">
                      {list.map((o) => (
                        <li key={o.id} className={`rounded-lg border-l-[3px] bg-white p-2 text-xs shadow-sm ${o.status === "cancelled" ? "opacity-70" : ""}`} style={{ borderLeftColor: groupColor(o.groupId) }}>
                          <b className="block tabular-nums">{fmt.time(o.startsAt, o.timezone)}–{fmt.time(o.endsAt, o.timezone)}</b>
                          <span className={`block font-medium break-words text-slate-900 ${o.status === "cancelled" ? "line-through" : ""}`}>{o.groupName}</span>
                          <span className="block break-words text-slate-600">{o.teacherName}</span>
                          <span className="block text-slate-600">{o.roomName}</span>
                          <span className="mt-1 flex flex-col items-start gap-1">{status(o)}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                );
              })}
            </div>
            <ol className="flex flex-col gap-4 md:hidden">
              {days.filter((d) => sorted.some((o) => o.localDate === d)).map((d) => (
                <li key={d}>
                  <h3 className="mb-2 text-[13px] font-semibold">{t(`weekday.${isoWeekday(d)}` as MessageKey)} · <span className="font-normal text-slate-600">{fmt.date(d)}</span></h3>
                  <ul className="flex flex-col gap-2">
                    {sorted.filter((o) => o.localDate === d).map((o) => (
                      <li key={o.id} className="flex gap-3 rounded-xl border border-line-soft p-3">
                        <b className="w-12 flex-none text-[13px] tabular-nums">{fmt.time(o.startsAt, o.timezone)}</b>
                        <span aria-hidden="true" className="border-l-[3px]" style={{ borderColor: groupColor(o.groupId) }} />
                        <div className="min-w-0 flex-1 text-sm">
                          <b className="block">{o.groupName}</b>
                          <span className="block text-xs text-slate-600">{o.teacherName} · {o.roomName} · {fmt.time(o.startsAt, o.timezone)}–{fmt.time(o.endsAt, o.timezone)}</span>
                          <span className="mt-1.5 flex flex-wrap items-center gap-1">{status(o)}</span>
                        </div>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ol>
          </>
        )}
        {occ.data && occ.data.length > 0 && view === "list" && (
          <Table head={[t("common.date"), t("schedule.start"), t("enroll.group"), t("schedule.teacher"), t("schedule.room"), t("common.status")]}>
            {occ.data.map((o) => (
              <tr key={o.id}>
                <td className="px-2 py-2">{fmt.date(o.localDate)}</td>
                <td className="px-2 py-2 tabular-nums">{fmt.time(o.startsAt, o.timezone)}–{fmt.time(o.endsAt, o.timezone)}</td>
                <td className="px-2 py-2">{o.groupName}</td>
                <td className="px-2 py-2">{o.teacherName}</td>
                <td className="px-2 py-2">{o.roomName}</td>
                <td className="px-2 py-2">{status(o)}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {catalog.loading && <Loading />}
      {catalog.error && <ErrorBox message={catalog.error} onRetry={catalog.reload} />}
      {catalog.data && (
        <div className="grid items-start gap-4 xl:grid-cols-2">
          <Disclosure title={t("schedule.new")} icon="plus"><SeriesForm {...catalog.data} onPublished={occ.reload} /></Disclosure>
          <Disclosure title={t("closure.title")} icon="calendar"><ClosureCard campuses={catalog.data.campuses} onApplied={occ.reload} /></Disclosure>
        </div>
      )}
    </div>
  );
}

function SeriesForm({ groups, rooms, teachers, onPublished }: { groups: Group[]; rooms: Room[]; teachers: Teacher[]; onPublished: () => void }) {
  const { t } = useSession();
  const today = isoToday();
  const [form, setForm] = useState({
    groupId: groups[0]?.id ?? "", teacherId: teachers[0]?.id ?? "", roomId: rooms[0]?.id ?? "",
    weekday: isoWeekday(today), startTime: "17:00", endTime: "20:00", plannedBreakMinutes: 15,
    effectiveFrom: today, effectiveTo: plusDays(today, 83),
  });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const fmt = useFormat();
  const set = (k: keyof typeof form, num = false) => (e: { target: { value: string } }) => {
    setForm({ ...form, [k]: num ? Number(e.target.value) : e.target.value }); setPreview(null); setDone(null);
  };
  const doPreview = async () => {
    setError(null);
    try { setPreview(await api<Preview>("/v1/schedule/series/preview", { body: form })); } catch (e) { setError((e as Error).message); }
  };
  const publish = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      const s = await api<{ occurrenceCount: number }>("/v1/schedule/series", { body: form });
      setDone(`✓ ${s.occurrenceCount} ${t("schedule.dates")}`); setPreview(null); onPublished();
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "schedule_conflict") setPreview((p) => ({ timezone: p?.timezone ?? "", occurrences: p?.occurrences ?? [], conflicts: err.details as ScheduleConflict[] }));
      setError((err as Error).message);
    }
  };
  return (
    <Card>
      <form onSubmit={publish} className="grid gap-3 sm:grid-cols-2">
        <Field label={t("enroll.group")}><Select value={form.groupId} onChange={set("groupId")}>{groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</Select></Field>
        <Field label={t("schedule.teacher")}><Select value={form.teacherId} onChange={set("teacherId")}>{teachers.map((x) => <option key={x.id} value={x.id}>{x.displayName}</option>)}</Select></Field>
        <Field label={t("schedule.room")}><Select value={form.roomId} onChange={set("roomId")}>{rooms.map((r) => <option key={r.id} value={r.id}>{r.name} ({r.capacity})</option>)}</Select></Field>
        <Field label={t("schedule.weekday")}><Select value={form.weekday} onChange={set("weekday", true)}>{[1, 2, 3, 4, 5, 6, 7].map((d) => <option key={d} value={d}>{t(`weekday.${d}` as MessageKey)}</option>)}</Select></Field>
        <Field label={t("schedule.start")}><Input type="time" value={form.startTime} onChange={set("startTime")} /></Field>
        <Field label={t("schedule.end")}><Input type="time" value={form.endTime} onChange={set("endTime")} /></Field>
        <Field label={t("schedule.break")}><Input type="number" min={0} max={120} value={form.plannedBreakMinutes} onChange={set("plannedBreakMinutes", true)} /></Field>
        <div />
        <Field label={t("schedule.from")}><Input type="date" value={form.effectiveFrom} onChange={set("effectiveFrom")} /></Field>
        <Field label={t("schedule.to")}><Input type="date" value={form.effectiveTo} onChange={set("effectiveTo")} /></Field>
        {error && <div className="sm:col-span-2"><ErrorBox message={error} /></div>}
        {preview && (
          <div className="sm:col-span-2 rounded-md border border-line bg-slate-50 p-3 text-sm">
            <p className="font-medium">{preview.occurrences.length} {t("schedule.dates")} ({preview.timezone})</p>
            {preview.conflicts.length === 0 ? <p className="text-green-800">{t("schedule.noConflicts")}</p> : (
              <div role="alert" className="mt-2 text-red-900">
                <p className="font-semibold">{t("schedule.conflicts")}</p>
                <ul className="list-disc pl-5">{preview.conflicts.map((c, i) => <li key={i}>{fmt.dateTime(c.startsAt)}: {c.description}</li>)}</ul>
              </div>
            )}
          </div>
        )}
        {done && <p role="status" className="sm:col-span-2 text-sm text-green-800">{done}</p>}
        <div className="sm:col-span-2 flex gap-2">
          <Button type="button" variant="secondary" onClick={() => void doPreview()}>{t("schedule.preview")}</Button>
          <Button type="submit" disabled={!!preview && preview.conflicts.length > 0}>{t("schedule.publish")}</Button>
        </div>
      </form>
    </Card>
  );
}
