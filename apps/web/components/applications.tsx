"use client";

import Link from "next/link";
import { useState } from "react";
import type { ApplicationView, MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Select, Table, useFormat } from "@/components/ui";

interface Row { id: string; number: string; status: string; reviewReason: string | null; step: string; email: string; studentName: string; groupName: string | null; signedAt: string | null; submittedAt: string | null; updatedAt: string; studentNumber: string | null }
interface Detail extends ApplicationView {
  events: { kind: string; data: Record<string, unknown>; at: string; actorName: string | null }[];
  candidates: { id: string; studentNumber: string; firstName: string; lastName: string; dateOfBirth: string }[];
  contractText: string | null; signedIp: string | null; studentId: string | null;
}
const TONE: Record<string, "slate" | "amber" | "green" | "red"> = { draft: "slate", review: "amber", completed: "green", rejected: "red" };

/** Requirement 35, staff side: application queue, review decisions and contract versions. */
export function Applications() {
  const { t } = useSession();
  const f = useFormat();
  const [status, setStatus] = useState("");
  const [open, setOpen] = useState<string | null>(null);
  const list = useApi<Row[]>(`/v1/applications${status ? `?status=${status}` : ""}`);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-2">
        <Select aria-label={t("adm.stage")} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t("adm.none")}</option>
          {["draft", "review", "completed", "rejected"].map((s) => <option key={s} value={s}>{t(`app.status.${s}` as MessageKey)}</option>)}
        </Select>
      </div>
      {list.loading && !list.data && <Loading />}
      {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
      {list.data && (list.data.length === 0 ? <Empty>{t("adm.empty")}</Empty> : (
        <Table head={[t("enr.number"), t("enr.step.student"), t("adm.email"), t("enr.step.course"), t("adm.stage"), t("app.lastActivity")]}>
          {list.data.map((r) => (
            <tr key={r.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpen(r.id)}>
              <td className="px-2 py-1.5 font-medium">{r.number}</td>
              <td className="px-2 py-1.5">{r.studentName || "—"}{r.studentNumber ? ` · ${r.studentNumber}` : ""}</td>
              <td className="px-2 py-1.5">{r.email}</td>
              <td className="px-2 py-1.5">{r.groupName ?? "—"}</td>
              <td className="px-2 py-1.5">
                <Badge tone={TONE[r.status]}>{t(`app.status.${r.status}` as MessageKey)}</Badge>
                {r.status === "draft" && <span className="ml-1 text-xs text-slate-600">{t(`enr.step.${r.step}` as MessageKey)}</span>}
                {r.reviewReason && r.status === "review" && <span className="ml-1 text-xs text-slate-600">{t(`app.reason.${r.reviewReason}` as MessageKey)}</span>}
              </td>
              <td className="px-2 py-1.5">{f.dateTime(r.updatedAt)}</td>
            </tr>
          ))}
        </Table>
      ))}
      {open && <ApplicationPanel key={open} id={open} onChanged={list.reload} onClose={() => setOpen(null)} />}
      <Contracts />
    </div>
  );
}

function ApplicationPanel({ id, onChanged, onClose }: { id: string; onChanged: () => void; onClose: () => void }) {
  const { t, can } = useSession();
  const f = useFormat();
  const d = useApi<Detail>(`/v1/applications/${id}`);
  const catalog = useApi<{ groups: { id: string; name: string; capacity: number; enrolledCount: number }[] }>("/v1/catalog");
  const [groupId, setGroupId] = useState("");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); d.reload(); onChanged(); } catch (e) { setError((e as Error).message); } };
  const a = d.data;
  if (!a) return d.error ? <ErrorBox message={d.error} /> : <Loading />;
  const s = a.data.student;
  const complete = (body: object) => run(() => api(`/v1/applications/${id}/complete`, { body: { ...(groupId ? { groupId } : {}), ...body } }));
  return (
    <Card title={`${a.number} · ${s ? `${s.firstName} ${s.lastName}` : a.email}`} actions={<Button variant="ghost" onClick={onClose}>{t("adm.close")}</Button>}>
      {error && <div className="mb-2"><ErrorBox message={error} /></div>}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-2 text-sm">
          <div><Badge tone={TONE[a.status]}>{t(`app.status.${a.status}` as MessageKey)}</Badge> {a.reviewReason && <span className="text-slate-700">{a.status === "review" ? t(`app.reason.${a.reviewReason}` as MessageKey) : a.reviewReason}</span>}</div>
          {s && <div>{t("adm.dob")}: {f.date(s.dateOfBirth)} · {a.minor ? t("enr.minorNote") : t("enr.adultNote")}</div>}
          {a.data.guardian && <div>{t("enr.step.guardian")}: {a.data.guardian.fullName} ({t(`enr.rel.${a.data.guardian.relationship}` as MessageKey)}) · {a.data.guardian.email} · {a.data.guardian.phone}</div>}
          <div>{t("adm.email")}: {a.email}</div>
          {a.data.preferences?.notes && <div>{t("enr.notes")}: {a.data.preferences.notes}</div>}
          <div>{t("enr.step.documents")}: {a.documents.map((x) => `${t(`enr.doc.${x.kind}` as MessageKey)} (${x.filename})`).join(", ") || "—"}</div>
          {a.signedAt && <div>{t("enr.signed")} {a.signerName} · {f.dateTime(a.signedAt)} · {t("enr.version")} {a.contractVersion} · IP {a.signedIp}</div>}
          {a.studentId && <Link className="underline" href={`/app/students/${a.studentId}`}>{t("adm.openStudent")}</Link>}
          {a.status === "review" && can("students.write") && (
            <div className="mt-2 flex flex-col gap-2 rounded-md border border-amber-300 bg-amber-50 p-3">
              <Field label={t("app.placeIn")}>
                <Select value={groupId} onChange={(e) => setGroupId(e.target.value)}>
                  <option value="">{t("adm.none")}</option>
                  {(catalog.data?.groups ?? []).map((g) => <option key={g.id} value={g.id}>{g.name} ({g.enrolledCount}/{g.capacity})</option>)}
                </Select>
              </Field>
              {a.candidates.length > 0 && <>
                <div className="font-semibold">{t("app.candidates")}</div>
                {a.candidates.map((c) => (
                  <div key={c.id} className="flex items-center justify-between gap-2">
                    <span>{c.studentNumber} · {c.firstName} {c.lastName} · {f.date(c.dateOfBirth)}</span>
                    <Button variant="secondary" onClick={() => void complete({ existingStudentId: c.id })}>{t("app.link")}</Button>
                  </div>
                ))}
                <Button variant="secondary" onClick={() => void complete({ confirmDuplicate: true })}>{t("app.newStudent")}</Button>
              </>}
              {a.candidates.length === 0 && <Button onClick={() => void complete({})}>{t("app.complete")}</Button>}
            </div>
          )}
          {(a.status === "review" || a.status === "draft") && (
            <form className="mt-2 flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/v1/applications/${id}/reject`, { body: { reason } })); }}>
              <Field label={t("app.rejectReason")}><Input required value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
              <Button type="submit" variant="danger">{t("app.reject")}</Button>
            </form>
          )}
        </div>
        <div className="flex flex-col gap-3">
          <div>
            <h3 className="mb-1 text-sm font-semibold">{t("app.history")}</h3>
            <ol className="text-sm">{a.events.map((e, i) => <li key={i}>{f.dateTime(e.at)} · {e.kind}{e.actorName ? ` · ${e.actorName}` : ""}</li>)}</ol>
          </div>
          {a.contractText && (
            <details><summary className="cursor-pointer text-sm font-semibold">{t("app.contract")}</summary>
              <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-md bg-slate-50 p-2 font-sans text-xs">{a.contractText}</pre></details>
          )}
        </div>
      </div>
    </Card>
  );
}

function Contracts() {
  const { t, can } = useSession();
  const f = useFormat();
  const list = useApi<{ id: string; version: number; title: string; body: string; createdAt: string; createdBy: string | null }[]>("/v1/contract-templates");
  const [v, setV] = useState<{ title: string; body: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = list.data?.[0];
  return (
    <Card title={t("app.contracts")} actions={can("students.write") && latest && !v ? <Button variant="secondary" onClick={() => setV({ title: latest.title, body: latest.body })}>{t("app.publish")}</Button> : undefined}>
      {error && <ErrorBox message={error} />}
      <ul className="text-sm">{(list.data ?? []).map((c) => <li key={c.id}>{t("enr.version")} {c.version} · {c.title} · {f.dateTime(c.createdAt)}{c.createdBy ? ` · ${c.createdBy}` : ""}</li>)}</ul>
      {v && (
        <form className="mt-2 flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); setError(null); api("/v1/contract-templates", { body: v }).then(() => { setV(null); list.reload(); }).catch((err) => setError((err as Error).message)); }}>
          <p className="text-xs text-slate-600">{t("app.contractHint")}</p>
          <Field label={t("app.title")}><Input required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
          <Field label={t("app.body")}><textarea required rows={10} className="rounded-md border border-slate-300 p-2 text-sm" value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} /></Field>
          <div className="flex gap-2"><Button type="submit">{t("app.publish")}</Button><Button type="button" variant="ghost" onClick={() => setV(null)}>{t("adm.close")}</Button></div>
        </form>
      )}
    </Card>
  );
}
