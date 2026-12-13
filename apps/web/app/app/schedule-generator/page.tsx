"use client";

import { useState, type FormEvent } from "react";
import type { MessageKey, Placement, Unscheduled, Violation } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";

interface Resources {
  settings: { days: number[]; dayStart: string; dayEnd: string; travelMinutes: number };
  rooms: { id: string; name: string; capacity: number; campusName: string; equipment: string[] }[];
  teachers: { id: string; name: string; availability: { weekday: number; from: string; to: string }[]; maxWeeklyMinutes: number | null; avoidWeekdays: number[]; programIds: string[] }[];
  groups: { id: string; name: string; capacity: number; programId: string; programName: string; campusName: string; sessionsPerWeek: number; sessionMinutes: number; requiredEquipment: string[]; preferredWindows: { from: string; to: string }[]; teacherId: string | null; hasUpcomingClasses: boolean }[];
  programs: { id: string; name: string }[];
}
interface Draft {
  id: string; name: string; status: string; effectiveFrom: string; effectiveTo: string; placements: Placement[]; unscheduled: Unscheduled[];
  skipped: { groupId: string; reason: string }[]; stats: { ms: number }; score: { total: number }; violations: Violation[];
  names: { groups: Record<string, { name: string; campus: string }>; teachers: Record<string, string>; rooms: Record<string, string> };
}
const WD = { sq: ["E hën", "E mar", "E mër", "E enj", "E pre", "E sht", "E diel"], en: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] };
const csv = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);

/** Requirement 36: timetable generator with explanations, manual edits and publication. */
export default function ScheduleGeneratorPage() {
  const { t } = useSession();
  const res = useApi<Resources>("/v1/schedule/generator/resources");
  const drafts = useApi<{ id: string; name: string; status: string; placed: number; unscheduled: number; effectiveFrom: string; effectiveTo: string; createdAt: string }[]>("/v1/schedule/drafts");
  const [openId, setOpenId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); res.reload(); } catch (e) { setError((e as Error).message); } };
  const r = res.data;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("gen.sub")}>{t("gen.title")}</PageTitle>
      {error && <ErrorBox message={error} />}
      {res.loading && !r && <Loading />}
      {r && <>
        <Generate r={r} onCreated={(id) => { setOpenId(id); drafts.reload(); }} />
        {drafts.data && drafts.data.length > 0 && (
          <Card title={t("gen.drafts")}>
            <ul className="flex flex-col gap-1 text-sm">
              {drafts.data.map((d) => (
                <li key={d.id}><button className="hover:underline" onClick={() => setOpenId(d.id)}>
                  <span className="font-medium">{d.name}</span> · {d.effectiveFrom} → {d.effectiveTo} · {d.placed} {t("gen.placed")}{d.unscheduled ? ` · ${d.unscheduled} ✗` : ""} · <Badge tone={d.status === "published" ? "green" : d.status === "draft" ? "blue" : "slate"}>{t(`gen.status.${d.status}` as MessageKey)}</Badge>
                </button></li>
              ))}
            </ul>
          </Card>
        )}
        {openId && <DraftView key={openId} id={openId} r={r} onChanged={() => { drafts.reload(); res.reload(); }} />}
        <Settings r={r} run={run} />
        <Groups r={r} run={run} />
        <Teachers r={r} run={run} />
        <Rooms r={r} run={run} />
      </>}
    </div>
  );
}

function Generate({ r, onCreated }: { r: Resources; onCreated: (id: string) => void }) {
  const { t } = useSession();
  const [chosen, setChosen] = useState<string[]>(r.groups.filter((g) => !g.hasUpcomingClasses).map((g) => g.id));
  const [v, setV] = useState({ name: "", effectiveFrom: "", effectiveTo: "" });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setBusy(true);
    try { onCreated((await api<{ id: string }>("/v1/schedule/drafts", { body: { ...v, groupIds: chosen, timeBudgetMs: 3000 } })).id); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card title={t("gen.generate")}>
      <form onSubmit={submit} aria-label={t("gen.generate")} className="flex flex-col gap-2">
        <div className="grid gap-2 md:grid-cols-3">
          <Field label={t("gen.name")}><Input required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
          <Field label={t("gen.from")}><Input required type="date" value={v.effectiveFrom} onChange={(e) => setV({ ...v, effectiveFrom: e.target.value })} /></Field>
          <Field label={t("gen.to")}><Input required type="date" value={v.effectiveTo} onChange={(e) => setV({ ...v, effectiveTo: e.target.value })} /></Field>
        </div>
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="mb-1 font-semibold">{t("gen.groups")}</legend>
          {r.groups.map((g) => (
            <label key={g.id} className="flex items-center gap-1">
              <input type="checkbox" checked={chosen.includes(g.id)} onChange={(e) => setChosen(e.target.checked ? [...chosen, g.id] : chosen.filter((x) => x !== g.id))} />
              {g.name} <span className="text-xs text-slate-600">({g.campusName}{g.hasUpcomingClasses ? `, ${t("gen.hasClasses")}` : ""})</span>
            </label>
          ))}
        </fieldset>
        {error && <ErrorBox message={error} />}
        <div><Button type="submit" disabled={busy || !chosen.length}>{t("gen.generate")}</Button></div>
      </form>
    </Card>
  );
}

function reasonText(t: (k: MessageKey) => string, reason: string) {
  const [k, arg] = reason.split(/:(.*)/);
  return `${t(`gen.reason.${k}` as MessageKey)}${arg ? ` ${arg}` : ""}`;
}

function DraftView({ id, r, onChanged }: { id: string; r: Resources; onChanged: () => void }) {
  const { t, locale } = useSession();
  const f = useFormat();
  const d = useApi<Draft>(`/v1/schedule/drafts/${id}`);
  const [edit, setEdit] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); d.reload(); onChanged(); } catch (e) { setError((e as Error).message); } };
  const x = d.data;
  if (!x) return d.error ? <ErrorBox message={d.error} /> : <Loading />;
  const wd = locale === "en" ? WD.en : WD.sq;
  const bad = new Set(x.violations.flatMap((v) => v.placements));
  const days = r.settings.days;
  return (
    <Card title={`${x.name} · ${f.date(x.effectiveFrom)} → ${f.date(x.effectiveTo)}`} actions={<Badge tone={x.status === "published" ? "green" : "blue"}>{t(`gen.status.${x.status}` as MessageKey)}</Badge>}>
      {error && <div className="mb-2"><ErrorBox message={error} /></div>}
      <div className="mb-3 flex flex-wrap gap-4 text-sm text-slate-700">
        <span>{x.placements.length} {t("gen.placed")}</span><span>{t("gen.score")}: {x.score?.total ?? 0}</span><span>{t("gen.time")}: {x.stats.ms} ms</span>
      </div>
      <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }} aria-label={x.name}>
        {days.map((day) => (
          <section key={day} aria-label={wd[day - 1]} className="rounded-md border border-slate-200 bg-slate-50 p-2">
            <h3 className="mb-1 text-xs font-semibold uppercase text-slate-600">{wd[day - 1]}</h3>
            {x.placements.map((p, i) => ({ p, i })).filter(({ p }) => p.weekday === day).sort((a, b) => a.p.start.localeCompare(b.p.start)).map(({ p, i }) => (
              <div key={i} className={`mb-1 rounded border bg-white p-1.5 text-xs ${bad.has(i) ? "border-red-500" : "border-slate-200"}`}>
                <div className="font-semibold">{p.start}–{p.end}</div>
                <div>{x.names.groups[p.groupId]?.name}</div>
                <div className="text-slate-600">{x.names.teachers[p.teacherId]}</div>
                <div className="text-slate-600">{x.names.rooms[p.roomId]}</div>
                {x.status === "draft" && <button className="mt-0.5 text-blue-800 underline" onClick={() => setEdit(i)}>{t("gen.edit")}</button>}
              </div>
            ))}
          </section>
        ))}
      </div>
      {edit !== null && x.placements[edit] && <EditForm key={edit} draft={x} index={edit} r={r} onDone={() => setEdit(null)} run={run} />}
      {x.unscheduled.length > 0 && (
        <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm" role="alert">
          <div className="font-semibold">{t("gen.unscheduled")}</div>
          <ul className="list-disc pl-5">{x.unscheduled.map((u, i) => <li key={i}>{x.names.groups[u.groupId]?.name} ({t("gen.session")} {u.session + 1}): {u.reasons.map((re) => reasonText(t, re)).join("; ")}</li>)}</ul>
        </div>
      )}
      {x.skipped.length > 0 && <p className="mt-2 text-sm text-slate-700">{t("gen.skipped")}: {x.skipped.map((s) => `${x.names.groups[s.groupId]?.name} (${reasonText(t, s.reason)})`).join(", ")}</p>}
      {x.status === "draft" && (
        <div className="mt-3 flex flex-col gap-2">
          {x.violations.length ? (
            <div className="rounded-md border border-red-300 bg-red-50 p-3 text-sm" role="alert">
              <div className="font-semibold">{t("gen.violations")}</div>
              <ul className="list-disc pl-5">{x.violations.map((v, i) => <li key={i}>{v.message}</li>)}</ul>
            </div>
          ) : <p role="status" className="text-sm text-green-800">{t("gen.noViolations")}</p>}
          <div className="flex gap-2">
            <Button disabled={x.violations.length > 0 || !x.placements.length} onClick={() => void run(() => api(`/v1/schedule/drafts/${id}/publish`, { body: {} }))}>{t("gen.publish")}</Button>
            <Button variant="ghost" onClick={() => void run(() => api(`/v1/schedule/drafts/${id}/discard`, { body: {} }))}>{t("gen.discard")}</Button>
          </div>
        </div>
      )}
    </Card>
  );
}

function EditForm({ draft, index, r, onDone, run }: { draft: Draft; index: number; r: Resources; onDone: () => void; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t, locale } = useSession();
  const p = draft.placements[index]!;
  const [v, setV] = useState({ weekday: p.weekday, start: p.start, teacherId: p.teacherId, roomId: p.roomId });
  const wd = locale === "en" ? WD.en : WD.sq;
  return (
    <form className="mt-3 flex flex-wrap items-end gap-2 rounded-md border border-blue-300 bg-blue-50 p-3" aria-label={t("gen.edit")}
      onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`/v1/schedule/drafts/${draft.id}/placements/${index}`, { method: "PUT", body: v }); onDone(); }); }}>
      <div className="text-sm font-semibold">{draft.names.groups[p.groupId]?.name}</div>
      <Field label={t("gen.days")}><Select value={v.weekday} onChange={(e) => setV({ ...v, weekday: Number(e.target.value) })}>{r.settings.days.map((d) => <option key={d} value={d}>{wd[d - 1]}</option>)}</Select></Field>
      <Field label={t("gen.dayStart")}><Input type="time" step={900} value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} /></Field>
      <Field label={t("gen.teachers")}><Select value={v.teacherId} onChange={(e) => setV({ ...v, teacherId: e.target.value })}>{r.teachers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
      <Field label={t("gen.rooms")}><Select value={v.roomId} onChange={(e) => setV({ ...v, roomId: e.target.value })}>{r.rooms.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.campusName})</option>)}</Select></Field>
      <Button type="submit">{t("gen.save")}</Button>
      <Button type="button" variant="ghost" onClick={onDone}>{t("adm.close")}</Button>
    </form>
  );
}

function Settings({ r, run }: { r: Resources; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t, locale } = useSession();
  const [v, setV] = useState(r.settings);
  const wd = locale === "en" ? WD.en : WD.sq;
  return (
    <Card title={t("gen.settings")}>
      <form className="flex flex-wrap items-end gap-3" onSubmit={(e) => { e.preventDefault(); void run(() => api("/v1/schedule/generator/settings", { method: "PUT", body: v })); }}>
        <fieldset className="flex gap-2 text-sm"><legend className="mb-1 font-semibold">{t("gen.days")}</legend>
          {[1, 2, 3, 4, 5, 6, 7].map((d) => <label key={d} className="flex items-center gap-1"><input type="checkbox" checked={v.days.includes(d)} onChange={(e) => setV({ ...v, days: e.target.checked ? [...v.days, d].sort() : v.days.filter((x) => x !== d) })} />{wd[d - 1]}</label>)}
        </fieldset>
        <Field label={t("gen.dayStart")}><Input type="time" value={v.dayStart} onChange={(e) => setV({ ...v, dayStart: e.target.value })} /></Field>
        <Field label={t("gen.dayEnd")}><Input type="time" value={v.dayEnd} onChange={(e) => setV({ ...v, dayEnd: e.target.value })} /></Field>
        <Field label={t("gen.travel")}><Input type="number" min={0} max={240} value={v.travelMinutes} onChange={(e) => setV({ ...v, travelMinutes: Number(e.target.value) })} /></Field>
        <Button type="submit">{t("gen.save")}</Button>
      </form>
    </Card>
  );
}

function Groups({ r, run }: { r: Resources; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useSession();
  return (
    <Card title={t("gen.groups")}>
      <Table head={[t("gen.groups"), t("gen.perWeek"), t("gen.minutes"), t("gen.needs"), t("gen.prefer"), t("gen.fixedTeacher"), ""]}>
        {r.groups.map((g) => <GroupRow key={g.id} g={g} r={r} run={run} />)}
      </Table>
    </Card>
  );
}
function GroupRow({ g, r, run }: { g: Resources["groups"][number]; r: Resources; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useSession();
  const [v, setV] = useState({ sessionsPerWeek: g.sessionsPerWeek, sessionMinutes: g.sessionMinutes, equipment: g.requiredEquipment.join(", "), from: g.preferredWindows[0]?.from ?? "", to: g.preferredWindows[0]?.to ?? "", teacherId: g.teacherId ?? "" });
  return (
    <tr>
      <td className="px-2 py-1.5"><div className="font-medium">{g.name}</div><div className="text-xs text-slate-600">{g.programName} · {g.campusName} · {g.capacity}</div></td>
      <td className="px-2 py-1.5"><Input aria-label={`${g.name} ${t("gen.perWeek")}`} className="w-16" type="number" min={1} max={6} value={v.sessionsPerWeek} onChange={(e) => setV({ ...v, sessionsPerWeek: Number(e.target.value) })} /></td>
      <td className="px-2 py-1.5"><Input aria-label={`${g.name} ${t("gen.minutes")}`} className="w-20" type="number" min={30} step={15} value={v.sessionMinutes} onChange={(e) => setV({ ...v, sessionMinutes: Number(e.target.value) })} /></td>
      <td className="px-2 py-1.5"><Input aria-label={`${g.name} ${t("gen.needs")}`} value={v.equipment} onChange={(e) => setV({ ...v, equipment: e.target.value })} /></td>
      <td className="px-2 py-1.5"><div className="flex gap-1"><Input type="time" aria-label={`${g.name} ${t("gen.from")}`} value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} /><Input type="time" aria-label={`${g.name} ${t("gen.to")}`} value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} /></div></td>
      <td className="px-2 py-1.5"><Select aria-label={`${g.name} ${t("gen.fixedTeacher")}`} value={v.teacherId} onChange={(e) => setV({ ...v, teacherId: e.target.value })}><option value="">{t("gen.anyQualified")}</option>{r.teachers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></td>
      <td className="px-2 py-1.5"><Button variant="secondary" onClick={() => void run(() => api(`/v1/groups/${g.id}/scheduling`, { method: "PUT", body: {
        sessionsPerWeek: v.sessionsPerWeek, sessionMinutes: v.sessionMinutes, requiredEquipment: csv(v.equipment),
        preferredWindows: v.from && v.to ? [{ from: v.from, to: v.to }] : [], teacherId: v.teacherId || null } }))}>{t("gen.save")}</Button></td>
    </tr>
  );
}

function Teachers({ r, run }: { r: Resources; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useSession();
  return (
    <Card title={t("gen.teachers")}>
      <div className="flex flex-col gap-3">{r.teachers.map((x) => <TeacherRow key={x.id} x={x} r={r} run={run} />)}</div>
    </Card>
  );
}
function TeacherRow({ x, r, run }: { x: Resources["teachers"][number]; r: Resources; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t, locale } = useSession();
  const wd = locale === "en" ? WD.en : WD.sq;
  const [programs, setPrograms] = useState(x.programIds);
  const [max, setMax] = useState(x.maxWeeklyMinutes ? String(x.maxWeeklyMinutes / 60) : "");
  const [avoid, setAvoid] = useState(x.avoidWeekdays);
  const [avail, setAvail] = useState<Record<number, { from: string; to: string }>>(Object.fromEntries(x.availability.map((a) => [a.weekday, { from: a.from, to: a.to }])));
  const save = () => run(() => api(`/v1/teachers/${x.id}/scheduling`, { method: "PUT", body: {
    programIds: programs, maxWeeklyMinutes: max ? Math.round(Number(max.replace(",", ".")) * 60) : null, avoidWeekdays: avoid,
    availability: Object.entries(avail).filter(([, a]) => a.from && a.to).map(([d, a]) => ({ weekday: Number(d), from: a.from, to: a.to })),
  } }));
  return (
    <div className="rounded-md border border-slate-200 p-2 text-sm" aria-label={x.name}>
      <div className="mb-1 flex items-center justify-between"><span className="font-semibold">{x.name}</span><Button variant="secondary" onClick={() => void save()}>{t("gen.save")}</Button></div>
      <div className="flex flex-wrap gap-3">
        <span>{t("gen.programs")}:</span>
        {r.programs.map((p) => <label key={p.id} className="flex items-center gap-1"><input type="checkbox" checked={programs.includes(p.id)} onChange={(e) => setPrograms(e.target.checked ? [...programs, p.id] : programs.filter((y) => y !== p.id))} />{p.name}</label>)}
        <label className="flex items-center gap-1">{t("gen.maxHours")} <Input className="w-16" value={max} onChange={(e) => setMax(e.target.value)} /></label>
      </div>
      <div className="mt-1 flex flex-wrap items-center gap-2">
        <span>{t("gen.availability")}:</span>
        {r.settings.days.map((d) => (
          <span key={d} className="flex items-center gap-1">{wd[d - 1]}
            <Input type="time" aria-label={`${x.name} ${wd[d - 1]} ${t("gen.from")}`} value={avail[d]?.from ?? ""} onChange={(e) => setAvail({ ...avail, [d]: { from: e.target.value, to: avail[d]?.to ?? "" } })} />
            <Input type="time" aria-label={`${x.name} ${wd[d - 1]} ${t("gen.to")}`} value={avail[d]?.to ?? ""} onChange={(e) => setAvail({ ...avail, [d]: { from: avail[d]?.from ?? "", to: e.target.value } })} />
          </span>
        ))}
      </div>
      <div className="mt-1 flex flex-wrap gap-2"><span>{t("gen.avoid")}:</span>
        {r.settings.days.map((d) => <label key={d} className="flex items-center gap-1"><input type="checkbox" checked={avoid.includes(d)} onChange={(e) => setAvoid(e.target.checked ? [...avoid, d] : avoid.filter((y) => y !== d))} />{wd[d - 1]}</label>)}
      </div>
    </div>
  );
}

function Rooms({ r, run }: { r: Resources; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useSession();
  return (
    <Card title={t("gen.rooms")}>
      <Table head={[t("gen.rooms"), t("prof.students"), t("gen.equipment"), ""]}>
        {r.rooms.map((x) => <RoomRow key={x.id} x={x} run={run} />)}
      </Table>
    </Card>
  );
}
function RoomRow({ x, run }: { x: Resources["rooms"][number]; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useSession();
  const [eq, setEq] = useState(x.equipment.join(", "));
  return (
    <tr>
      <td className="px-2 py-1.5">{x.name} <span className="text-xs text-slate-600">({x.campusName})</span></td>
      <td className="px-2 py-1.5">{x.capacity}</td>
      <td className="px-2 py-1.5"><Input aria-label={`${x.name} ${t("gen.equipment")}`} value={eq} onChange={(e) => setEq(e.target.value)} /></td>
      <td className="px-2 py-1.5"><Button variant="secondary" onClick={() => void run(() => api(`/v1/rooms/${x.id}/scheduling`, { method: "PUT", body: { equipment: csv(eq) } }))}>{t("gen.save")}</Button></td>
    </tr>
  );
}
