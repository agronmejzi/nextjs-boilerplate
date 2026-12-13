"use client";

import { useState, type FormEvent } from "react";
import type { FinanceOverview, InvoiceView, MessageKey } from "@edu/shared";
import { parseMoneyToCents } from "@edu/shared";
import { api, newKey } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";

export default function FinancePage() {
  const { t } = useSession();
  const ov = useApi<FinanceOverview>("/v1/finance/overview");
  const inv = useApi<InvoiceView[]>("/v1/invoices");
  const reload = () => { ov.reload(); inv.reload(); };
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("finance.separateNote")}>{t("finance.title")}</PageTitle>
      {ov.loading && !ov.data && <Loading />}
      {ov.error && <ErrorBox message={ov.error} onRetry={ov.reload} />}
      {ov.data && (
        <div className="grid gap-4 lg:grid-cols-2">
          <Card title={t("finance.receivables")}>
            <dl className="mb-3 grid grid-cols-3 gap-2 text-sm">
              <div><dt className="text-slate-600">{t("finance.billed")}</dt><dd className="text-lg font-semibold"><Money cents={ov.data.students.billedCents} /></dd></div>
              <div><dt className="text-slate-600">{t("finance.paid")}</dt><dd className="text-lg font-semibold"><Money cents={ov.data.students.paidCents} /></dd></div>
              <div><dt className="text-slate-600">{t("finance.outstanding")}</dt><dd className="text-lg font-semibold text-red-800"><Money cents={ov.data.students.outstandingCents} /></dd></div>
            </dl>
            {ov.data.students.balances.length === 0 ? <Empty /> : (
              <Table head={["", t("finance.billed"), t("finance.paid"), t("finance.outstanding")]}>
                {ov.data.students.balances.map((b) => (
                  <tr key={b.studentId}><td className="px-2 py-2">{b.studentName}</td><td className="px-2 py-2"><Money cents={b.billedCents} /></td><td className="px-2 py-2"><Money cents={b.paidCents} /></td><td className="px-2 py-2 font-semibold"><Money cents={b.outstandingCents} /></td></tr>
                ))}
              </Table>
            )}
          </Card>
          <Card title={t("finance.payables")}>
            <dl className="mb-3 grid grid-cols-2 gap-2 text-sm">
              <div><dt className="text-slate-600">{t("finance.hours")}</dt><dd className="text-lg font-semibold tabular-nums">{(ov.data.teachers.approvedMinutes / 60).toFixed(2)} h</dd></div>
              <div><dt className="text-slate-600">{t("common.amount")}</dt><dd className="text-lg font-semibold"><Money cents={ov.data.teachers.approvedAmountCents} /></dd></div>
            </dl>
            <Table head={[t("approvals.teacher"), t("finance.hours"), t("common.amount"), t("finance.pendingSessions")]}>
              {ov.data.teachers.summaries.map((s) => (
                <tr key={s.teacherId}><td className="px-2 py-2">{s.teacherName}</td><td className="px-2 py-2 tabular-nums">{(s.approvedMinutes / 60).toFixed(2)}</td><td className="px-2 py-2"><Money cents={s.approvedAmountCents} /></td><td className="px-2 py-2">{s.pendingSessions}</td></tr>
              ))}
            </Table>
          </Card>
        </div>
      )}
      <Card title={t("finance.invoices")}>
        {inv.loading && !inv.data && <Loading />}
        {inv.error && <ErrorBox message={inv.error} onRetry={inv.reload} />}
        {inv.data && inv.data.length === 0 && <Empty />}
        <div className="flex flex-col gap-3">{inv.data?.map((i) => <InvoiceCard key={i.id} inv={i} onChange={reload} />)}</div>
      </Card>
    </div>
  );
}

function InvoiceCard({ inv, onChange }: { inv: InvoiceView; onChange: () => void }) {
  const { t, can } = useSession();
  const fmt = useFormat();
  const [amount, setAmount] = useState("");
  const [method, setMethod] = useState("cash");
  const [error, setError] = useState<string | null>(null);
  const [key, setKey] = useState(newKey);
  const [rev, setRev] = useState<{ id: string; amount: string; reason: string } | null>(null);
  async function pay(e: FormEvent) {
    e.preventDefault(); setError(null);
    try {
      await api("/v1/payments", { body: { invoiceId: inv.id, amountCents: parseMoneyToCents(amount), method, receivedOn: new Date().toISOString().slice(0, 10), idempotencyKey: key } });
      setAmount(""); setKey(newKey()); onChange();
    } catch (err) { setError((err as Error).message); }
  }
  async function reverse(e: FormEvent) {
    e.preventDefault(); if (!rev) return; setError(null);
    try {
      await api(`/v1/payments/${rev.id}/reverse`, { body: { amountCents: parseMoneyToCents(rev.amount), reason: rev.reason, idempotencyKey: newKey() } });
      setRev(null); onChange();
    } catch (err) { setError((err as Error).message); }
  }
  return (
    <div className="rounded-md border border-slate-200 p-3">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div><span className="font-mono text-sm">{inv.number}</span> · <strong>{inv.studentName}</strong> · <span className="text-sm text-slate-700">{inv.description}</span></div>
        <div className="text-sm">{t("finance.billed")} <Money cents={inv.totalCents} /> · {t("finance.paid")} <Money cents={inv.paidCents} /> · <strong>{t("finance.outstanding")} <Money cents={inv.outstandingCents} /></strong></div>
      </div>
      <div className="mt-2 text-xs text-slate-700">{t("finance.installments")}: {inv.installments.map((i) => <span key={i.seq} className="mr-3">#{i.seq} {fmt.date(i.dueDate)} <Money cents={i.amountCents} /></span>)}</div>
      {inv.payments.length > 0 && (
        <ul className="mt-2 text-sm">
          {inv.payments.map((p) => (
            <li key={p.id} className="flex flex-wrap items-center gap-2">
              <Badge tone={p.kind === "payment" ? "green" : "red"}>{p.kind === "payment" ? "+" : "−"}<Money cents={p.amountCents} /></Badge>
              <span>{t(`finance.method.${p.method}` as MessageKey)} · {fmt.date(p.receivedOn)}</span>
              {can("finance.write") && p.kind === "payment" && <Button variant="ghost" onClick={() => setRev({ id: p.id, amount: "", reason: "" })}>{t("finance.reverse")}</Button>}
            </li>
          ))}
        </ul>
      )}
      {rev && (
        <form onSubmit={reverse} className="mt-2 flex flex-wrap items-end gap-2">
          <Field label={`${t("common.amount")} (EUR)`}><Input required inputMode="decimal" value={rev.amount} onChange={(e) => setRev({ ...rev, amount: e.target.value })} /></Field>
          <Field label={t("finance.reason")}><Input required minLength={3} value={rev.reason} onChange={(e) => setRev({ ...rev, reason: e.target.value })} /></Field>
          <Button type="submit" variant="danger">{t("finance.reverse")}</Button>
          <Button type="button" variant="secondary" onClick={() => setRev(null)}>{t("common.cancel")}</Button>
        </form>
      )}
      {can("finance.write") && inv.outstandingCents > 0 && (
        <form onSubmit={pay} className="mt-2 flex flex-wrap items-end gap-2">
          <Field label={`${t("common.amount")} (EUR)`}><Input required inputMode="decimal" placeholder="100.00" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
          <Field label={t("finance.method")}>
            <Select value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="cash">{t("finance.method.cash")}</option>
              <option value="bank_transfer">{t("finance.method.bank_transfer")}</option>
            </Select>
          </Field>
          <Button type="submit">{t("finance.recordPayment")}</Button>
        </form>
      )}
      {error && <div className="mt-2"><ErrorBox message={error} /></div>}
    </div>
  );
}
