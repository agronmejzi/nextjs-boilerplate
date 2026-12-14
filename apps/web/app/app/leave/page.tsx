"use client";

import { useState } from "react";
import type { LeaveBalance, MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { toBase64 } from "@/components/records";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";

interface LeaveType { id: string; code: string; nameSq: string; nameEn: string; tracked: boolean; medical: boolean; requiresDocument: boolean; allowHours: boolean; approvalLevels: number }
export interface LeaveRequestView {
  id: string; number: string; userId: string; fullName: string; leaveType: string; leaveTypeCode: string | null;
  startDate: string; endDate: string; startTime: string | null; endTime: string | null; minutes: number; days: number;
  status: string; level: number; requiredLevels: number; escalated: boolean; suggestedStart: string | null; suggestedEnd: string | null;
  reason: string | null; documents: { id: string; fileName: string }[]; decisionNote: string | null; canDecide: boolean; decisionRole: string | null;
  events: { action: string; level: number | null; note: string | null; actorName: string; at: string }[];
}
interface Impact {
  classes: { occurrenceId: string; localDate: string; startsAt: string; endsAt: string; groupName: string; roomName: string; substitutionStatus: string | null; substituteName: string | null }[];
  groups: number;
  conflicts: { fullName: string; number: string; startDate: string; endDate: string; status: string }[];
}

const TONE: Record<string, "blue" | "amber" | "green" | "red" | "slate"> = { pending: "blue", info_requested: "amber", approved: "green", declined: "red", withdrawn: "slate", cancelled: "slate" };

export default function LeavePage() {
  const { t, me } = useSession();
  const [tab, setTab] = useState<"mine" | "decide">("mine");
  const toDecide = useApi<LeaveRequestView[]>("/v1/leave-requests?scope=to_decide");
  const count = toDecide.data?.length ?? 0;
  return (
    <div>
      <PageTitle sub={t("leave.sub")}>{t("leave.title")}</PageTitle>
      <div role="tablist" className="mb-4 flex gap-2">
        <Button role="tab" aria-selected={tab === "mine"} variant={tab === "mine" ? "primary" : "secondary"} onClick={() => setTab("mine")}>{t("leave.tabMine")}</Button>
        <Button role="tab" aria-selected={tab === "decide"} variant={tab === "decide" ? "primary" : "secondary"} onClick={() => setTab("decide")}>{t("leave.tabDecide")} ({count})</Button>
      </div>
      {tab === "mine" && me && <MyLeave userId={me.userId} />}
      {tab === "decide" && (
        <div className="grid gap-4">
          {toDecide.loading && !toDecide.data && <Loading />}
          {toDecide.error && <ErrorBox message={toDecide.error} onRetry={toDecide.reload} />}
          {toDecide.data && toDecide.data.length === 0 && <Card><Empty>{t("leave.nothingToDecide")}</Empty></Card>}
          {toDecide.data?.map((r) => <DecisionCard key={r.id} r={r} onDone={toDecide.reload} />)}
        </div>
      )}
    </div>
  );
}

function hoursDays(minutes: number, dayMinutes: number, fmt: ReturnType<typeof useFormat>, t: (k: MessageKey) => string) {
  const days = Math.round((minutes / dayMinutes) * 100) / 100;
  return `${String(days).replace(".", ",")} ${t("leave.daysShort")} · ${fmt.hours(minutes)} ${t("leave.hoursShort")}`;
}

function MyLeave({ userId }: { userId: string }) {
  const { t } = useSession();
  const fmt = useFormat();
  const year = new Date().getFullYear();
  const [y, setY] = useState(year);
  const balances = useApi<LeaveBalance[]>(`/v1/staff/${userId}/leave-balances?year=${y}`);
  const mine = useApi<LeaveRequestView[]>("/v1/leave-requests?scope=mine");
  const reload = () => { balances.reload(); mine.reload(); };
  return (
    <div className="grid gap-4">
      <Card title={t("leave.balances")} actions={
        <Select aria-label={t("pay.year")} value={y} onChange={(e) => setY(Number(e.target.value))}>
          {[year + 1, year, year - 1].map((v) => <option key={v} value={v}>{v}</option>)}
        </Select>}>
        {balances.loading && !balances.data && <Loading />}
        {balances.error && <ErrorBox message={balances.error} onRetry={balances.reload} />}
        {balances.data && balances.data.length === 0 && <Empty />}
        {balances.data && balances.data.length > 0 && (
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {balances.data.map((b) => (
              <div key={b.leaveTypeId} className="rounded-[10px] border border-line p-3 text-sm">
                <div className="font-semibold">{b.name}</div>
                {b.tracked ? (
                  <dl className="mt-1 grid grid-cols-2 gap-x-2">
                    <dt className="text-slate-600">{t("leave.available")}</dt><dd className="font-semibold">{hoursDays(b.availableMinutes, b.dayMinutes, fmt, t)}</dd>
                    <dt className="text-slate-600">{t("leave.pending")}</dt><dd>{hoursDays(b.pendingMinutes, b.dayMinutes, fmt, t)}</dd>
                    <dt className="text-slate-600">{t("leave.projected")}</dt><dd>{hoursDays(b.projectedMinutes, b.dayMinutes, fmt, t)}</dd>
                    <dt className="text-slate-600">{t("leave.entitlement")}</dt><dd>{hoursDays(b.entitlementMinutes + b.carryoverMinutes + b.adjustmentMinutes, b.dayMinutes, fmt, t)}</dd>
                    <dt className="text-slate-600">{t("leave.used")}</dt><dd>{hoursDays(b.usedMinutes, b.dayMinutes, fmt, t)}</dd>
                    <dt className="text-slate-600">{t("leave.approvedFuture")}</dt><dd>{hoursDays(b.approvedFutureMinutes, b.dayMinutes, fmt, t)}</dd>
                  </dl>
                ) : (
                  <p className="mt-1 text-slate-700">{t("leave.used")}: {hoursDays(b.usedMinutes, b.dayMinutes, fmt, t)}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </Card>
      <RequestForm onDone={reload} />
      <Card title={t("leave.myRequests")}>
        {mine.error && <ErrorBox message={mine.error} onRetry={mine.reload} />}
        {mine.data && mine.data.length === 0 && <Empty />}
        <ul className="divide-y divide-line">
          {mine.data?.map((r) => <MyRequest key={r.id} r={r} onDone={reload} />)}
        </ul>
      </Card>
    </div>
  );
}

function RequestForm({ onDone }: { onDone: () => void }) {
  const { t, locale } = useSession();
  const types = useApi<LeaveType[]>("/v1/leave-types");
  const [typeId, setTypeId] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [hourly, setHourly] = useState(false);
  const [from, setFrom] = useState("09:00");
  const [to, setTo] = useState("11:00");
  const [reason, setReason] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const type = types.data?.find((x) => x.id === typeId);
  const submit = async () => {
    setError(null); setDone(null);
    try {
      const r = await api<{ number: string; days: number }>("/v1/leave-requests", { body: {
        leaveTypeId: typeId, startDate: start, endDate: hourly ? start : end || start,
        ...(hourly ? { startTime: from, endTime: to } : {}),
        reason: reason || undefined,
        ...(file ? { document: { filename: file.name, contentType: file.type, dataBase64: await toBase64(file) } } : {}),
      } });
      setDone(t("leave.sent").replace("{number}", r.number).replace("{days}", String(r.days).replace(".", ",")));
      setReason(""); setFile(null); onDone();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <Card title={t("leave.newRequest")}>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field label={t("leave.type")}>
          <Select value={typeId} onChange={(e) => { setTypeId(e.target.value); setHourly(false); }}>
            <option value="">—</option>
            {types.data?.map((x) => <option key={x.id} value={x.id}>{locale === "en" ? x.nameEn : x.nameSq}</option>)}
          </Select>
        </Field>
        <Field label={t("leave.start")}><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>
        {!hourly && <Field label={t("leave.end")}><Input type="date" value={end} onChange={(e) => setEnd(e.target.value)} /></Field>}
        {type?.allowHours && (
          <label className="flex items-center gap-2 self-end pb-2 text-sm"><input type="checkbox" checked={hourly} onChange={(e) => setHourly(e.target.checked)} />{t("leave.hourly")}</label>
        )}
        {hourly && (
          <>
            <Field label={t("leave.from")}><Input type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
            <Field label={t("leave.to")}><Input type="time" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          </>
        )}
        <Field label={t("leave.reason")} hint={t("leave.reasonHint")}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <Field label={type?.requiresDocument ? t("leave.documentRequired") : t("leave.document")}>
          <input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm" />
        </Field>
      </div>
      <div className="mt-3"><Button disabled={!typeId || !start} onClick={() => void submit()}>{t("leave.submit")}</Button></div>
      {done && <p role="status" className="mt-2 text-sm text-green-800">{done}</p>}
      {error && <ErrorBox message={error} />}
    </Card>
  );
}

function Period({ r }: { r: LeaveRequestView }) {
  const fmt = useFormat();
  return <>{fmt.date(r.startDate)}{r.endDate !== r.startDate && ` – ${fmt.date(r.endDate)}`}{r.startTime && ` · ${r.startTime}–${r.endTime}`}</>;
}

function MyRequest({ r, onDone }: { r: LeaveRequestView; onDone: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const act = async (path: string, body: unknown = {}) => {
    setError(null);
    try { await api(`/v1/leave-requests/${r.id}/${path}`, { body }); onDone(); } catch (e) { setError((e as Error).message); }
  };
  const today = new Date().toISOString().slice(0, 10);
  return (
    <li className="py-3 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-semibold">{r.number}</span><span>{r.leaveType}</span><span><Period r={r} /></span>
        <span className="text-slate-600">({String(r.days).replace(".", ",")} {t("leave.daysShort")})</span>
        <Badge tone={TONE[r.status] ?? "slate"}>{t(`leave.status.${r.status}` as MessageKey)}</Badge>
        {r.status === "pending" && r.requiredLevels > 1 && <span className="text-xs text-slate-600">{t("leave.level").replace("{n}", String(r.level)).replace("{of}", String(r.requiredLevels))}</span>}
      </div>
      {r.decisionNote && <p className="mt-1 text-slate-700">{t("leave.note")}: {r.decisionNote}</p>}
      {r.status === "info_requested" && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          {r.suggestedStart && <Button onClick={() => void act("respond", { acceptSuggestion: true })}>{t("leave.acceptDates").replace("{dates}", `${fmt.date(r.suggestedStart)} – ${fmt.date(r.suggestedEnd!)}`)}</Button>}
          <Input aria-label={t("leave.answer")} placeholder={t("leave.answer")} value={note} onChange={(e) => setNote(e.target.value)} />
          <Button variant="secondary" onClick={() => void act("respond", { note })}>{t("leave.sendAnswer")}</Button>
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-2">
        {["pending", "info_requested"].includes(r.status) && <Button variant="ghost" onClick={() => void act("withdraw")}>{t("leave.withdraw")}</Button>}
        {r.status === "approved" && r.startDate > today && (
          <>
            <Input aria-label={t("leave.cancelReason")} placeholder={t("leave.cancelReason")} value={note} onChange={(e) => setNote(e.target.value)} />
            <Button variant="secondary" disabled={note.trim().length < 3} onClick={() => void act("cancel", { note })}>{t("leave.cancel")}</Button>
          </>
        )}
      </div>
      {error && <ErrorBox message={error} />}
    </li>
  );
}

function DecisionCard({ r, onDone }: { r: LeaveRequestView; onDone: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const impact = useApi<Impact>(`/v1/leave-requests/${r.id}/impact`);
  const [note, setNote] = useState("");
  const [sStart, setSStart] = useState("");
  const [sEnd, setSEnd] = useState("");
  const [error, setError] = useState<string | null>(null);
  const decide = async (action: string) => {
    setError(null);
    try {
      await api(`/v1/leave-requests/${r.id}/decision`, { body: { action, note: note || undefined, ...(action === "suggest_dates" ? { suggestedStart: sStart, suggestedEnd: sEnd } : {}) } });
      onDone();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <Card title={<>{r.fullName} · {r.leaveType} · <Period r={r} /> <Badge tone="blue">{String(r.days).replace(".", ",")} {t("leave.daysShort")}</Badge></>}>
      <p className="text-sm text-slate-700">{r.number}{r.requiredLevels > 1 && ` · ${t("leave.level").replace("{n}", String(r.level)).replace("{of}", String(r.requiredLevels))}`}{r.escalated && ` · ${t("leave.escalated")}`}</p>
      {r.reason && <p className="mt-1 text-sm">{t("leave.reason")}: {r.reason}</p>}
      {r.documents.length > 0 && <p className="mt-1 text-sm text-slate-700">{t("leave.documents")}: {r.documents.map((d) => d.fileName).join(", ")}</p>}
      <h3 className="mb-1 mt-3 text-sm font-semibold">{t("leave.impact")}</h3>
      {impact.loading && !impact.data && <Loading />}
      {impact.data && (
        <>
          <p className="text-sm">{t("leave.impactSummary").replace("{n}", String(impact.data.classes.length)).replace("{g}", String(impact.data.groups))}</p>
          {impact.data.classes.length > 0 && (
            <Table head={[t("common.date"), t("approvals.group"), t("leave.time"), t("leave.room"), t("leave.cover")]}>
              {impact.data.classes.map((c) => (
                <tr key={c.occurrenceId}>
                  <td className="px-2 py-1">{fmt.date(c.localDate)}</td>
                  <td className="px-2 py-1">{c.groupName}</td>
                  <td className="px-2 py-1 tabular-nums">{fmt.time(c.startsAt)}–{fmt.time(c.endsAt)}</td>
                  <td className="px-2 py-1">{c.roomName}</td>
                  <td className="px-2 py-1">{c.substitutionStatus ? t(`sub.status.${c.substitutionStatus}` as MessageKey) : "—"}{c.substituteName && ` · ${c.substituteName}`}</td>
                </tr>
              ))}
            </Table>
          )}
          {impact.data.conflicts.length > 0 && (
            <div className="mt-2 rounded-[10px] border border-amber-200 bg-amber-50 p-2 text-sm text-amber-900">
              {t("leave.conflicts")}: {impact.data.conflicts.map((c) => `${c.fullName} (${fmt.date(c.startDate)} – ${fmt.date(c.endDate)})`).join("; ")}
            </div>
          )}
        </>
      )}
      <div className="mt-3 grid gap-2 sm:grid-cols-3">
        <Field label={t("leave.note")}><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <Field label={t("leave.suggestStart")}><Input type="date" value={sStart} onChange={(e) => setSStart(e.target.value)} /></Field>
        <Field label={t("leave.suggestEnd")}><Input type="date" value={sEnd} onChange={(e) => setSEnd(e.target.value)} /></Field>
      </div>
      <div className="mt-2 flex flex-wrap gap-2">
        <Button onClick={() => void decide("approve")}>{r.level < r.requiredLevels && !r.escalated && r.decisionRole === "manager" ? t("leave.approveLevel") : t("leave.approve")}</Button>
        <Button variant="danger" onClick={() => void decide("decline")}>{t("leave.decline")}</Button>
        <Button variant="secondary" onClick={() => void decide("request_info")}>{t("leave.requestInfo")}</Button>
        <Button variant="secondary" disabled={!sStart || !sEnd} onClick={() => void decide("suggest_dates")}>{t("leave.suggestDates")}</Button>
        {r.decisionRole === "manager" && <Button variant="ghost" onClick={() => void decide("escalate")}>{t("leave.escalate")}</Button>}
      </div>
      {error && <ErrorBox message={error} />}
    </Card>
  );
}
