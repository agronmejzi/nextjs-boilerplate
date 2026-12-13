"use client";

import { useState } from "react";
import { HR_CASE_CATEGORIES, type MessageKey } from "@edu/shared";
import { api, download } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { toBase64 } from "@/components/records";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Select, useFormat } from "@/components/ui";

export interface CaseSummary {
  id: string; number: string; category: string; subject: string; status: string; sensitive: boolean;
  requesterId: string; requesterName: string; ownerUserId: string | null; ownerName: string | null;
  relatedUserId: string | null; relatedName: string | null; relatedDate: string | null; amountCents: number | null;
  createdAt: string; updatedAt: string; closedAt: string | null;
}
interface CaseDetail extends CaseSummary {
  details: string; resolution: string | null; access: "requester" | "owner" | "hr" | "manager" | "counterpart";
  events: { action: string; status: string | null; note: string | null; internal: boolean; actor: string; at: string }[];
  attachments: { id: string; filename: string }[];
}

const TONE: Record<string, "blue" | "amber" | "green" | "red" | "slate" | "purple"> = {
  open: "blue", in_progress: "purple", waiting_requester: "amber", resolved: "green", rejected: "red", withdrawn: "slate",
};
const textareaCls = "min-h-20 w-full rounded-md border border-slate-300 px-3 py-2 text-sm";

export function CaseStatus({ status }: { status: string }) {
  const { t } = useSession();
  return <Badge tone={TONE[status] ?? "slate"}>{t(`case.status.${status}` as MessageKey)}</Badge>;
}

export function NewCaseForm({ onDone }: { onDone: () => void }) {
  const { t } = useSession();
  const colleagues = useApi<{ id: string; fullName: string }[]>("/v1/colleagues");
  const [category, setCategory] = useState("employment_letter");
  const [subject, setSubject] = useState("");
  const [details, setDetails] = useState("");
  const [related, setRelated] = useState("");
  const [date, setDate] = useState("");
  const [amount, setAmount] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const sensitive = category === "concern" || category === "resignation";
  const submit = async () => {
    setError(null); setDone(null);
    try {
      const r = await api<{ number: string }>("/v1/hr-cases", { body: {
        category, subject, details,
        ...(related ? { relatedUserId: related } : {}), ...(date ? { relatedDate: date } : {}),
        ...(amount ? { amountCents: Math.round(Number(amount.replace(",", ".")) * 100) } : {}),
        ...(file ? { attachment: { filename: file.name, contentType: file.type, dataBase64: await toBase64(file) } } : {}),
      } });
      setDone(t("case.sent").replace("{number}", r.number));
      setSubject(""); setDetails(""); setAmount(""); setFile(null); setRelated(""); setDate("");
      onDone();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <Card title={t("case.new")}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("case.category")}>
          <Select value={category} onChange={(e) => setCategory(e.target.value)}>
            {HR_CASE_CATEGORIES.map((c) => <option key={c} value={c}>{t(`case.cat.${c}` as MessageKey)}</option>)}
          </Select>
        </Field>
        <Field label={t("case.subject")}><Input value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
        {category === "shift_swap" && (
          <Field label={t("case.colleague")}>
            <Select value={related} onChange={(e) => setRelated(e.target.value)}>
              <option value="">—</option>
              {colleagues.data?.map((c) => <option key={c.id} value={c.id}>{c.fullName}</option>)}
            </Select>
          </Field>
        )}
        {["shift_swap", "time_correction", "schedule_change", "overtime"].includes(category) && (
          <Field label={t("case.date")}><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>
        )}
        {category === "advance" && <Field label={t("case.amount")}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>}
        <div className="sm:col-span-2">
          <Field label={t("case.details")}><textarea className={textareaCls} value={details} onChange={(e) => setDetails(e.target.value)} /></Field>
        </div>
        <Field label={t("case.attachment")}><input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} /></Field>
      </div>
      {sensitive && <p className="mt-2 text-sm text-amber-800">{t("case.sensitiveNote")}</p>}
      <div className="mt-3 flex items-center gap-3">
        <Button onClick={submit} disabled={subject.trim().length < 3}>{t("case.send")}</Button>
        {done && <span role="status" className="text-sm text-green-700">{done}</span>}
      </div>
      {error && <div className="mt-2"><ErrorBox message={error} /></div>}
    </Card>
  );
}

export function CaseList({ scope, title, emptyHidden }: { scope: "mine" | "assigned" | "all"; title: string; emptyHidden?: boolean }) {
  const { t } = useSession();
  const fmt = useFormat();
  const list = useApi<CaseSummary[]>(`/v1/hr-cases?scope=${scope}`);
  const [open, setOpen] = useState<string | null>(null);
  if (emptyHidden && list.data && list.data.length === 0) return null;
  return (
    <Card title={title}>
      {list.loading && !list.data && <Loading />}
      {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
      {list.data && list.data.length === 0 && <Empty>{t("case.none")}</Empty>}
      <ul className="divide-y divide-slate-200">
        {list.data?.map((c) => (
          <li key={c.id} className="py-2">
            <button type="button" className="flex w-full flex-wrap items-center justify-between gap-2 text-left" aria-expanded={open === c.id} onClick={() => setOpen(open === c.id ? null : c.id)}>
              <span className="text-sm">
                <span className="font-semibold">{c.number}</span> · {t(`case.cat.${c.category}` as MessageKey)} · {c.subject}
                {scope !== "mine" && <span className="text-slate-600"> · {c.requesterName}</span>}
              </span>
              <span className="flex items-center gap-2 text-xs text-slate-600">{fmt.dateTime(c.updatedAt)} <CaseStatus status={c.status} /></span>
            </button>
            {open === c.id && <CaseView id={c.id} onChange={list.reload} />}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function CaseView({ id, onChange }: { id: string; onChange: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const c = useApi<CaseDetail>(`/v1/hr-cases/${id}`);
  const [note, setNote] = useState("");
  const [internal, setInternal] = useState(false);
  const [status, setStatus] = useState("in_progress");
  const [statusNote, setStatusNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const act = async (path: string, body: unknown) => {
    setError(null);
    try { await api(`/v1/hr-cases/${id}/${path}`, { body }); c.reload(); onChange(); setNote(""); setStatusNote(""); }
    catch (e) { setError((e as Error).message); }
  };
  if (!c.data) return c.error ? <ErrorBox message={c.error} /> : <Loading />;
  const d = c.data;
  const closed = ["resolved", "rejected", "withdrawn"].includes(d.status);
  const staff = d.access === "owner" || d.access === "hr";
  return (
    <div className="mt-2 grid gap-3 rounded border border-slate-200 bg-slate-50 p-3 text-sm">
      <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-[10rem_1fr]">
        <dt className="text-slate-600">{t("case.requester")}</dt><dd>{d.requesterName}</dd>
        <dt className="text-slate-600">{t("case.owner")}</dt><dd>{d.ownerName ?? "—"}</dd>
        {d.relatedName && <><dt className="text-slate-600">{t("case.colleague")}</dt><dd>{t("case.swapWith").replace("{name}", d.relatedName).replace("{date}", d.relatedDate ? fmt.date(d.relatedDate) : "")}</dd></>}
        {d.amountCents != null && <><dt className="text-slate-600">{t("case.amount")}</dt><dd>{(d.amountCents / 100).toFixed(2)}</dd></>}
        {d.details && <><dt className="text-slate-600">{t("case.details")}</dt><dd className="whitespace-pre-wrap">{d.details}</dd></>}
        {d.resolution && <><dt className="text-slate-600">{t("case.resolution")}</dt><dd>{d.resolution}</dd></>}
      </dl>
      {d.sensitive && <p className="text-amber-800">{t("case.sensitiveNote")}</p>}
      {d.access === "counterpart" && !closed && (
        <div className="flex flex-wrap items-center gap-2">
          <span>{t("case.counterpartNote")}</span>
          <Button onClick={() => act("counterpart", { accept: true })}>{t("case.accept")}</Button>
          <Button variant="secondary" onClick={() => act("counterpart", { accept: false })}>{t("case.refuse")}</Button>
        </div>
      )}
      {d.access !== "counterpart" && (
        <div>
          <h4 className="font-semibold">{t("case.history")}</h4>
          <ol className="mt-1 grid gap-1">
            {d.events.map((e, i) => (
              <li key={i} className={e.internal ? "rounded bg-amber-50 px-2" : ""}>
                <span className="text-slate-600">{fmt.dateTime(e.at)} · {e.actor}:</span>{" "}
                {t(`case.action.${e.action}` as MessageKey)}{e.status ? ` → ${t(`case.status.${e.status}` as MessageKey)}` : ""}{e.note ? `: ${e.note}` : ""}
                {e.internal && <span className="ml-1 text-xs text-amber-800">({t("case.internal")})</span>}
              </li>
            ))}
          </ol>
          {d.attachments.length > 0 && (
            <ul className="mt-1">
              {d.attachments.map((a) => (
                <li key={a.id}><button type="button" className="text-blue-700 underline" onClick={() => download(`/v1/hr-case-attachments/${a.id}`, a.filename)}>{a.filename}</button></li>
              ))}
            </ul>
          )}
        </div>
      )}
      {d.category === "employment_letter" && d.status === "resolved" && d.access !== "manager" && d.access !== "counterpart" && (
        <div><Button variant="secondary" onClick={() => download(`/v1/hr-cases/${id}/letter.pdf`, `${d.number}.pdf`)}>{t("case.letter")}</Button></div>
      )}
      {!closed && d.access !== "counterpart" && d.access !== "manager" && (
        <div className="grid gap-2">
          <Field label={t("case.comment")}><textarea className={textareaCls} value={note} onChange={(e) => setNote(e.target.value)} /></Field>
          <div className="flex flex-wrap items-center gap-3">
            {staff && <label className="flex items-center gap-1"><input type="checkbox" checked={internal} onChange={(e) => setInternal(e.target.checked)} />{t("case.internal")}</label>}
            <Button variant="secondary" disabled={!note.trim()} onClick={() => act("comments", { note, internal })}>{t("case.addComment")}</Button>
            {d.access === "requester" && <Button variant="ghost" onClick={() => act("withdraw", {})}>{t("case.withdraw")}</Button>}
          </div>
        </div>
      )}
      {!closed && staff && d.requesterId !== undefined && (
        <div className="grid gap-2 sm:grid-cols-[12rem_1fr_auto] sm:items-end">
          <Field label={t("case.setStatus")}>
            <Select value={status} onChange={(e) => setStatus(e.target.value)}>
              {["in_progress", "waiting_requester", "resolved", "rejected"].map((s) => <option key={s} value={s}>{t(`case.status.${s}` as MessageKey)}</option>)}
            </Select>
          </Field>
          <Field label={t("case.statusNote")}><Input value={statusNote} onChange={(e) => setStatusNote(e.target.value)} /></Field>
          <Button onClick={() => act("status", { status, note: statusNote || undefined })}>{t("case.setStatus")}</Button>
        </div>
      )}
      {error && <ErrorBox message={error} />}
    </div>
  );
}
