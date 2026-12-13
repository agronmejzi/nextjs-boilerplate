"use client";

import { useState } from "react";
import type { MessageKey } from "@edu/shared";
import { download, api, newKey } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { RatesCard } from "@/components/rates";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";
import { StatementView, type Statement } from "@/components/pay";

interface TeacherRow {
  teacherId: string; teacherName: string; minutes: number; earningsCents: number; adjustmentsCents: number; grossCents: number;
  paidGrossCents: number; withheldCents: number; paidNetCents: number; outstandingCents: number; lineCount: number;
}
interface Overview {
  month: string; locked: boolean; lockedAt: string | null; lockedBy: string | null; note: string | null;
  unreviewedRecords: number; openCorrections: number; teachers: TeacherRow[];
  totals: { grossCents: number; paidGrossCents: number; outstandingCents: number };
}
interface Correction { id: string; teacherName: string; month: string; classDate: string | null; message: string; status: string; resolution: string | null; createdAt: string }

function previousMonth(): string {
  const d = new Date();
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() - 1);
  return d.toISOString().slice(0, 7);
}

export default function PayrollPage() {
  const { t, can } = useSession();
  const fmt = useFormat();
  const [month, setMonth] = useState(previousMonth());
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ov = useApi<Overview>(`/v1/pay-periods/${month}`);
  const corrections = useApi<Correction[]>(`/v1/pay-corrections?status=open`);
  const manage = can("payroll.manage");
  return (
    <div>
      <PageTitle sub={t("payroll.sub")}>{t("payroll.title")}</PageTitle>
      <div className="mb-3 flex flex-wrap items-end gap-3">
        <Field label={t("payroll.month")}><Input type="month" value={month} onChange={(e) => { setMonth(e.target.value); setOpen(null); }} /></Field>
        {manage && <Button variant="secondary" onClick={() => void download(`/v1/pay-periods/${month}/export.xlsx`, `pay-${month}.xlsx`).catch((e: Error) => setError(e.message))}>{t("payroll.exportExcel")}</Button>}
      </div>
      {error && <ErrorBox message={error} />}
      {ov.loading && !ov.data && <Loading />}
      {ov.error && <ErrorBox message={ov.error} onRetry={ov.reload} />}
      {ov.data && (
        <>
          <Card title={<>{fmt.month(ov.data.month)} {ov.data.locked ? <Badge tone="green">{t("payroll.locked")}</Badge> : <Badge tone="amber">{t("payroll.open")}</Badge>}</>}>
            <div className="grid gap-2 text-sm sm:grid-cols-4">
              <div><div className="text-slate-600">{t("payroll.gross")}</div><div className="text-lg font-semibold"><Money cents={ov.data.totals.grossCents} /></div></div>
              <div><div className="text-slate-600">{t("payroll.paidGross")}</div><div className="text-lg font-semibold"><Money cents={ov.data.totals.paidGrossCents} /></div></div>
              <div><div className="text-slate-600">{t("payroll.outstanding")}</div><div className="text-lg font-semibold"><Money cents={ov.data.totals.outstandingCents} /></div></div>
              <div><div className="text-slate-600">{t("payroll.unreviewed")}</div><div className="text-lg font-semibold">{ov.data.unreviewedRecords}</div></div>
            </div>
            {ov.data.locked
              ? <p className="mt-2 text-sm text-slate-700">{t("payroll.lockedBy").replace("{who}", ov.data.lockedBy ?? "").replace("{when}", ov.data.lockedAt ? fmt.dateTime(ov.data.lockedAt) : "")}{ov.data.note ? ` · ${ov.data.note}` : ""}</p>
              : manage && <LockForm month={month} unreviewed={ov.data.unreviewedRecords} onDone={ov.reload} />}
          </Card>
          <div className="mt-4">
            <Card title={t("payroll.teachers")}>
              {ov.data.teachers.length === 0 ? <Empty /> : (
                <Table head={[t("approvals.teacher"), t("payroll.hours"), t("payroll.earnings"), t("payroll.adjustments"), t("payroll.gross"), t("payroll.paidGross"), t("payroll.withheld"), t("payroll.outstanding"), ""]}>
                  {ov.data.teachers.map((r) => (
                    <tr key={r.teacherId}>
                      <td className="px-2 py-2">{r.teacherName}</td>
                      <td className="px-2 py-2 tabular-nums">{fmt.hours(r.minutes)}</td>
                      <td className="px-2 py-2"><Money cents={r.earningsCents} /></td>
                      <td className="px-2 py-2"><Money cents={r.adjustmentsCents} /></td>
                      <td className="px-2 py-2 font-semibold"><Money cents={r.grossCents} /></td>
                      <td className="px-2 py-2"><Money cents={r.paidGrossCents} /></td>
                      <td className="px-2 py-2"><Money cents={r.withheldCents} /></td>
                      <td className="px-2 py-2 font-semibold"><Money cents={r.outstandingCents} /></td>
                      <td className="px-2 py-2"><Button variant="ghost" aria-expanded={open === r.teacherId} onClick={() => setOpen(open === r.teacherId ? null : r.teacherId)}>{open === r.teacherId ? t("payroll.hide") : t("payroll.details")}</Button></td>
                    </tr>
                  ))}
                </Table>
              )}
            </Card>
          </div>
          {open && <TeacherPanel key={`${open}-${month}`} teacherId={open} month={month} locked={ov.data.locked} manage={manage} onChange={ov.reload} />}
        </>
      )}
      <div className="mt-4">
        <Card title={`${t("payroll.corrections")} (${corrections.data?.length ?? 0})`}>
          {corrections.error && <ErrorBox message={corrections.error} onRetry={corrections.reload} />}
          {corrections.data && corrections.data.length === 0 && <Empty />}
          {corrections.data && corrections.data.length > 0 && (
            <ul className="divide-y divide-slate-200">
              {corrections.data.map((c) => <CorrectionItem key={c.id} c={c} manage={manage} onDone={() => { corrections.reload(); ov.reload(); }} />)}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}

function LockForm({ month, unreviewed, onDone }: { month: string; unreviewed: number; onDone: () => void }) {
  const { t } = useSession();
  const [ack, setAck] = useState(false);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const lock = async () => {
    setError(null);
    try { await api(`/v1/pay-periods/${month}/lock`, { body: { acknowledgeUnreviewed: ack, note: note || undefined } }); onDone(); }
    catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="mt-3 flex flex-col gap-2 border-t border-slate-200 pt-3 text-sm">
      <p className="text-slate-700">{t("payroll.lockHint")}</p>
      {unreviewed > 0 && (
        <>
          <label className="flex items-center gap-2 text-amber-900"><input type="checkbox" checked={ack} onChange={(e) => setAck(e.target.checked)} />{t("payroll.ackUnreviewed").replace("{n}", String(unreviewed))}</label>
          <Field label={t("payroll.lockNote")}><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        </>
      )}
      <div><Button onClick={() => void lock()}>{t("payroll.lock")}</Button></div>
      {error && <ErrorBox message={error} />}
    </div>
  );
}

function TeacherPanel({ teacherId, month, locked, manage, onChange }: { teacherId: string; month: string; locked: boolean; manage: boolean; onChange: () => void }) {
  const { t, can } = useSession();
  const s = useApi<Statement>(`/v1/teachers/${teacherId}/statements/${month}`);
  const reload = () => { s.reload(); onChange(); };
  return (
    <div className="mt-4">
      {s.loading && !s.data && <Loading />}
      {s.error && <ErrorBox message={s.error} onRetry={s.reload} />}
      {s.data && <StatementView s={s.data} onReverse={manage ? reload : undefined} />}
      {manage && s.data && (
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {locked ? <PaymentForm s={s.data} onDone={reload} /> : <Card title={t("payroll.payment")}><p className="text-sm text-slate-700">{t("payroll.lockFirst")}</p></Card>}
          <AdjustmentForm teacherId={teacherId} month={month} locked={locked} onDone={reload} />
        </div>
      )}
      <div className="mt-4"><RatesCard teacherId={teacherId} canWrite={can("compensation.rates.write")} /></div>
    </div>
  );
}

function PaymentForm({ s, onDone }: { s: Statement; onDone: () => void }) {
  const { t } = useSession();
  const [gross, setGross] = useState((s.outstandingCents / 100).toFixed(2));
  const [withheld, setWithheld] = useState("0.00");
  const [paidOn, setPaidOn] = useState(new Date().toISOString().slice(0, 10));
  const [method, setMethod] = useState("bank_transfer");
  const [reference, setReference] = useState("");
  const [key] = useState(newKey());
  const [error, setError] = useState<string | null>(null);
  const cents = (v: string) => Math.round(Number(v.replace(",", ".")) * 100);
  const save = async () => {
    setError(null);
    try {
      await api("/v1/pay-disbursements", { body: { teacherId: s.teacherId, month: s.month, grossCents: cents(gross), withheldCents: cents(withheld), paidOn, method, reference: reference || undefined, idempotencyKey: key } });
      onDone();
    } catch (e) { setError((e as Error).message); }
  };
  if (s.outstandingCents <= 0) return <Card title={t("payroll.payment")}><p className="text-sm text-slate-700">{t("payroll.nothingOutstanding")}</p></Card>;
  return (
    <Card title={t("payroll.payment")}>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label={t("payroll.paidGross")}><Input inputMode="decimal" value={gross} onChange={(e) => setGross(e.target.value)} /></Field>
        <Field label={t("payroll.withheld")} hint={t("payroll.withheldHint")}><Input inputMode="decimal" value={withheld} onChange={(e) => setWithheld(e.target.value)} /></Field>
        <Field label={t("payroll.paidOn")}><Input type="date" value={paidOn} onChange={(e) => setPaidOn(e.target.value)} /></Field>
        <Field label={t("payroll.method")}>
          <Select value={method} onChange={(e) => setMethod(e.target.value)}>
            {["bank_transfer", "cash", "other"].map((m) => <option key={m} value={m}>{t(`payroll.method.${m}` as MessageKey)}</option>)}
          </Select>
        </Field>
        <Field label={t("payroll.reference")}><Input value={reference} onChange={(e) => setReference(e.target.value)} /></Field>
      </div>
      <div className="mt-2"><Button onClick={() => void save()}>{t("payroll.recordPayment")}</Button></div>
      {error && <ErrorBox message={error} />}
    </Card>
  );
}

function AdjustmentForm({ teacherId, month, locked, onDone }: { teacherId: string; month: string; locked: boolean; onDone: () => void }) {
  const { t } = useSession();
  // A locked month cannot change: default to the following month.
  const [payMonth, setPayMonth] = useState(() => {
    if (!locked) return month;
    const [y, m] = month.split("-").map(Number) as [number, number];
    return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, "0")}`;
  });
  const [amount, setAmount] = useState("");
  const [minutes, setMinutes] = useState("0");
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState(false);
  const save = async () => {
    setError(null); setOk(false);
    try {
      await api("/v1/pay-adjustments", { body: {
        teacherId, payMonth, relatesToMonth: payMonth !== month ? month : undefined,
        amountCents: Math.round(Number(amount.replace(",", ".")) * 100), minutes: Number(minutes) || 0, reason,
      } });
      setAmount(""); setReason(""); setOk(true); onDone();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <Card title={t("payroll.adjustment")}>
      <p className="mb-2 text-xs text-slate-600">{locked ? t("payroll.adjustmentLocked") : t("payroll.adjustmentHint")}</p>
      <div className="grid gap-2 sm:grid-cols-2">
        <Field label={t("payroll.postTo")}><Input type="month" value={payMonth} onChange={(e) => setPayMonth(e.target.value)} /></Field>
        <Field label={t("payroll.amountSigned")}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
        <Field label={t("payroll.minutes")}><Input inputMode="numeric" value={minutes} onChange={(e) => setMinutes(e.target.value)} /></Field>
        <Field label={t("payroll.reason")}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      </div>
      <div className="mt-2"><Button onClick={() => void save()}>{t("payroll.addAdjustment")}</Button></div>
      {ok && <p role="status" className="mt-1 text-sm text-green-800">{t("payroll.saved")}</p>}
      {error && <ErrorBox message={error} />}
    </Card>
  );
}

function CorrectionItem({ c, manage, onDone }: { c: Correction; manage: boolean; onDone: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const answer = async (status: "resolved" | "declined") => {
    setError(null);
    try { await api(`/v1/pay-corrections/${c.id}/answer`, { body: { status, resolution: text } }); onDone(); }
    catch (e) { setError((e as Error).message); }
  };
  return (
    <li className="py-3 text-sm">
      <div className="font-semibold">{c.teacherName} · {fmt.month(c.month)}{c.classDate ? ` · ${fmt.date(c.classDate)}` : ""}</div>
      <p className="text-slate-800">{c.message}</p>
      {manage && (
        <div className="mt-2 flex flex-wrap items-end gap-2">
          <Input aria-label={t("payroll.answer")} placeholder={t("payroll.answer")} value={text} onChange={(e) => setText(e.target.value)} className="min-w-64" />
          <Button onClick={() => void answer("resolved")}>{t("payroll.resolve")}</Button>
          <Button variant="secondary" onClick={() => void answer("declined")}>{t("payroll.decline")}</Button>
        </div>
      )}
      {error && <ErrorBox message={error} />}
    </li>
  );
}
