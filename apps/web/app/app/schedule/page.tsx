"use client";

import { useState, type FormEvent } from "react";
import type { Group, MessageKey, Occurrence, Room, ScheduleConflict, Teacher } from "@edu/shared";
import { api, ApiRequestError } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import type { Campus } from "@edu/shared";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";
import { ClosureCard, MakeupButton } from "@/components/closures";

interface Preview { timezone: string; occurrences: { localDate: string; startsAt: string; endsAt: string }[]; conflicts: ScheduleConflict[] }

function isoToday() { return new Date().toISOString().slice(0, 10); }
function plusDays(d: string, n: number) { const x = new Date(`${d}T00:00:00Z`); x.setUTCDate(x.getUTCDate() + n); return x.toISOString().slice(0, 10); }
function isoWeekday(d: string) { const w = new Date(`${d}T00:00:00Z`).getUTCDay(); return w === 0 ? 7 : w; }

export default function SchedulePage() {
  const { t } = useSession();
  const catalog = useApi<{ groups: Group[]; rooms: Room[]; teachers: Teacher[]; campuses: Campus[] }>("/v1/catalog");
  const today = isoToday();
  const [weekStart, setWeekStart] = useState(today);
  const occ = useApi<Occurrence[]>(`/v1/occurrences?from=${weekStart}&to=${plusDays(weekStart, 6)}`);
  const fmt = useFormat();
  return (
    <div className="grid gap-4 lg:grid-cols-[420px_1fr]">
      <div>
        <PageTitle>{t("schedule.new")}</PageTitle>
        {catalog.loading && <Loading />}
        {catalog.error && <ErrorBox message={catalog.error} onRetry={catalog.reload} />}
        {catalog.data && <SeriesForm {...catalog.data} onPublished={occ.reload} />}
        <div className="mt-4">{catalog.data && <ClosureCard campuses={catalog.data.campuses} onApplied={occ.reload} />}</div>
      </div>
      <div>
        <PageTitle>{t("schedule.title")}</PageTitle>
        <div className="mb-3 flex items-center gap-2">
          <Button variant="secondary" onClick={() => setWeekStart(plusDays(weekStart, -7))} aria-label="−7">‹</Button>
          <Input type="date" value={weekStart} onChange={(e) => setWeekStart(e.target.value)} aria-label={t("schedule.from")} />
          <Button variant="secondary" onClick={() => setWeekStart(plusDays(weekStart, 7))} aria-label="+7">›</Button>
        </div>
        <Card>
          {occ.loading && <Loading />}
          {occ.error && <ErrorBox message={occ.error} onRetry={occ.reload} />}
          {occ.data && occ.data.length === 0 && <Empty />}
          {occ.data && occ.data.length > 0 && (
            <Table head={[t("common.date"), t("schedule.start"), t("enroll.group"), t("schedule.teacher"), t("schedule.room"), t("common.status")]}>
              {occ.data.map((o) => (
                <tr key={o.id}>
                  <td className="px-2 py-2">{fmt.date(o.localDate)}</td>
                  <td className="px-2 py-2 tabular-nums">{fmt.time(o.startsAt, o.timezone)}–{fmt.time(o.endsAt, o.timezone)}</td>
                  <td className="px-2 py-2">{o.groupName}</td>
                  <td className="px-2 py-2">{o.teacherName}</td>
                  <td className="px-2 py-2">{o.roomName}</td>
                  <td className="px-2 py-2">
                    {o.status === "cancelled" ? (
                      <><Badge tone="red">{t("state.cancelled")}</Badge><MakeupButton occurrence={o} onDone={occ.reload} /></>
                    ) : (
                      <Badge tone={o.teaching?.state === "ended" ? "green" : o.teaching ? "blue" : "slate"}>{t(`state.${o.teaching?.state ?? "not_started"}` as MessageKey)}</Badge>
                    )}
                  </td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
      </div>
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
          <div className="sm:col-span-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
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
