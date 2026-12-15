"use client";

import { useEffect, useState } from "react";
import type { MessageKey, Placement, Unscheduled, Violation } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, ErrorBox, Field, Loading, Select, Table, Tabs, TimeInput, useFormat } from "@/components/ui";
import { Icon } from "@/components/icons";

export interface GenResources {
  settings: { days: number[]; dayStart: string; dayEnd: string; travelMinutes: number };
  rooms: { id: string; name: string; capacity: number; campusName: string; equipment: string[] }[];
  teachers: { id: string; name: string; availability: { weekday: number; from: string; to: string }[]; maxWeeklyMinutes: number | null; avoidWeekdays: number[]; programIds: string[] }[];
  groups: { id: string; name: string; capacity: number; programId: string; programName: string; campusName: string; sessionsPerWeek: number; sessionMinutes: number; requiredEquipment: string[]; preferredWindows: { from: string; to: string }[]; teacherId: string | null; hasUpcomingClasses: boolean }[];
  programs: { id: string; name: string }[];
}
export interface Draft {
  id: string; name: string; status: string; effectiveFrom: string; effectiveTo: string; placements: Placement[]; unscheduled: Unscheduled[];
  skipped: { groupId: string; reason: string }[]; stats: { ms: number }; score: { total: number }; violations: Violation[];
  names: { groups: Record<string, { name: string; campus: string }>; teachers: Record<string, string>; rooms: Record<string, string> };
  /** DEF-13: computed by the server from a stored fingerprint of the inputs. */
  stale?: boolean; changedInputs?: string[];
  review?: { reviewedAt: string | null; reviewedBy: string | null; current: boolean };
  /** DEF-06: approved leave inside the period. */
  leave?: { teacherId: string; teacher: string; number: string; from: string; to: string; startTime: string | null; endTime: string | null }[];
}

/** Which wizard step holds the field a solver reason points at (1 settings, 2 groups, 3 teachers, 4 rooms). */
export const REASON_STEP: Record<string, number> = {
  no_qualified_teacher: 3, fixed_teacher_unknown: 2, no_room_on_campus: 4, no_room_with_capacity: 4, no_room_with_equipment: 4,
  teacher_not_available: 3, teacher_max_hours: 3, blocked_by_existing_classes: 1, session_longer_than_day: 1, teacher_busy: 3,
  room_busy: 4, group_already_that_day: 1, no_feasible_slot: 1, already_has_classes_in_period: 2,
};

/** True from 768px: one rendering (week columns or agenda) at a time, so content is never duplicated. */
function useWide() {
  const [wide, setWide] = useState(() => typeof window === "undefined" || window.matchMedia("(min-width: 768px)").matches);
  useEffect(() => {
    const m = window.matchMedia("(min-width: 768px)");
    const h = () => setWide(m.matches);
    m.addEventListener("change", h); h();
    return () => m.removeEventListener("change", h);
  }, []);
  return wide;
}

export function useWeekdays() {
  const { t } = useSession();
  return (d: number) => t(`weekday.${d}` as MessageKey);
}

export function reasonText(t: (k: MessageKey) => string, reason: string) {
  const [k, arg] = reason.split(/:(.*)/);
  return `${t(`gen.reason.${k}` as MessageKey)}${arg ? ` ${arg}` : ""}`;
}

const toMin = (hm: string) => { const [h, m] = hm.split(":").map(Number); return (h ?? 0) * 60 + (m ?? 0); };
const ACCENTS = ["#2864f4", "#0aa890", "#8856de", "#df8b15", "#e0527a", "#5f6e88"];

export function DraftView({ id, r, stale, onChanged, goToStep }: {
  id: string; r: GenResources; stale: boolean; onChanged: () => void; goToStep: (step: number) => void;
}) {
  const { t } = useSession();
  const f = useFormat();
  const wd = useWeekdays();
  const d = useApi<Draft>(`/v1/schedule/drafts/${id}`);
  const [edit, setEdit] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<"publish" | "discard" | null>(null);
  const [view, setView] = useState("week");
  const [filter, setFilter] = useState({ group: "", teacher: "", room: "" });
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setError(null); setBusy(true);
    try { await fn(); d.reload(); onChanged(); } catch (e) { setError((e as Error).message); d.reload(); } finally { setBusy(false); }
  };
  const wide = useWide();
  const x = d.data;
  if (!x) return d.error ? <ErrorBox message={d.error} onRetry={d.reload} /> : <Loading />;
  const bad = new Set(x.violations.flatMap((v) => v.placements));
  const days = r.settings.days;
  const rows = x.placements.map((p, i) => ({ p, i }))
    .filter(({ p }) => (!filter.group || p.groupId === filter.group) && (!filter.teacher || p.teacherId === filter.teacher) && (!filter.room || p.roomId === filter.room))
    .sort((a, b) => a.p.weekday - b.p.weekday || a.p.start.localeCompare(b.p.start));
  const groupColor = (gid: string) => ACCENTS[Object.keys(x.names.groups).indexOf(gid) % ACCENTS.length] ?? ACCENTS[0]!;
  const groupsInDraft = [...new Set(x.placements.map((p) => p.groupId))];
  const totalSessions = x.placements.length + x.unscheduled.length;
  const partial = x.unscheduled.length > 0 || x.skipped.length > 0;
  // An API older than V2.1 has no review step: keep its previous behaviour (publish after the confirmation).
  const reviewOk = x.review === undefined || x.review.current;

  const block = (p: Placement, i: number) => (
    <div className={`rounded-lg border-l-[3px] bg-white p-2 text-xs shadow-sm ${bad.has(i) ? "ring-2 ring-red-500" : ""}`} style={{ borderLeftColor: groupColor(p.groupId) }}>
      <b className="block tabular-nums">{p.start}–{p.end}</b>
      <span className="block font-medium break-words text-slate-900">{x.names.groups[p.groupId]?.name}</span>
      <span className="block break-words text-slate-600">{x.names.teachers[p.teacherId]}</span>
      <span className="block text-slate-600">{x.names.rooms[p.roomId]} · {x.names.groups[p.groupId]?.campus}</span>
      {bad.has(i) && <span className="mt-1 block font-medium text-red-800">⚠ {t("gen.w.violation")}</span>}
      {x.status === "draft" && <button type="button" className="mt-1 font-medium text-blue-800 underline" onClick={() => setEdit(i)}>{t("gen.edit")}</button>}
    </div>
  );

  return (
    <section aria-labelledby="draft-title" className="flex min-w-0 flex-col gap-4 rounded-[15px] border border-line bg-white p-4 shadow-sm sm:p-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 id="draft-title" className="text-[17px] font-semibold tracking-tight">{x.name}</h2>
          <p className="text-[13px] text-slate-600 tabular-nums">{f.date(x.effectiveFrom)} – {f.date(x.effectiveTo)}</p>
        </div>
        <Badge tone={x.status === "published" ? "green" : x.status === "draft" ? "blue" : "slate"}>{t(`gen.status.${x.status}` as MessageKey)}</Badge>
      </div>
      {(stale || x.stale) && x.status === "draft" && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-200 bg-[#fff8ec] p-3 text-sm text-[#7a4505]">
          <Icon name="alert" size={18} /> <span className="min-w-0 flex-1">{t("gen.w.stale")}
            {x.changedInputs?.length ? <> {t("gen.w.changedInputs")}: {x.changedInputs.map((k) => t(`gen.input.${k}` as MessageKey)).join(", ")}</> : null}</span>
        </div>
      )}
      {x.status === "draft" && !!x.leave?.length && (
        <div className="rounded-xl border border-line bg-slate-50 p-3 text-sm">
          <div className="font-semibold">{t("gen.w.leaveTitle")}</div>
          <ul className="mt-1 flex flex-col gap-0.5">
            {x.leave.map((l, i) => <li key={i} className="tabular-nums">{l.teacher}: {f.date(l.from)}{l.to !== l.from ? ` – ${f.date(l.to)}` : ""}{l.startTime ? ` · ${l.startTime}–${l.endTime}` : ""} ({l.number})</li>)}
          </ul>
        </div>
      )}
      {error && <ErrorBox message={error} />}
      <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
        <div className="rounded-xl bg-slate-50 px-3 py-2"><dt className="text-xs text-slate-600">{t("gen.w.placedOf")}</dt><dd className="text-lg font-bold tabular-nums">{x.placements.length} / {totalSessions}</dd></div>
        <div className="rounded-xl bg-slate-50 px-3 py-2"><dt className="text-xs text-slate-600">{t("gen.groups")}</dt><dd className="text-lg font-bold tabular-nums">{groupsInDraft.length}</dd></div>
        <div className="rounded-xl bg-slate-50 px-3 py-2"><dt className="text-xs text-slate-600">{t("gen.score")}</dt><dd className="text-lg font-bold tabular-nums">{x.score?.total ?? 0}</dd></div>
        <div className="rounded-xl bg-slate-50 px-3 py-2"><dt className="text-xs text-slate-600">{t("gen.time")}</dt><dd className="text-lg font-bold tabular-nums">{x.stats.ms} ms</dd></div>
      </dl>
      <p className="sr-only">{x.placements.length} {t("gen.placed")}</p>
      {partial && <p className="text-sm font-medium text-[#9a5507]">◐ {t("gen.w.partial")}</p>}

      <div className="flex flex-wrap items-end gap-3">
        <Tabs label={t("schedule.view")} value={view} onChange={setView} tabs={[{ id: "week", label: t("schedule.viewWeek") }, { id: "list", label: t("schedule.viewList") }]} />
        <Field label={t("gen.groups")}><Select value={filter.group} onChange={(e) => setFilter({ ...filter, group: e.target.value })}><option value="">{t("gen.w.all")}</option>{groupsInDraft.map((g) => <option key={g} value={g}>{x.names.groups[g]?.name}</option>)}</Select></Field>
        <Field label={t("gen.teachers")}><Select value={filter.teacher} onChange={(e) => setFilter({ ...filter, teacher: e.target.value })}><option value="">{t("gen.w.all")}</option>{Object.entries(x.names.teachers).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
        <Field label={t("gen.w.room")}><Select value={filter.room} onChange={(e) => setFilter({ ...filter, room: e.target.value })}><option value="">{t("gen.w.all")}</option>{Object.entries(x.names.rooms).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</Select></Field>
      </div>

      {view === "week" ? (
        wide ? (
          <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }} aria-label={x.name}>
            {days.map((day) => (
              <section key={day} aria-label={wd(day)} className="min-w-0 rounded-xl border border-line-soft bg-slate-50/70 p-1.5">
                <h3 className="px-1.5 pt-1 pb-2 text-xs font-semibold text-slate-700">{wd(day)}</h3>
                <div className="flex flex-col gap-1.5">{rows.filter(({ p }) => p.weekday === day).map(({ p, i }) => <div key={i}>{block(p, i)}</div>)}</div>
              </section>
            ))}
          </div>
        ) : (
          <ol className="flex flex-col gap-3">
            {days.filter((day) => rows.some(({ p }) => p.weekday === day)).map((day) => (
              <li key={day}>
                <h3 className="mb-1.5 text-[13px] font-semibold">{wd(day)}</h3>
                <div className="flex flex-col gap-1.5">{rows.filter(({ p }) => p.weekday === day).map(({ p, i }) => <div key={i}>{block(p, i)}</div>)}</div>
              </li>
            ))}
          </ol>
        )
      ) : (
        <Table head={[t("gen.w.day"), t("gen.w.time"), t("gen.w.duration"), t("gen.groups"), t("gen.teachers"), t("gen.w.room"), t("students.campus"), t("common.status"), ""]}>
          {rows.map(({ p, i }) => (
            <tr key={i}>
              <td className="whitespace-nowrap">{wd(p.weekday)}</td>
              <td className="whitespace-nowrap tabular-nums">{p.start}–{p.end}</td>
              <td className="tabular-nums">{toMin(p.end) - toMin(p.start)} min</td>
              <td className="font-medium">{x.names.groups[p.groupId]?.name}</td>
              <td>{x.names.teachers[p.teacherId]}</td>
              <td>{x.names.rooms[p.roomId]}</td>
              <td>{x.names.groups[p.groupId]?.campus}</td>
              <td>{bad.has(i) ? <Badge tone="red">⚠ {t("gen.w.violation")}</Badge> : <Badge tone="green">✓ {t("gen.w.ok")}</Badge>}</td>
              <td>{x.status === "draft" && <Button variant="ghost" onClick={() => setEdit(i)}>{t("gen.edit")}</Button>}</td>
            </tr>
          ))}
        </Table>
      )}

      {edit !== null && x.placements[edit] && <EditForm key={edit} draft={x} index={edit} r={r} onDone={() => setEdit(null)} run={run} />}

      {x.unscheduled.length > 0 && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 text-sm" role="alert">
          <div className="font-semibold">{t("gen.unscheduled")}</div>
          <ul className="mt-1 flex flex-col gap-1">
            {x.unscheduled.map((u, i) => (
              <li key={i}>
                {x.names.groups[u.groupId]?.name} ({t("gen.session")} {u.session + 1}): {u.reasons.map((re) => reasonText(t, re)).join("; ")}
                {[...new Set(u.reasons.map((re) => REASON_STEP[re.split(":")[0]!]).filter(Boolean))].map((s) => (
                  <button key={s} type="button" onClick={() => goToStep(s!)} className="ml-2 font-medium text-blue-800 underline">{t("gen.w.revisit")} {t(`gen.step.${s}` as MessageKey)}</button>
                ))}
              </li>
            ))}
          </ul>
        </div>
      )}
      {x.skipped.length > 0 && <p className="text-sm text-slate-700">{t("gen.skipped")}: {x.skipped.map((s) => `${x.names.groups[s.groupId]?.name} (${reasonText(t, s.reason)})`).join(", ")}</p>}

      {x.status === "draft" && (
        <div className="flex flex-col gap-3">
          {x.violations.length ? (
            <div className="rounded-xl border border-red-300 bg-red-50 p-3 text-sm" role="alert">
              <div className="font-semibold">{t("gen.violations")}</div>
              <ul className="list-disc pl-5">{x.violations.map((v, i) => <li key={i}>{v.message}</li>)}</ul>
            </div>
          ) : <p role="status" className="text-sm text-green-800">✓ {t("gen.noViolations")}</p>}
          {confirm === "publish" ? (
            <div role="alertdialog" aria-labelledby="pub-title" className="flex flex-col gap-2 rounded-xl border border-blue-200 bg-blue-50 p-4 text-sm">
              <h3 id="pub-title" className="font-semibold">{t("gen.w.confirmPublish")}</h3>
              <ul className="list-disc pl-5">
                <li>{t("gen.name")}: <b>{x.name}</b></li>
                <li>{t("gen.w.period")}: <b className="tabular-nums">{f.date(x.effectiveFrom)} – {f.date(x.effectiveTo)}</b></li>
                <li>{t("gen.groups")} ({groupsInDraft.length}): {groupsInDraft.map((g) => x.names.groups[g]?.name).join(", ")}</li>
                <li>{x.placements.length} {t("gen.w.weeklySeries")}</li>
                <li>{t("gen.w.noNotify")}</li>
              </ul>
              <div className="flex flex-wrap gap-2">
                <Button disabled={busy} onClick={() => void run(async () => { await api(`/v1/schedule/drafts/${id}/publish`, { body: {} }); setConfirm(null); })}>{t("gen.publish")}</Button>
                <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
              </div>
            </div>
          ) : confirm === "discard" ? (
            <div role="alertdialog" aria-labelledby="dis-title" className="flex flex-col gap-2 rounded-xl border border-line bg-slate-50 p-4 text-sm">
              <h3 id="dis-title" className="font-semibold">{t("gen.w.confirmDiscard")} «{x.name}»</h3>
              <div className="flex flex-wrap gap-2">
                <Button variant="danger" disabled={busy} onClick={() => void run(async () => { await api(`/v1/schedule/drafts/${id}/discard`, { body: {} }); setConfirm(null); })}>{t("gen.discard")}</Button>
                <Button variant="secondary" onClick={() => setConfirm(null)}>{t("common.cancel")}</Button>
              </div>
            </div>
          ) : (
            <div className="flex flex-col gap-2">
              {x.review && <p role="status" className={`text-sm ${x.review.current ? "text-green-800" : "text-[#9a5507]"}`}>
                {x.review.current ? `✓ ${t("gen.w.reviewed")}` : `● ${x.review.reviewedAt ? t("gen.w.reviewOutdated") : t("gen.w.reviewNeeded")}`}
              </p>}
            <div className="flex flex-wrap gap-2">
              {x.review && !x.review.current && <Button variant="secondary" disabled={busy || !x.placements.length} onClick={() => void run(() => api(`/v1/schedule/drafts/${id}/review`, { body: {} }))}>{t("gen.w.markReviewed")}</Button>}
              <Button disabled={busy || x.violations.length > 0 || !x.placements.length || !reviewOk} onClick={() => setConfirm("publish")}>{t("gen.publish")}</Button>
              <Button variant="ghost" disabled={busy} onClick={() => setConfirm("discard")}>{t("gen.discard")}</Button>
            </div>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

function EditForm({ draft, index, r, onDone, run }: { draft: Draft; index: number; r: GenResources; onDone: () => void; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useSession();
  const wd = useWeekdays();
  const p = draft.placements[index]!;
  const [v, setV] = useState({ weekday: p.weekday, start: p.start, teacherId: p.teacherId, roomId: p.roomId });
  return (
    <form className="flex flex-wrap items-end gap-3 rounded-xl border border-blue-200 bg-blue-50 p-3" aria-label={t("gen.edit")}
      onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`/v1/schedule/drafts/${draft.id}/placements/${index}`, { method: "PUT", body: v }); onDone(); }); }}>
      <div className="w-full text-sm font-semibold">{draft.names.groups[p.groupId]?.name}</div>
      <Field label={t("gen.days")}><Select value={v.weekday} onChange={(e) => setV({ ...v, weekday: Number(e.target.value) })}>{r.settings.days.map((d) => <option key={d} value={d}>{wd(d)}</option>)}</Select></Field>
      <Field label={t("gen.dayStart")}><TimeInput value={v.start} onChange={(e) => setV({ ...v, start: e.target.value })} /></Field>
      <Field label={t("gen.teachers")}><Select value={v.teacherId} onChange={(e) => setV({ ...v, teacherId: e.target.value })}>{r.teachers.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
      <Field label={t("gen.rooms")}><Select value={v.roomId} onChange={(e) => setV({ ...v, roomId: e.target.value })}>{r.rooms.map((x) => <option key={x.id} value={x.id}>{x.name} ({x.campusName})</option>)}</Select></Field>
      <Button type="submit">{t("gen.save")}</Button>
      <Button type="button" variant="ghost" onClick={onDone}>{t("adm.close")}</Button>
    </form>
  );
}
