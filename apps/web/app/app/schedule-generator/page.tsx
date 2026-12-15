"use client";

import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, DateInput, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, TimeInput, useFormat } from "@/components/ui";
import { Icon } from "@/components/icons";
import { DraftView, useWeekdays, type GenResources } from "@/components/generator-draft";

/*
 * Requirement 36, redesigned as a five-step workflow (UI brief v2). Behaviour is unchanged:
 * every save calls the same endpoint with the same body as before, moving between steps
 * writes nothing, and only "Gjenero draftin" calls the generator.
 */

type R = GenResources;
type Group = R["groups"][number];
type Teacher = R["teachers"][number];
type Settings = R["settings"];
interface GroupVals { sessionsPerWeek: number; sessionMinutes: number; equipment: string; from: string; to: string; teacherId: string }
interface TeacherVals { programs: string[]; max: string; avoid: number[]; avail: Record<number, { from: string; to: string }> }
type SaveState = { state: "saving" | "saved" | "failed"; error?: string };
interface DraftRow { id: string; name: string; status: string; placed: number; unscheduled: number; effectiveFrom: string; effectiveTo: string; createdAt: string }

const csv = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
const groupBase = (g: Group): GroupVals => ({ sessionsPerWeek: g.sessionsPerWeek, sessionMinutes: g.sessionMinutes, equipment: g.requiredEquipment.join(", "), from: g.preferredWindows[0]?.from ?? "", to: g.preferredWindows[0]?.to ?? "", teacherId: g.teacherId ?? "" });
const teacherBase = (x: Teacher): TeacherVals => ({ programs: x.programIds, max: x.maxWeeklyMinutes ? String(x.maxWeeklyMinutes / 60) : "", avoid: x.avoidWeekdays, avail: Object.fromEntries(x.availability.map((a) => [a.weekday, { from: a.from, to: a.to }])) });
// Same request bodies as the previous screen.
const groupBody = (v: GroupVals) => ({ sessionsPerWeek: v.sessionsPerWeek, sessionMinutes: v.sessionMinutes, requiredEquipment: csv(v.equipment), preferredWindows: v.from && v.to ? [{ from: v.from, to: v.to }] : [], teacherId: v.teacherId || null });
const teacherBody = (v: TeacherVals) => ({
  programIds: v.programs, maxWeeklyMinutes: v.max ? Math.round(Number(v.max.replace(",", ".")) * 60) : null, avoidWeekdays: v.avoid,
  availability: Object.entries(v.avail).filter(([, a]) => a.from && a.to).map(([d, a]) => ({ weekday: Number(d), from: a.from, to: a.to })),
});
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const STEPS = [1, 2, 3, 4, 5] as const;

export default function ScheduleGeneratorPage() {
  const { t } = useSession();
  const res = useApi<R>("/v1/schedule/generator/resources");
  const drafts = useApi<DraftRow[]>("/v1/schedule/drafts");
  const r = res.data;
  const draftsRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);

  // One form state for all five steps, keyed by record id. Only edited records have an entry.
  const [step, setStep] = useState(1);
  const [visited, setVisited] = useState<Set<number>>(new Set([1]));
  const [draftForm, setDraftForm] = useState({ name: "", effectiveFrom: "", effectiveTo: "" });
  const [chosen, setChosen] = useState<string[] | null>(null);
  const [settingsEdit, setSettingsEdit] = useState<Settings | null>(null);
  const [groupEdits, setGroupEdits] = useState<Record<string, GroupVals>>({});
  const [teacherEdits, setTeacherEdits] = useState<Record<string, TeacherVals>>({});
  const [roomEdits, setRoomEdits] = useState<Record<string, string>>({});
  const [saves, setSaves] = useState<Record<string, SaveState>>({});
  const [openId, setOpenId] = useState<string | null>(null);
  const [lastSaveAt, setLastSaveAt] = useState<string | null>(null);
  const [focusGroup, setFocusGroup] = useState<string | null>(null);

  // Groups without classes in the period start selected (as before), once the list has loaded.
  useEffect(() => { if (r && chosen === null) setChosen(r.groups.filter((g) => !g.hasUpcomingClasses).map((g) => g.id)); }, [r, chosen]);

  const dirtyGroups = r ? r.groups.filter((g) => groupEdits[g.id] && !same(groupBody(groupEdits[g.id]!), groupBody(groupBase(g)))) : [];
  const dirtyTeachers = r ? r.teachers.filter((x) => teacherEdits[x.id] && !same(teacherBody(teacherEdits[x.id]!), teacherBody(teacherBase(x)))) : [];
  const dirtyRooms = r ? r.rooms.filter((x) => roomEdits[x.id] !== undefined && !same(csv(roomEdits[x.id]!), x.equipment)) : [];
  const settingsDirty = !!(r && settingsEdit && !same(settingsEdit, r.settings));
  const unsaved = dirtyGroups.length + dirtyTeachers.length + dirtyRooms.length + (settingsDirty ? 1 : 0);

  // Warn before leaving or reloading with unsaved edits (nothing is kept in browser storage).
  useEffect(() => {
    if (!unsaved) return;
    const h = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = ""; };
    window.addEventListener("beforeunload", h);
    return () => window.removeEventListener("beforeunload", h);
  }, [unsaved]);

  const go = (s: number) => {
    setStep(s); setVisited((v) => new Set(v).add(s));
    requestAnimationFrame(() => headingRef.current?.focus());
  };

  /** One record's save: same endpoint and body as before; status shown beside that record only. */
  const save = async (key: string, fn: () => Promise<unknown>, clear: () => void) => {
    if (saves[key]?.state === "saving") return;
    setSaves((s) => ({ ...s, [key]: { state: "saving" } }));
    try {
      await fn();
      clear();
      setSaves((s) => ({ ...s, [key]: { state: "saved" } }));
      setLastSaveAt(new Date().toISOString());
      res.reload();
    } catch (e) {
      setSaves((s) => ({ ...s, [key]: { state: "failed", error: (e as Error).message } }));
    }
  };
  const saveGroup = (g: Group) => { const v = groupEdits[g.id] ?? groupBase(g); return save(`g:${g.id}`, () => api(`/v1/groups/${g.id}/scheduling`, { method: "PUT", body: groupBody(v) }), () => setGroupEdits(({ [g.id]: _, ...rest }) => rest)); };
  const saveTeacher = (x: Teacher) => { const v = teacherEdits[x.id] ?? teacherBase(x); return save(`t:${x.id}`, () => api(`/v1/teachers/${x.id}/scheduling`, { method: "PUT", body: teacherBody(v) }), () => setTeacherEdits(({ [x.id]: _, ...rest }) => rest)); };
  const saveRoom = (id: string, eq: string) => save(`r:${id}`, () => api(`/v1/rooms/${id}/scheduling`, { method: "PUT", body: { equipment: csv(eq) } }), () => setRoomEdits(({ [id]: _, ...rest }) => rest));
  const saveSettings = (v: Settings) => save("settings", () => api("/v1/schedule/generator/settings", { method: "PUT", body: v }), () => setSettingsEdit(null));

  const openDraft = (id: string) => { setOpenId(id); go(5); };
  const draftRow = drafts.data?.find((d) => d.id === openId);
  const stale = !!(draftRow && lastSaveAt && lastSaveAt > draftRow.createdAt);
  const campuses = r ? [...new Set([...r.groups.map((g) => g.campusName), ...r.rooms.map((x) => x.campusName)])] : [];
  const selected = r && chosen ? r.groups.filter((g) => chosen.includes(g.id)) : [];

  const ctx: Ctx | null = r && chosen ? {
    r, chosen, setChosen, draftForm, setDraftForm, settingsEdit, setSettingsEdit, groupEdits, setGroupEdits, teacherEdits, setTeacherEdits, roomEdits, setRoomEdits,
    saves, saveGroup, saveTeacher, saveRoom, saveSettings, settingsDirty, dirtyGroups, dirtyTeachers, dirtyRooms, go, focusGroup, setFocusGroup,
  } : null;

  return (
    <div className="flex flex-col gap-4 pb-24">
      <PageTitle sub={<>{t("gen.w.sub")}{campuses.length ? <> · {t("students.campus")}: {campuses.join(", ")}</> : null}</>}
        actions={<Button variant="secondary" onClick={() => { go(5); requestAnimationFrame(() => draftsRef.current?.scrollIntoView({ block: "start" })); }}>
          <Icon name="inbox" size={17} />{t("gen.drafts")}{drafts.data ? ` (${drafts.data.length})` : ""}</Button>}>
        {t("gen.title")}
      </PageTitle>
      {res.loading && !r && <Loading />}
      {res.error && <ErrorBox message={res.error} onRetry={res.reload} />}
      {ctx && (
        <>
          <Stepper step={step} visited={visited} go={go} issues={{ 1: settingsDirty ? 1 : 0, 2: dirtyGroups.length, 3: dirtyTeachers.length, 4: dirtyRooms.length, 5: 0 }}
            complete={{
              // DEF-12: a step is complete only when its data is valid and saved, not merely opened.
              1: !settingsDirty && !!draftForm.name.trim() && !!draftForm.effectiveFrom && !!draftForm.effectiveTo && draftForm.effectiveFrom <= draftForm.effectiveTo,
              2: !!chosen?.length && !dirtyGroups.length,
              3: !dirtyTeachers.length,
              4: !dirtyRooms.length,
              5: !!draftRow && draftRow.status === "published",
            }} />
          <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_260px]">
            <div className="min-w-0">
              <h2 ref={headingRef} tabIndex={-1} className="mb-3 text-[19px] font-semibold tracking-tight outline-none">
                <span className="mr-2 text-slate-500 tabular-nums">0{step}</span>{t(`gen.step.${step}` as MessageKey)}
              </h2>
              <p className="sr-only" aria-live="polite">{t("gen.w.stepOf").replace("{n}", String(step))}: {t(`gen.step.${step}` as MessageKey)}</p>
              {step === 1 && <StepSettings c={ctx} />}
              {step === 2 && <StepGroups c={ctx} />}
              {step === 3 && <StepTeachers c={ctx} />}
              {step === 4 && <StepRooms c={ctx} />}
              {step === 5 && (
                <StepGenerate c={ctx} unsaved={unsaved} drafts={drafts} openDraft={openDraft}>
                  <div ref={draftsRef} className="scroll-mt-24">
                    <DraftList drafts={drafts.data} openId={openId} open={setOpenId} />
                  </div>
                  {openId && <DraftView key={openId} id={openId} r={ctx.r} stale={stale} goToStep={go} onChanged={() => { drafts.reload(); res.reload(); }} />}
                </StepGenerate>
              )}
            </div>
            <Summary c={ctx} selected={selected.length} unsaved={unsaved} go={go} />
          </div>
          <div className="fixed inset-x-0 bottom-0 z-10 border-t border-line bg-white/95 backdrop-blur lg:left-[var(--sidebar-w,222px)]">
            <div className="mx-auto flex max-w-[1490px] items-center gap-2 px-3 py-3 sm:px-6">
              <Button variant="secondary" disabled={step === 1} onClick={() => go(step - 1)}>‹ {t("gen.w.back")}</Button>
              <span className="min-w-0 flex-1 truncate text-center text-xs text-slate-600" aria-live="polite">
                {unsaved ? <span className="font-medium text-[#9a5507]">● {unsaved} {t("gen.w.unsavedShort")}</span> : <span className="text-green-800">✓ {t("gen.w.allSaved")}</span>}
              </span>
              {step === 1 && settingsDirty && <Button variant="secondary" onClick={() => void saveSettings(settingsEdit!)}>{t("gen.w.saveRules")}</Button>}
              {step < 5 && <Button onClick={() => go(step + 1)}>{t("gen.w.next")} ›</Button>}
            </div>
          </div>
        </>
      )}
    </div>
  );
}

interface Ctx {
  r: R; chosen: string[]; setChosen: (v: string[]) => void;
  draftForm: { name: string; effectiveFrom: string; effectiveTo: string }; setDraftForm: (v: { name: string; effectiveFrom: string; effectiveTo: string }) => void;
  settingsEdit: Settings | null; setSettingsEdit: (v: Settings | null) => void;
  groupEdits: Record<string, GroupVals>; setGroupEdits: React.Dispatch<React.SetStateAction<Record<string, GroupVals>>>;
  teacherEdits: Record<string, TeacherVals>; setTeacherEdits: React.Dispatch<React.SetStateAction<Record<string, TeacherVals>>>;
  roomEdits: Record<string, string>; setRoomEdits: React.Dispatch<React.SetStateAction<Record<string, string>>>;
  saves: Record<string, SaveState>; saveGroup: (g: Group) => Promise<void>; saveTeacher: (x: Teacher) => Promise<void>; saveRoom: (id: string, eq: string) => Promise<void>; saveSettings: (v: Settings) => Promise<void>;
  settingsDirty: boolean; dirtyGroups: Group[]; dirtyTeachers: Teacher[]; dirtyRooms: R["rooms"]; go: (s: number) => void;
  focusGroup: string | null; setFocusGroup: (id: string | null) => void;
}

function Stepper({ step, visited, go, issues, complete }: { step: number; visited: Set<number>; go: (s: number) => void; issues: Record<number, number>; complete: Record<number, boolean> }) {
  const { t } = useSession();
  return (
    <nav aria-label={t("gen.w.steps")} className="rounded-[15px] border border-line bg-white p-2 shadow-sm">
      <div className="flex items-center gap-3 px-2 py-1 md:hidden">
        <span className="text-sm font-semibold">{t("gen.w.stepOf").replace("{n}", String(step))}</span>
        <span className="min-w-0 flex-1 truncate text-sm text-slate-600">{t(`gen.step.${step}` as MessageKey)}</span>
      </div>
      <div className="mx-2 mb-1 h-1.5 rounded-full bg-slate-100 md:hidden" aria-hidden="true"><div className="h-1.5 rounded-full bg-brand" style={{ width: `${step * 20}%` }} /></div>
      <ol className="flex gap-1 overflow-x-auto md:grid md:grid-cols-5">
        {STEPS.map((s) => {
          const current = s === step, seen = visited.has(s) && !current;
          const done = seen && !!complete[s] && !issues[s], open = seen && !done;
          return (
            <li key={s} className="min-w-0 flex-none md:flex-auto">
              <button type="button" onClick={() => go(s)} aria-current={current ? "step" : undefined}
                className={`flex min-h-11 w-full items-center gap-2.5 rounded-xl px-2.5 py-2 text-left transition-colors ${current ? "bg-blue-50" : "hover:bg-slate-50"}`}>
                <span className={`grid size-8 flex-none place-items-center rounded-full text-xs font-bold tabular-nums ${current ? "bg-brand text-white" : done ? "bg-[#e4f8ef] text-[#067a52]" : open ? "bg-[#fff1dc] text-[#9a5507]" : "bg-slate-100 text-slate-600"}`}>
                  {done ? "✓" : open ? "!" : `0${s}`}
                </span>
                <span className="hidden min-w-0 md:block">
                  <span className={`block truncate text-[13px] ${current ? "font-semibold text-slate-900" : "text-slate-700"}`}>{t(`gen.step.${s}` as MessageKey)}</span>
                  <span className="block text-[11px] text-slate-500">
                    {current ? t("gen.w.current") : done ? t("gen.w.complete") : open ? t("gen.w.incomplete") : t("gen.w.notVisited")}{issues[s] ? ` · ${issues[s]} ${t("gen.w.unsavedShort")}` : ""}
                  </span>
                </span>
                <span className="sr-only md:hidden">{t(`gen.step.${s}` as MessageKey)}</span>
              </button>
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

function Summary({ c, selected, unsaved, go }: { c: Ctx; selected: number; unsaved: number; go: (s: number) => void }) {
  const { t } = useSession();
  const f = useFormat();
  const s = c.settingsEdit ?? c.r.settings;
  const body = (
    <dl className="flex flex-col gap-2.5 text-sm">
      <Row k={t("gen.w.period")} v={c.draftForm.effectiveFrom && c.draftForm.effectiveTo ? `${f.date(c.draftForm.effectiveFrom)} – ${f.date(c.draftForm.effectiveTo)}` : "—"} onClick={() => go(1)} />
      <Row k={t("gen.w.hours")} v={`${s.dayStart}–${s.dayEnd} · ${s.days.length} ${t("gen.w.daysShort")}`} onClick={() => go(1)} />
      <Row k={t("gen.groups")} v={`${selected} / ${c.r.groups.length}`} onClick={() => go(2)} />
      <Row k={t("gen.teachers")} v={String(c.r.teachers.length)} onClick={() => go(3)} />
      <Row k={t("gen.rooms")} v={String(c.r.rooms.length)} onClick={() => go(4)} />
      <Row k={t("gen.w.unsaved")} v={unsaved ? `● ${unsaved}` : "0"} tone={unsaved ? "text-[#9a5507]" : undefined} onClick={() => go(5)} />
    </dl>
  );
  return (
    <>
      <aside aria-label={t("gen.w.summary")} className="hidden rounded-[15px] border border-line bg-white p-4 shadow-sm xl:sticky xl:top-20 xl:block">
        <h2 className="mb-3 text-[15px] font-semibold">{t("gen.w.summary")}</h2>{body}
      </aside>
      <details className="rounded-[15px] border border-line bg-white p-4 shadow-sm xl:hidden">
        <summary className="cursor-pointer text-[15px] font-semibold">{t("gen.w.summary")} · {selected} {t("gen.groups").toLowerCase()}{unsaved ? ` · ● ${unsaved}` : ""}</summary>
        <div className="mt-3">{body}</div>
      </details>
    </>
  );
}
function Row({ k, v, tone, onClick }: { k: string; v: string; tone?: string; onClick: () => void }) {
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line-soft pb-2 last:border-0">
      <dt className="text-slate-600">{k}</dt>
      <dd><button type="button" onClick={onClick} className={`text-right font-semibold tabular-nums hover:underline ${tone ?? "text-slate-900"}`}>{v}</button></dd>
    </div>
  );
}

function SaveStatus({ s, dirty }: { s?: SaveState; dirty: boolean }) {
  const { t } = useSession();
  const text = s?.state === "saving" ? <span className="text-slate-600">{t("gen.w.saving")}</span>
    : s?.state === "failed" ? <span className="text-red-800">✕ {t("gen.w.failed")}</span>
    : dirty ? <span className="text-[#9a5507]">● {t("gen.w.unsavedOne")}</span>
    : s?.state === "saved" ? <span className="text-green-800">✓ {t("gen.w.saved")}</span> : null;
  return <span role="status" className="text-xs font-medium">{text}</span>;
}

function Panel({ title, note, children }: { title: string; note?: ReactNode; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-4 rounded-[15px] border border-line bg-white p-4 shadow-sm sm:p-5">
      <div>
        <h3 className="text-[16px] font-semibold">{title}</h3>
        {note && <p className="mt-1 text-[13px] text-slate-600">{note}</p>}
      </div>
      {children}
    </section>
  );
}

// ---------------------------------------------------------------- step 1
function StepSettings({ c }: { c: Ctx }) {
  const { t } = useSession();
  const wd = useWeekdays();
  const v = c.settingsEdit ?? c.r.settings;
  const set = (next: Partial<Settings>) => c.setSettingsEdit({ ...v, ...next });
  return (
    <div className="flex flex-col gap-4">
      <Panel title={t("gen.w.draftFields")} note={t("gen.w.draftFieldsNote")}>
        <div className="grid gap-3 md:grid-cols-3">
          <Field label={t("gen.name")}><Input required value={c.draftForm.name} onChange={(e) => c.setDraftForm({ ...c.draftForm, name: e.target.value })} /></Field>
          <Field label={t("gen.from")}><DateInput required value={c.draftForm.effectiveFrom} onChange={(e) => c.setDraftForm({ ...c.draftForm, effectiveFrom: e.target.value })} /></Field>
          <Field label={t("gen.to")}><DateInput required value={c.draftForm.effectiveTo} min={c.draftForm.effectiveFrom || undefined} onChange={(e) => c.setDraftForm({ ...c.draftForm, effectiveTo: e.target.value })} /></Field>
        </div>
        <p className="text-xs text-slate-600">{t("gen.w.campusNote")}</p>
      </Panel>
      <Panel title={t("gen.settings")} note={<><Icon name="info" size={15} className="mr-1 inline align-[-3px]" />{t("gen.w.rulesNote")}</>}>
        <form className="flex flex-col gap-4" onSubmit={(e) => { e.preventDefault(); void c.saveSettings(v); }}>
          <fieldset className="flex flex-wrap gap-2 text-sm"><legend className="mb-2 text-[13px] font-medium text-slate-800">{t("gen.days")}</legend>
            {[1, 2, 3, 4, 5, 6, 7].map((d) => (
              <label key={d} className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 ${v.days.includes(d) ? "border-blue-300 bg-blue-50" : "border-line"}`}>
                <input type="checkbox" checked={v.days.includes(d)} onChange={(e) => set({ days: e.target.checked ? [...v.days, d].sort() : v.days.filter((x) => x !== d) })} />{wd(d)}
              </label>
            ))}
          </fieldset>
          <div className="grid gap-3 sm:grid-cols-3">
            <Field label={t("gen.dayStart")}><TimeInput value={v.dayStart} onChange={(e) => set({ dayStart: e.target.value })} /></Field>
            <Field label={t("gen.dayEnd")}><TimeInput value={v.dayEnd} onChange={(e) => set({ dayEnd: e.target.value })} /></Field>
            <Field label={t("gen.travel")}><Input type="number" min={0} max={240} value={v.travelMinutes} onChange={(e) => set({ travelMinutes: Number(e.target.value) })} /></Field>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" variant={c.settingsDirty ? "primary" : "secondary"} disabled={c.saves.settings?.state === "saving"}>{t("gen.w.saveRules")}</Button>
            {c.settingsDirty && <Button type="button" variant="ghost" onClick={() => c.setSettingsEdit(null)}>{t("gen.w.discardEdits")}</Button>}
            <SaveStatus s={c.saves.settings} dirty={c.settingsDirty} />
          </div>
          {c.saves.settings?.state === "failed" && <ErrorBox message={c.saves.settings.error!} />}
        </form>
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- step 2
function StepGroups({ c }: { c: Ctx }) {
  const { t } = useSession();
  const [q, setQ] = useState("");
  const [campus, setCampus] = useState("");
  const [open, setOpen] = useState<string | null>(c.focusGroup);
  useEffect(() => { if (c.focusGroup) { setOpen(c.focusGroup); c.setFocusGroup(null); } }, [c]);
  const campuses = [...new Set(c.r.groups.map((g) => g.campusName))];
  const needle = q.trim().toLowerCase();
  const visible = c.r.groups.filter((g) => (!campus || g.campusName === campus) && (!needle || `${g.name} ${g.programName}`.toLowerCase().includes(needle)));
  const eligible = visible.filter((g) => !g.hasUpcomingClasses);
  const teacherName = (id: string) => c.r.teachers.find((x) => x.id === id)?.name;
  return (
    <Panel title={t("gen.w.groupsTitle")} note={t("gen.w.groupsNote")}>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t("common.search")}><Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("gen.w.searchGroups")} /></Field>
        {campuses.length > 1 && <Field label={t("students.campus")}><Select value={campus} onChange={(e) => setCampus(e.target.value)}><option value="">{t("gen.w.all")}</option>{campuses.map((x) => <option key={x}>{x}</option>)}</Select></Field>}
        <div className="flex flex-wrap items-center gap-2 pb-0.5">
          <Badge tone="blue">{c.chosen.length} {t("gen.w.selected")}</Badge>
          <Button variant="secondary" onClick={() => c.setChosen([...new Set([...c.chosen, ...eligible.map((g) => g.id)])])} disabled={!eligible.length}>{t("gen.w.selectVisible")} ({eligible.length})</Button>
          <Button variant="ghost" onClick={() => c.setChosen([])} disabled={!c.chosen.length}>{t("gen.w.clear")}</Button>
        </div>
      </div>
      {!visible.length ? <Empty /> : (
        <ul className="flex flex-col divide-y divide-line-soft rounded-xl border border-line">
          {visible.map((g) => {
            const v = c.groupEdits[g.id] ?? groupBase(g);
            const setV = (next: Partial<GroupVals>) => c.setGroupEdits((s) => ({ ...s, [g.id]: { ...v, ...next } }));
            const dirty = c.dirtyGroups.includes(g);
            const st = c.saves[`g:${g.id}`];
            const isOpen = open === g.id;
            return (
              <li key={g.id} className="p-3">
                <div className="flex flex-wrap items-center gap-3">
                  <input type="checkbox" className="size-4" aria-label={`${t("gen.w.include")} ${g.name}`} checked={c.chosen.includes(g.id)}
                    onChange={(e) => c.setChosen(e.target.checked ? [...c.chosen, g.id] : c.chosen.filter((x) => x !== g.id))} />
                  <div className="min-w-0 flex-1 basis-56">
                    <div className="font-medium break-words text-slate-900">{g.name}</div>
                    <div className="text-xs text-slate-600">{g.programName} · {g.campusName} · {g.capacity} {t("gen.w.students")}</div>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5 text-xs">
                    <Badge>{v.sessionsPerWeek}× {v.sessionMinutes} min</Badge>
                    <Badge>{v.teacherId ? teacherName(v.teacherId) : t("gen.anyQualified")}</Badge>
                    {g.hasUpcomingClasses && <Badge tone="amber">⚠ {t("gen.hasClasses")}</Badge>}
                  </div>
                  <SaveStatus s={st} dirty={dirty} />
                  <Button variant="secondary" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : g.id)}>{isOpen ? t("adm.close") : t("gen.edit")}</Button>
                </div>
                {isOpen && (
                  <form className="mt-3 grid gap-3 rounded-xl bg-slate-50 p-3 sm:grid-cols-2 lg:grid-cols-3" aria-label={g.name}
                    onSubmit={(e) => { e.preventDefault(); void c.saveGroup(g); }}>
                    <Field label={t("gen.perWeek")}><Input aria-label={`${g.name} ${t("gen.perWeek")}`} type="number" min={1} max={6} value={v.sessionsPerWeek} onChange={(e) => setV({ sessionsPerWeek: Number(e.target.value) })} /></Field>
                    <Field label={t("gen.minutes")}><Input aria-label={`${g.name} ${t("gen.minutes")}`} type="number" min={30} step={15} value={v.sessionMinutes} onChange={(e) => setV({ sessionMinutes: Number(e.target.value) })} /></Field>
                    <Field label={t("gen.needs")} hint={t("gen.w.commaHint")}><Input aria-label={`${g.name} ${t("gen.needs")}`} value={v.equipment} onChange={(e) => setV({ equipment: e.target.value })} /></Field>
                    <Field label={`${t("gen.prefer")}: ${t("gen.from")}`} hint={t("gen.w.preferHint")}><TimeInput aria-label={`${g.name} ${t("gen.from")}`} value={v.from} onChange={(e) => setV({ from: e.target.value })} /></Field>
                    <Field label={`${t("gen.prefer")}: ${t("gen.to")}`}><TimeInput aria-label={`${g.name} ${t("gen.to")}`} value={v.to} onChange={(e) => setV({ to: e.target.value })} /></Field>
                    <Field label={t("gen.fixedTeacher")}><Select aria-label={`${g.name} ${t("gen.fixedTeacher")}`} value={v.teacherId} onChange={(e) => setV({ teacherId: e.target.value })}><option value="">{t("gen.anyQualified")}</option>{c.r.teachers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
                    <div className="flex flex-wrap items-center gap-2 sm:col-span-2 lg:col-span-3">
                      <Button type="submit" disabled={st?.state === "saving"}>{t("gen.save")}</Button>
                      {dirty && <Button type="button" variant="ghost" onClick={() => c.setGroupEdits(({ [g.id]: _, ...rest }) => rest)}>{t("gen.w.discardEdits")}</Button>}
                    </div>
                    {st?.state === "failed" && <div className="sm:col-span-2 lg:col-span-3"><ErrorBox message={st.error!} onRetry={() => void c.saveGroup(g)} /></div>}
                  </form>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

// ---------------------------------------------------------------- step 3
function availabilitySummary(v: TeacherVals, days: number[], t: (k: MessageKey) => string, wd: (d: number) => string) {
  const windows = days.filter((d) => v.avail[d]?.from && v.avail[d]?.to);
  if (!windows.length) return t("gen.w.availAll");
  return windows.map((d) => `${wd(d)} ${v.avail[d]!.from}–${v.avail[d]!.to}`).join(" · ");
}

function StepTeachers({ c }: { c: Ctx }) {
  const { t } = useSession();
  const wd = useWeekdays();
  const [q, setQ] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const needle = q.trim().toLowerCase();
  const progName = (id: string) => c.r.programs.find((p) => p.id === id)?.name ?? id;
  const visible = c.r.teachers.filter((x) => !needle || `${x.name} ${x.programIds.map(progName).join(" ")}`.toLowerCase().includes(needle));
  return (
    <Panel title={t("gen.w.teachersTitle")} note={t("gen.w.teachersNote")}>
      <Field label={t("common.search")}><Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("gen.w.searchTeachers")} className="max-w-md" /></Field>
      {!visible.length ? <Empty /> : (
        <ul className="grid gap-3">
          {visible.map((x) => {
            const v = c.teacherEdits[x.id] ?? teacherBase(x);
            const setV = (next: Partial<TeacherVals>) => c.setTeacherEdits((s) => ({ ...s, [x.id]: { ...v, ...next } }));
            const dirty = c.dirtyTeachers.includes(x);
            const st = c.saves[`t:${x.id}`];
            const isOpen = open === x.id;
            return (
              <li key={x.id} className="rounded-xl border border-line p-3" aria-label={x.name}>
                <div className="flex flex-wrap items-center gap-3">
                  <span aria-hidden="true" className="grid size-9 flex-none place-items-center rounded-full bg-blue-50 text-xs font-bold text-blue-800">{x.name.split(/\s+/).slice(0, 2).map((w) => w[0]).join("")}</span>
                  <div className="min-w-0 flex-1 basis-60">
                    <div className="font-medium">{x.name}</div>
                    <div className="text-xs text-slate-600">{v.programs.length ? v.programs.map(progName).join(", ") : t("gen.w.noPrograms")} · {v.max ? `${v.max} h/${t("gen.w.week")}` : t("gen.w.noMax")}</div>
                    <div className="text-xs text-slate-600">{availabilitySummary(v, c.r.settings.days, t, wd)}{v.avoid.length ? ` · ${t("gen.avoid")}: ${v.avoid.map(wd).join(", ")}` : ""}</div>
                  </div>
                  <SaveStatus s={st} dirty={dirty} />
                  <Button variant="secondary" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : x.id)}>{isOpen ? t("adm.close") : t("gen.edit")}</Button>
                </div>
                {isOpen && <TeacherEditor x={x} v={v} setV={setV} c={c} dirty={dirty} st={st} />}
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

function TeacherEditor({ x, v, setV, c, dirty, st }: { x: Teacher; v: TeacherVals; setV: (n: Partial<TeacherVals>) => void; c: Ctx; dirty: boolean; st?: SaveState }) {
  const { t } = useSession();
  const wd = useWeekdays();
  const days = c.r.settings.days;
  const [copy, setCopy] = useState<{ from: number; to: number[] } | null>(null);
  const [confirmCopy, setConfirmCopy] = useState(false);
  const anyWindow = days.some((d) => v.avail[d]?.from && v.avail[d]?.to);
  const dayState = (d: number) => {
    const a = v.avail[d];
    if (a?.from && a?.to) return { text: `${a.from}–${a.to}`, tone: "text-slate-900" };
    if (a?.from || a?.to) return { text: t("gen.w.partialIgnored"), tone: "text-[#9a5507]" };
    return anyWindow ? { text: t("gen.w.notInWindows"), tone: "text-slate-600" } : { text: t("gen.w.allDay"), tone: "text-green-800" };
  };
  const setDay = (d: number, k: "from" | "to", val: string) => setV({ avail: { ...v.avail, [d]: { from: v.avail[d]?.from ?? "", to: v.avail[d]?.to ?? "", [k]: val } } });
  const applyCopy = () => {
    if (!copy) return;
    const src = v.avail[copy.from] ?? { from: "", to: "" };
    setV({ avail: { ...v.avail, ...Object.fromEntries(copy.to.map((d) => [d, { ...src }])) } });
    setCopy(null); setConfirmCopy(false);
  };
  return (
    <form className="mt-3 flex flex-col gap-4 rounded-xl bg-slate-50 p-3" aria-label={`${x.name} ${t("gen.availability")}`} onSubmit={(e) => { e.preventDefault(); void c.saveTeacher(x); }}>
      <fieldset className="flex flex-wrap gap-2 text-sm"><legend className="mb-2 text-[13px] font-medium">{t("gen.programs")}</legend>
        {c.r.programs.map((p) => (
          <label key={p.id} className="flex min-h-9 items-center gap-2 rounded-lg border border-line bg-white px-3">
            <input type="checkbox" checked={v.programs.includes(p.id)} onChange={(e) => setV({ programs: e.target.checked ? [...v.programs, p.id] : v.programs.filter((y) => y !== p.id) })} />{p.name}
          </label>
        ))}
      </fieldset>
      <Field label={t("gen.maxHours")} hint={t("gen.w.maxHint")}><Input className="w-28" inputMode="decimal" value={v.max} onChange={(e) => setV({ max: e.target.value })} /></Field>
      <div>
        <h4 className="text-[13px] font-medium">{t("gen.w.availTitle")}</h4>
        <p className="mt-1 text-xs text-slate-600">{t("gen.w.availRule")}</p>
        <div className="mt-2 hidden grid-cols-[110px_100px_100px_minmax(0,1fr)_120px] gap-x-3 px-2 pb-1 text-[11.5px] font-semibold uppercase tracking-wide text-slate-600 md:grid" aria-hidden="true">
          <span>{t("gen.w.day")}</span><span>{t("gen.from")}</span><span>{t("gen.to")}</span><span>{t("gen.w.availability")}</span><span>{t("gen.w.preferAvoid")}</span>
        </div>
        <div className="flex flex-col gap-2 md:gap-0">
          {days.map((d) => {
            const s = dayState(d);
            return (
              <div key={d} className="grid grid-cols-2 items-center gap-2 rounded-lg border border-line bg-white p-2 md:grid-cols-[110px_100px_100px_minmax(0,1fr)_120px] md:gap-x-3 md:rounded-none md:border-0 md:border-b md:bg-transparent">
                <span className="col-span-2 font-medium md:col-span-1">{wd(d)}</span>
                <label className="flex flex-col text-xs md:block"><span className="md:sr-only">{t("gen.from")}</span>
                  <TimeInput aria-label={`${x.name} ${wd(d)} ${t("gen.from")}`} value={v.avail[d]?.from ?? ""} onChange={(e) => setDay(d, "from", e.target.value)} /></label>
                <label className="flex flex-col text-xs md:block"><span className="md:sr-only">{t("gen.to")}</span>
                  <TimeInput aria-label={`${x.name} ${wd(d)} ${t("gen.to")}`} value={v.avail[d]?.to ?? ""} onChange={(e) => setDay(d, "to", e.target.value)} /></label>
                <span className={`col-span-2 text-xs md:col-span-1 ${s.tone}`}>{s.text}</span>
                <label className="col-span-2 flex min-h-9 items-center gap-2 text-sm md:col-span-1">
                  <input type="checkbox" checked={v.avoid.includes(d)} onChange={(e) => setV({ avoid: e.target.checked ? [...v.avoid, d] : v.avoid.filter((y) => y !== d) })} />
                  <span>{t("gen.w.avoidShort")}</span>
                </label>
              </div>
            );
          })}
        </div>
        <p className="mt-2 text-xs text-slate-600">{t("gen.w.avoidNote")}</p>
      </div>
      <div className="flex flex-col gap-2 rounded-lg border border-dashed border-line p-3 text-sm">
        {!copy ? (
          <Button type="button" variant="ghost" className="self-start" onClick={() => setCopy({ from: days[0]!, to: [] })}>{t("gen.w.copyDays")}</Button>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-3">
              <Field label={t("gen.w.copyFrom")}><Select value={copy.from} onChange={(e) => setCopy({ ...copy, from: Number(e.target.value) })}>{days.map((d) => <option key={d} value={d}>{wd(d)}</option>)}</Select></Field>
              <fieldset className="flex flex-wrap gap-2"><legend className="mb-1 text-[13px] font-medium">{t("gen.w.copyTo")}</legend>
                {days.filter((d) => d !== copy.from).map((d) => (
                  <label key={d} className="flex items-center gap-1.5"><input type="checkbox" checked={copy.to.includes(d)} onChange={(e) => setCopy({ ...copy, to: e.target.checked ? [...copy.to, d] : copy.to.filter((y) => y !== d) })} />{wd(d)}</label>
                ))}
              </fieldset>
            </div>
            {confirmCopy ? (
              <div role="alert" className="flex flex-wrap items-center gap-2 text-[#7a4505]">
                {t("gen.w.copyOverwrite")}
                <Button type="button" onClick={applyCopy}>{t("common.confirm")}</Button>
                <Button type="button" variant="secondary" onClick={() => setConfirmCopy(false)}>{t("common.cancel")}</Button>
              </div>
            ) : (
              <div className="flex gap-2">
                <Button type="button" variant="secondary" disabled={!copy.to.length}
                  onClick={() => (copy.to.some((d) => v.avail[d]?.from || v.avail[d]?.to) ? setConfirmCopy(true) : applyCopy())}>{t("gen.w.copyApply")}</Button>
                <Button type="button" variant="ghost" onClick={() => setCopy(null)}>{t("common.cancel")}</Button>
              </div>
            )}
            <p className="text-xs text-slate-600">{t("gen.w.copyNote")}</p>
          </>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={st?.state === "saving"}>{t("gen.save")}</Button>
        {dirty && <Button type="button" variant="ghost" onClick={() => c.setTeacherEdits(({ [x.id]: _, ...rest }) => rest)}>{t("gen.w.discardEdits")}</Button>}
        <span className="text-xs text-slate-600">{t("gen.w.noLeaveHere")}</span>
      </div>
      {st?.state === "failed" && <ErrorBox message={st.error!} onRetry={() => void c.saveTeacher(x)} />}
    </form>
  );
}

// ---------------------------------------------------------------- step 4
function StepRooms({ c }: { c: Ctx }) {
  const { t } = useSession();
  const [q, setQ] = useState("");
  const [campus, setCampus] = useState("");
  const campuses = [...new Set(c.r.rooms.map((x) => x.campusName))];
  const needle = q.trim().toLowerCase();
  const rooms = c.r.rooms.filter((x) => (!campus || x.campusName === campus) && (!needle || `${x.name} ${x.equipment.join(" ")}`.toLowerCase().includes(needle)));
  // Reliable comparisons only: selected groups vs saved rooms on the same campus. The solver decides feasibility.
  const selected = c.r.groups.filter((g) => c.chosen.includes(g.id));
  const issues = useMemo(() => selected.flatMap((g) => {
    const onCampus = c.r.rooms.filter((x) => x.campusName === g.campusName);
    const out: { g: Group; text: string }[] = [];
    if (!onCampus.length) out.push({ g, text: `${t("gen.reason.no_room_on_campus")} ${g.campusName}` });
    else if (!onCampus.some((x) => x.capacity >= g.capacity)) out.push({ g, text: `${t("gen.reason.no_room_with_capacity")} ${g.capacity}` });
    const eq = (c.groupEdits[g.id] ? csv(c.groupEdits[g.id]!.equipment) : g.requiredEquipment);
    const missing = eq.filter((e) => !onCampus.some((x) => x.equipment.map((y) => y.toLowerCase()).includes(e.toLowerCase())));
    if (missing.length) out.push({ g, text: `${t("gen.reason.no_room_with_equipment")} ${missing.join(", ")}` });
    return out;
  }), [selected, c.r.rooms, c.groupEdits, t]);
  return (
    <div className="flex flex-col gap-4">
      {issues.length > 0 && (
        <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="font-semibold">{t("gen.w.mismatchTitle")}</p>
          <ul className="mt-1 flex flex-col gap-1">
            {issues.map((i, k) => (
              <li key={k}>{i.g.name} ({i.g.campusName}): {i.text}
                <button type="button" className="ml-2 font-medium text-blue-800 underline" onClick={() => { c.setFocusGroup(i.g.id); c.go(2); }}>{t("gen.w.openGroup")}</button></li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-slate-700">{t("gen.w.mismatchNote")}</p>
        </div>
      )}
      <Panel title={t("gen.rooms")} note={t("gen.w.roomsNote")}>
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t("common.search")}><Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("gen.w.searchRooms")} /></Field>
          {campuses.length > 1 && <Field label={t("students.campus")}><Select value={campus} onChange={(e) => setCampus(e.target.value)}><option value="">{t("gen.w.all")}</option>{campuses.map((x) => <option key={x}>{x}</option>)}</Select></Field>}
        </div>
        {!rooms.length ? <Empty /> : campuses.filter((cn) => rooms.some((x) => x.campusName === cn)).map((cn) => (
          <section key={cn} aria-label={cn}>
            <h4 className="mb-2 text-[13px] font-semibold uppercase tracking-wide text-slate-600">{cn}</h4>
            <ul className="flex flex-col divide-y divide-line-soft rounded-xl border border-line">
              {rooms.filter((x) => x.campusName === cn).map((x) => {
                const eq = c.roomEdits[x.id] ?? x.equipment.join(", ");
                const dirty = c.dirtyRooms.includes(x);
                const st = c.saves[`r:${x.id}`];
                return (
                  <li key={x.id}>
                    <form className="flex flex-wrap items-end gap-3 p-3" onSubmit={(e) => { e.preventDefault(); void c.saveRoom(x.id, eq); }}>
                      <div className="min-w-0 basis-40"><div className="font-medium">{x.name}</div><div className="text-xs text-slate-600">{t("gen.w.capacity")}: {x.capacity}</div></div>
                      <div className="min-w-0 flex-1 basis-60"><Field label={t("gen.equipment")}><Input aria-label={`${x.name} ${t("gen.equipment")}`} value={eq} onChange={(e) => c.setRoomEdits((s) => ({ ...s, [x.id]: e.target.value }))} /></Field></div>
                      <div className="flex items-center gap-2">
                        <SaveStatus s={st} dirty={dirty} />
                        <Button type="submit" variant="secondary" disabled={st?.state === "saving"}>{t("gen.save")}</Button>
                        {dirty && <Button type="button" variant="ghost" onClick={() => c.setRoomEdits(({ [x.id]: _, ...rest }) => rest)}>{t("gen.w.discardEdits")}</Button>}
                      </div>
                      {st?.state === "failed" && <div className="w-full"><ErrorBox message={st.error!} onRetry={() => void c.saveRoom(x.id, eq)} /></div>}
                    </form>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
      </Panel>
    </div>
  );
}

// ---------------------------------------------------------------- step 5
function StepGenerate({ c, unsaved, drafts, openDraft, children }: {
  c: Ctx; unsaved: number; drafts: { data: DraftRow[] | null; reload: () => void }; openDraft: (id: string) => void; children: ReactNode;
}) {
  const { t } = useSession();
  const f = useFormat();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  // DEF-14: one idempotency key per intended draft. A retry of the same request reuses it, so the server
  // returns the draft it already made instead of a duplicate; any change of the request starts a new key.
  const idem = useRef<{ sig: string; key: string } | null>(null);
  const s = c.r.settings;
  const missing = [!c.draftForm.name.trim() && t("gen.name"), !c.draftForm.effectiveFrom && t("gen.from"), !c.draftForm.effectiveTo && t("gen.to")].filter(Boolean) as string[];
  const blocked = busy || unsaved > 0 || missing.length > 0 || !c.chosen.length;

  const generate = async () => {
    if (inFlight.current || blocked) return; // one request per intentional click
    inFlight.current = true; setBusy(true); setError(null);
    const startedAt = new Date().toISOString();
    const body = { ...c.draftForm, groupIds: c.chosen, timeBudgetMs: 3000 };
    const sig = JSON.stringify(body);
    if (!idem.current || idem.current.sig !== sig) idem.current = { sig, key: crypto.randomUUID() };
    try {
      const d = await api<{ id: string }>("/v1/schedule/drafts", { body: { ...body, idempotencyKey: idem.current.key } });
      idem.current = null; // the next click is a new, intended draft
      drafts.reload(); openDraft(d.id);
    } catch (err) {
      setError((err as Error).message);
      // The request may have succeeded before the connection failed: reconcile before any retry.
      try {
        const list = await api<DraftRow[]>("/v1/schedule/drafts");
        const made = list.find((d) => d.name === c.draftForm.name.trim() && d.createdAt >= startedAt);
        drafts.reload();
        if (made) { setError(null); openDraft(made.id); }
        else setError(`${(err as Error).message} · ${t("gen.w.reconciled")}`);
      } catch { /* keep the original error */ }
    } finally { inFlight.current = false; setBusy(false); }
  };

  const pending: { label: string; step: number; discard: () => void }[] = [
    ...(c.settingsDirty ? [{ label: t("gen.settings"), step: 1, discard: () => c.setSettingsEdit(null) }] : []),
    ...c.dirtyGroups.map((g) => ({ label: `${t("gen.groups")}: ${g.name}`, step: 2, discard: () => c.setGroupEdits(({ [g.id]: _, ...rest }) => rest) })),
    ...c.dirtyTeachers.map((x) => ({ label: `${t("gen.teachers")}: ${x.name}`, step: 3, discard: () => c.setTeacherEdits(({ [x.id]: _, ...rest }) => rest) })),
    ...c.dirtyRooms.map((x) => ({ label: `${t("gen.rooms")}: ${x.name}`, step: 4, discard: () => c.setRoomEdits(({ [x.id]: _, ...rest }) => rest) })),
  ];
  const wd = useWeekdays();
  return (
    <div className="flex flex-col gap-4">
      <Panel title={t("gen.w.review")}>
        <dl className="grid gap-x-6 gap-y-2 text-sm sm:grid-cols-2">
          <ReviewRow k={t("gen.name")} v={c.draftForm.name || "—"} go={() => c.go(1)} />
          <ReviewRow k={t("gen.w.period")} v={c.draftForm.effectiveFrom && c.draftForm.effectiveTo ? `${f.date(c.draftForm.effectiveFrom)} – ${f.date(c.draftForm.effectiveTo)}` : "—"} go={() => c.go(1)} />
          <ReviewRow k={t("gen.days")} v={s.days.map(wd).join(", ")} go={() => c.go(1)} />
          <ReviewRow k={t("gen.w.hours")} v={`${s.dayStart}–${s.dayEnd} · ${t("gen.travel")}: ${s.travelMinutes}`} go={() => c.go(1)} />
          <ReviewRow k={t("gen.groups")} v={`${c.chosen.length} / ${c.r.groups.length}`} go={() => c.go(2)} />
          <ReviewRow k={t("gen.teachers")} v={String(c.r.teachers.length)} go={() => c.go(3)} />
          <ReviewRow k={t("gen.rooms")} v={String(c.r.rooms.length)} go={() => c.go(4)} />
        </dl>
        {missing.length > 0 && <p className="text-sm text-[#9a5507]">● {t("gen.w.missing")}: {missing.join(", ")} <button type="button" className="font-medium text-blue-800 underline" onClick={() => c.go(1)}>{t("gen.step.1")}</button></p>}
        {!c.chosen.length && <p className="text-sm text-[#9a5507]">● {t("gen.w.noGroups")} <button type="button" className="font-medium text-blue-800 underline" onClick={() => c.go(2)}>{t("gen.step.2")}</button></p>}
        {pending.length > 0 && (
          <div role="alert" className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm">
            <p className="font-semibold">{t("gen.w.staleInputs")}</p>
            <ul className="mt-1 flex flex-col gap-1">
              {pending.map((p, i) => (
                <li key={i} className="flex flex-wrap items-center gap-2">● {p.label}
                  <button type="button" className="font-medium text-blue-800 underline" onClick={() => c.go(p.step)}>{t("gen.w.openToSave")}</button>
                  <button type="button" className="font-medium text-slate-700 underline" onClick={p.discard}>{t("gen.w.discardEdits")}</button>
                </li>
              ))}
            </ul>
          </div>
        )}
        <form aria-label={t("gen.generate")} onSubmit={(e) => { e.preventDefault(); void generate(); }} className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={blocked} aria-busy={busy}>{busy ? t("gen.w.generating") : t("gen.generate")}</Button>
          <span className="text-xs text-slate-600">{t("gen.w.generateNote")}</span>
        </form>
        {error && <ErrorBox message={error} />}
      </Panel>
      {children}
    </div>
  );
}
function ReviewRow({ k, v, go }: { k: string; v: string; go: () => void }) {
  const { t } = useSession();
  return (
    <div className="flex items-baseline justify-between gap-3 border-b border-line-soft py-1.5">
      <dt className="text-slate-600">{k}</dt>
      <dd className="flex min-w-0 items-baseline gap-2 text-right"><span className="font-medium break-words tabular-nums">{v}</span><button type="button" onClick={go} className="text-xs text-blue-800 underline">{t("gen.w.goStep")}</button></dd>
    </div>
  );
}

function DraftList({ drafts, openId, open }: { drafts: DraftRow[] | null; openId: string | null; open: (id: string) => void }) {
  const { t } = useSession();
  const f = useFormat();
  if (!drafts) return <Loading />;
  return (
    <Panel title={`${t("gen.drafts")} (${drafts.length})`}>
      {!drafts.length ? <Empty /> : (
        <ul className="flex flex-col divide-y divide-line-soft rounded-xl border border-line">
          {drafts.map((d) => (
            <li key={d.id}>
              <button type="button" onClick={() => open(d.id)} aria-current={openId === d.id ? "true" : undefined}
                className={`flex w-full flex-wrap items-center gap-x-3 gap-y-1 p-3 text-left text-sm hover:bg-slate-50 ${openId === d.id ? "bg-blue-50" : ""}`}>
                <span className="min-w-0 flex-1 basis-40 font-medium">{d.name}</span>
                <span className="text-slate-600 tabular-nums">{f.date(d.effectiveFrom)} – {f.date(d.effectiveTo)}</span>
                <span className="tabular-nums">{d.placed} {t("gen.placed")}{d.unscheduled ? ` · ${d.unscheduled} ✗` : ""}</span>
                <Badge tone={d.status === "published" ? "green" : d.status === "draft" ? "blue" : "slate"}>{t(`gen.status.${d.status}` as MessageKey)}</Badge>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  );
}
