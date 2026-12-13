"use client";

import { useState, type FormEvent } from "react";
import type { MessageKey, SupportFlagDetail, SupportFlagRow, SupportSettings } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";

type Tone = "slate" | "green" | "amber" | "blue";
const TONE: Record<string, Tone> = { open: "amber", in_follow_up: "blue", resolved: "green", dismissed: "slate", cleared: "slate" };

function summaryText(t: (k: MessageKey) => string, f: Pick<SupportFlagRow, "signal" | "summary">) {
  const s = f.summary;
  switch (f.signal) {
    case "repeated_absences": return `${s.absences} ${t("sup.sum.absences")} ${s.recorded} ${t("sup.sum.recorded")}`;
    case "declining_results": return `${t("sup.sum.from")} ${s.earlier}% ${t("sup.sum.to")} ${s.recent}%`;
    case "missing_assignments": return `${s.missing} ${t("sup.sum.missing")}`;
    case "engagement_change": return `${s.recent} ${t("sup.sum.lateNow")} ${s.before} ${t("sup.sum.lateBefore")}`;
    default: return "";
  }
}

/** Requirement 38: supportive follow-up, with evidence, corrections, meetings and outcomes. */
export default function SupportPage() {
  const { t } = useSession();
  const f = useFormat();
  const [tab, setTab] = useState<"active" | "closed">("active");
  const list = useApi<SupportFlagRow[]>(`/v1/support/flags?status=${tab}`);
  const conf = useApi<{ settings: SupportSettings; staff: { id: string; name: string }[] }>("/v1/support/settings");
  const [openId, setOpenId] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const scan = async () => {
    setError(null);
    try { const r = await api<{ students: number; flagged: number }>("/v1/support/scan", { body: {} }); setMsg(`${r.students} ${t("sup.scanned")}`); list.reload(); }
    catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("sup.sub")}>{t("sup.title")}</PageTitle>
      <p className="rounded-md border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">{t("sup.principles")}</p>
      {error && <ErrorBox message={error} />}
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={tab === "active" ? "primary" : "secondary"} onClick={() => setTab("active")}>{t("sup.active")}</Button>
        <Button variant={tab === "closed" ? "primary" : "secondary"} onClick={() => setTab("closed")}>{t("sup.closed")}</Button>
        <Button variant="ghost" onClick={() => void scan()}>{t("sup.scan")}</Button>
        {msg && <span role="status" className="text-sm text-slate-700">{msg}</span>}
      </div>
      <Card title={tab === "active" ? t("sup.active") : t("sup.closed")}>
        {list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty>{t("sup.none")}</Empty> : (
          <Table head={[t("sup.student"), t("sup.signal"), t("sup.what"), t("sup.opened"), t("sup.assigned"), t("sup.followUp"), t("sup.status")]}>
            {list.data.map((x) => (
              <tr key={x.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpenId(x.id)}>
                <td className="px-2 py-1.5"><button className="font-medium hover:underline">{x.studentName}</button></td>
                <td className="px-2 py-1.5">{t(`sup.signal.${x.signal}` as MessageKey)}</td>
                <td className="px-2 py-1.5 text-sm">{summaryText(t, x)}{!x.signalHolds && <span className="ml-1 text-xs text-green-800">({t("sup.noLonger")})</span>}</td>
                <td className="px-2 py-1.5">{f.date(x.openedAt.slice(0, 10))}</td>
                <td className="px-2 py-1.5">{x.assignedName ?? "—"}</td>
                <td className="px-2 py-1.5">{x.nextFollowUp ? f.date(x.nextFollowUp) : "—"}</td>
                <td className="px-2 py-1.5"><Badge tone={TONE[x.status]}>{t(`sup.st.${x.status}` as MessageKey)}</Badge></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {openId && <FlagView key={openId} id={openId} staff={conf.data?.staff ?? []} onChanged={() => list.reload()} />}
      {conf.data && <SettingsCard s={conf.data.settings} onSaved={() => conf.reload()} />}
    </div>
  );
}

function FlagView({ id, staff, onChanged }: { id: string; staff: { id: string; name: string }[]; onChanged: () => void }) {
  const { t } = useSession();
  const f = useFormat();
  const d = useApi<SupportFlagDetail>(`/v1/support/flags/${id}`);
  const [error, setError] = useState<string | null>(null);
  const [fix, setFix] = useState<{ id: string; type: string } | null>(null);
  const [reason, setReason] = useState("");
  const [close, setClose] = useState("");
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); d.reload(); onChanged(); } catch (e) { setError((e as Error).message); } };
  const x = d.data;
  if (!x) return d.error ? <ErrorBox message={d.error} /> : <Loading />;
  const active = x.status === "open" || x.status === "in_follow_up";
  const corrected = new Set(x.corrections.map((c) => c.recordId));
  return (
    <Card title={`${x.studentName} · ${t(`sup.signal.${x.signal}` as MessageKey)}`} actions={<Badge tone={TONE[x.status]}>{t(`sup.st.${x.status}` as MessageKey)}</Badge>}>
      {error && <div className="mb-2"><ErrorBox message={error} /></div>}
      <p className="mb-2 text-sm">{summaryText(t, x)}</p>
      {x.closedReason && <p className="mb-2 text-sm text-slate-700">{t("sup.closedReason")}: {x.closedReason === "signal_cleared" ? t("sup.reason.cleared") : x.closedReason === "outcome_resolved" ? t("sup.reason.resolved") : x.closedReason}</p>}
      <h3 className="mt-2 font-semibold">{t("sup.evidence")}</h3>
      {x.evidence.length === 0 ? <p className="text-sm text-slate-600">{t("sup.noEvidence")}</p> : (
        <Table head={[t("sup.date"), t("sup.record"), t("sup.value"), ""]}>
          {x.evidence.map((e) => (
            <tr key={e.id}>
              <td className="px-2 py-1.5">{f.date(e.date)}</td>
              <td className="px-2 py-1.5">{t(`sup.type.${e.type}` as MessageKey)}: {e.label}</td>
              <td className="px-2 py-1.5">{e.value === "absent" || e.value === "late" ? t(`sup.val.${e.value}` as MessageKey) : e.value ?? "—"}</td>
              <td className="px-2 py-1.5">{corrected.has(e.id) ? <Badge tone="green">{t("sup.corrected")}</Badge> : <Button variant="ghost" onClick={() => setFix({ id: e.id, type: e.type })}>{t("sup.correct")}</Button>}</td>
            </tr>
          ))}
        </Table>
      )}
      {fix && (
        <form aria-label={t("sup.correct")} className="mt-2 flex flex-wrap items-end gap-2 rounded-md border border-blue-300 bg-blue-50 p-3"
          onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`/v1/support/flags/${id}/corrections`, { body: { type: fix.type, recordId: fix.id, reason } }); setFix(null); setReason(""); }); }}>
          <Field label={t("sup.correctReason")}><Input required minLength={3} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Button type="submit">{t("sup.saveCorrection")}</Button>
          <Button type="button" variant="ghost" onClick={() => setFix(null)}>{t("sup.cancel")}</Button>
        </form>
      )}
      {x.corrections.length > 0 && (
        <ul className="mt-2 list-disc pl-5 text-xs text-slate-700">{x.corrections.map((c) => <li key={c.id}>{f.dateTime(c.at)} · {c.by}: {c.reason}</li>)}</ul>
      )}
      <h3 className="mt-4 font-semibold">{t("sup.notes")}</h3>
      {x.notes.length === 0 ? <p className="text-sm text-slate-600">{t("sup.noNotes")}</p> : (
        <ol className="flex flex-col gap-2 text-sm">
          {x.notes.map((n) => (
            <li key={n.id} className="rounded-md border border-slate-200 p-2">
              <div className="text-xs text-slate-600">{f.dateTime(n.at)} · {t(`sup.kind.${n.kind}` as MessageKey)} · {n.by}{n.participants ? ` · ${n.participants}` : ""}</div>
              <div>{n.summary}</div>
              {n.nextStep && <div className="text-slate-700">{t("sup.nextStep")}: {n.nextStep}{n.followUpOn ? ` (${f.date(n.followUpOn)})` : ""}</div>}
              {n.outcome && <Badge tone={n.outcome === "resolved" ? "green" : "blue"}>{t(`sup.out.${n.outcome}` as MessageKey)}</Badge>}
            </li>
          ))}
        </ol>
      )}
      {active && <>
        <NoteForm id={id} run={run} />
        <div className="mt-3 flex flex-wrap items-end gap-2">
          <Field label={t("sup.assigned")}>
            <Select value={x.assignedUserId ?? ""} onChange={(e) => void run(() => api(`/v1/support/flags/${id}`, { method: "PATCH", body: { assignedUserId: e.target.value || null } }))}>
              <option value="">—</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label={t("sup.closeReason")}><Input value={close} onChange={(e) => setClose(e.target.value)} /></Field>
          <Button variant="secondary" disabled={!close} onClick={() => void run(() => api(`/v1/support/flags/${id}`, { method: "PATCH", body: { status: "resolved", reason: close } }))}>{t("sup.resolve")}</Button>
          <Button variant="ghost" disabled={!close} onClick={() => void run(() => api(`/v1/support/flags/${id}`, { method: "PATCH", body: { status: "dismissed", reason: close } }))}>{t("sup.dismiss")}</Button>
        </div>
      </>}
    </Card>
  );
}

function NoteForm({ id, run }: { id: string; run: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useSession();
  const empty = { kind: "meeting", at: "", participants: "", summary: "", nextStep: "", followUpOn: "", outcome: "" };
  const [v, setV] = useState(empty);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    void run(async () => {
      await api(`/v1/support/flags/${id}/notes`, { body: {
        kind: v.kind, at: new Date(v.at).toISOString(), participants: v.participants, summary: v.summary, nextStep: v.nextStep,
        followUpOn: v.followUpOn || null, outcome: v.outcome || null,
      } });
      setV(empty);
    });
  };
  return (
    <form onSubmit={submit} aria-label={t("sup.addNote")} className="mt-3 flex flex-col gap-2 rounded-md border border-slate-200 p-3">
      <div className="text-sm font-semibold">{t("sup.addNote")}</div>
      <div className="grid gap-2 md:grid-cols-3">
        <Field label={t("sup.kindLabel")}><Select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{["meeting", "note", "follow_up"].map((k) => <option key={k} value={k}>{t(`sup.kind.${k}` as MessageKey)}</option>)}</Select></Field>
        <Field label={t("sup.when")}><Input required type="datetime-local" value={v.at} onChange={(e) => setV({ ...v, at: e.target.value })} /></Field>
        <Field label={t("sup.participants")}><Input value={v.participants} onChange={(e) => setV({ ...v, participants: e.target.value })} /></Field>
      </div>
      <Field label={t("sup.summary")}><Input required minLength={3} value={v.summary} onChange={(e) => setV({ ...v, summary: e.target.value })} /></Field>
      <div className="grid gap-2 md:grid-cols-3">
        <Field label={t("sup.nextStep")}><Input value={v.nextStep} onChange={(e) => setV({ ...v, nextStep: e.target.value })} /></Field>
        <Field label={t("sup.followUpOn")}><Input type="date" value={v.followUpOn} onChange={(e) => setV({ ...v, followUpOn: e.target.value })} /></Field>
        <Field label={t("sup.outcome")}><Select value={v.outcome} onChange={(e) => setV({ ...v, outcome: e.target.value })}><option value="">—</option>{["improving", "no_change", "resolved", "referred"].map((k) => <option key={k} value={k}>{t(`sup.out.${k}` as MessageKey)}</option>)}</Select></Field>
      </div>
      <div><Button type="submit">{t("sup.saveNote")}</Button></div>
    </form>
  );
}

function SettingsCard({ s, onSaved }: { s: SupportSettings; onSaved: () => void }) {
  const { t } = useSession();
  const [v, setV] = useState(s);
  const [error, setError] = useState<string | null>(null);
  const num = (k: keyof SupportSettings) => <Field label={t(`sup.set.${k}` as MessageKey)}><Input type="number" min={1} value={v[k]} onChange={(e) => setV({ ...v, [k]: Number(e.target.value) })} /></Field>;
  return (
    <Card title={t("sup.settings")}>
      <form className="grid gap-2 md:grid-cols-6" onSubmit={async (e) => { e.preventDefault(); setError(null); try { await api("/v1/support/settings", { method: "PUT", body: v }); onSaved(); } catch (err) { setError((err as Error).message); } }}>
        {num("windowDays")}{num("minAbsences")}{num("resultDropPoints")}{num("minMissing")}{num("minLate")}
        <div className="flex items-end"><Button type="submit" variant="secondary">{t("sup.save")}</Button></div>
      </form>
      {error && <ErrorBox message={error} />}
    </Card>
  );
}
