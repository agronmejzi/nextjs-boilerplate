"use client";

import { useState, type FormEvent } from "react";
import type { Campus, Occurrence } from "@edu/shared";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Button, Card, ErrorBox, Field, Input, Select, useFormat } from "./ui";

interface Preview { occurrences: { id: string; localDate: string; groupName: string; roomName: string; startsAt: string }[]; affectedStudents: number; alreadyStarted: { id: string }[] }

/** Requirement 16: preview the impact of a closure before cancelling anything. */
export function ClosureCard({ campuses, onApplied }: { campuses: Campus[]; onApplied: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const today = new Date().toISOString().slice(0, 10);
  const [f, setF] = useState({ title: "", startsOn: today, endsOn: today, campusId: "" });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const body = () => ({ ...f, campusId: f.campusId || undefined });
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => { setF({ ...f, [k]: e.target.value }); setPreview(null); setDone(null); };
  const doPreview = async () => { setError(null); try { setPreview(await api<Preview>("/v1/calendar/closures/preview", { body: body() })); } catch (e) { setError((e as Error).message); } };
  const apply = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    try { const r = await api<{ cancelled: number }>("/v1/calendar/closures", { body: body() }); setDone(`✓ ${r.cancelled} ${t("closure.affected")}`); setPreview(null); onApplied(); }
    catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={t("closure.title")}>
      <form onSubmit={apply} className="grid gap-3 sm:grid-cols-2">
        <div className="sm:col-span-2"><Field label={t("closure.name")}><Input required minLength={2} value={f.title} onChange={set("title")} /></Field></div>
        <Field label={t("schedule.from")}><Input type="date" value={f.startsOn} onChange={set("startsOn")} /></Field>
        <Field label={t("schedule.to")}><Input type="date" value={f.endsOn} onChange={set("endsOn")} /></Field>
        <Field label={t("students.campus")}>
          <Select value={f.campusId} onChange={set("campusId")}><option value="">—</option>{campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        </Field>
        {preview && (
          <div className="sm:col-span-2 rounded-md border border-slate-200 bg-slate-50 p-3 text-sm">
            <p className="font-medium">{preview.occurrences.length} {t("closure.affected")} · {preview.affectedStudents} {t("closure.students")}</p>
            <ul className="list-disc pl-5">{preview.occurrences.map((o) => <li key={o.id}>{fmt.dateTime(o.startsAt)} · {o.groupName} · {o.roomName}</li>)}</ul>
            <p className="mt-1 text-xs text-slate-600">{t("closure.noAbsence")}</p>
          </div>
        )}
        {error && <div className="sm:col-span-2"><ErrorBox message={error} /></div>}
        {done && <p role="status" className="sm:col-span-2 text-sm text-green-800">{done}</p>}
        <div className="sm:col-span-2 flex gap-2">
          <Button type="button" variant="secondary" disabled={f.title.length < 2} onClick={() => void doPreview()}>{t("closure.preview")}</Button>
          <Button type="submit" variant="danger" disabled={!preview}>{t("closure.apply")}</Button>
        </div>
      </form>
    </Card>
  );
}

/** Makeup proposal for a cancelled class. */
export function MakeupButton({ occurrence, onDone }: { occurrence: Occurrence; onDone: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const [options, setOptions] = useState<{ localDate: string; startTime: string; endTime: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const load = async () => { setError(null); try { setOptions(await api(`/v1/occurrences/${occurrence.id}/makeup-options`)); } catch (e) { setError((e as Error).message); } };
  const create = async (o: { localDate: string; startTime: string; endTime: string }) => {
    setError(null);
    try { await api(`/v1/occurrences/${occurrence.id}/makeup`, { body: { ...o, reason: "Makeup" } }); setOptions(null); onDone(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="flex flex-col gap-1">
      {!options && <Button variant="ghost" onClick={() => void load()}>{t("makeup.propose")}</Button>}
      {options?.map((o) => <Button key={o.localDate} variant="secondary" onClick={() => void create(o)}>{fmt.date(o.localDate)} {o.startTime}–{o.endTime}</Button>)}
      {error && <ErrorBox message={error} />}
    </div>
  );
}
