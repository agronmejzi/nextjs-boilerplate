"use client";

import { useState, type FormEvent } from "react";
import type { FinanceOverview, InvoiceView, MessageKey } from "@edu/shared";
import { parseMoneyToCents } from "@edu/shared";
import { api, newKey } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, TabPanel, Tabs, useFormat } from "@/components/ui";

function Figure({ label, children, tone, note }: { label: string; children: React.ReactNode; tone?: string; note?: string }) {
  return (
    <div className="min-w-0 rounded-[15px] border border-line bg-white p-4 shadow-sm sm:p-5">
      <dt className="text-[13px] text-slate-600">{label}</dt>
      <dd className={`mt-2 text-[21px] font-bold tracking-tight tabular-nums sm:text-[25px] ${tone ?? "text-slate-900"}`}>{children}</dd>
      {note && <dd className="mt-1 text-xs text-slate-600">{note}</dd>}
    </div>
  );
}

export default function FinancePage() {
  const { t } = useSession();
  const fmt = useFormat();
  const ov = useApi<FinanceOverview>("/v1/finance/overview");
  const inv = useApi<InvoiceView[]>("/v1/invoices");
  const [tab, setTab] = useState("invoices");
  const reload = () => { ov.reload(); inv.reload(); };
  return (
    <div className="flex flex-col gap-5">
      <PageTitle sub={t("finance.separateNote")}>{t("finance.title")}</PageTitle>
      {ov.loading && !ov.data && <Loading />}
      {ov.error && <ErrorBox message={ov.error} onRetry={ov.reload} />}
      {ov.data && (
        <section aria-labelledby="fin-receivables">
          <h2 id="fin-receivables" className="mb-3 text-[13px] font-semibold uppercase tracking-[0.08em] text-slate-600">{t("finance.allTime")}</h2>
          <dl className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-3">
            <Figure label={t("finance.billed")}><Money cents={ov.data.students.billedCents} currency={ov.data.currency} /></Figure>
            <Figure label={t("finance.paid")} tone="text-[#067a52]"><Money cents={ov.data.students.paidCents} currency={ov.data.currency} /></Figure>
            <Figure label={t("finance.outstanding")} tone={ov.data.students.outstandingCents > 0 ? "text-[#9a5507]" : undefined} note={t("finance.overdueWhere")}>
              <Money cents={ov.data.students.outstandingCents} currency={ov.data.currency} />
            </Figure>
          </dl>
        </section>
      )}
      <Tabs label={t("finance.title")} value={tab} onChange={setTab} tabs={[
        { id: "invoices", label: t("finance.invoices"), count: inv.data?.length },
        { id: "balances", label: t("finance.receivables"), count: ov.data?.students.balances.length },
        { id: "teachers", label: t("finance.payables") },
      ]} />
      <TabPanel id="invoices" active={tab}>
        <Card title={t("finance.invoices")}>
          {inv.loading && !inv.data && <Loading />}
          {inv.error && <ErrorBox message={inv.error} onRetry={inv.reload} />}
          {inv.data && inv.data.length === 0 && <Empty />}
          <div className="flex flex-col gap-3">{inv.data?.map((i) => <InvoiceCard key={i.id} inv={i} onChange={reload} />)}</div>
        </Card>
      </TabPanel>
      <TabPanel id="balances" active={tab}>
        <Card title={t("finance.receivables")}>
          {ov.data && (ov.data.students.balances.length === 0 ? <Empty /> : (
            <Table head={["", t("finance.billed"), t("finance.paid"), t("finance.outstanding")]}>
              {ov.data.students.balances.map((b) => (
                <tr key={b.studentId}><td className="px-2 py-2 font-medium">{b.studentName}</td><td className="px-2 py-2"><Money cents={b.billedCents} /></td><td className="px-2 py-2"><Money cents={b.paidCents} /></td><td className="px-2 py-2 font-semibold"><Money cents={b.outstandingCents} /></td></tr>
              ))}
            </Table>
          ))}
        </Card>
      </TabPanel>
      <TabPanel id="teachers" active={tab}>
        {ov.data && (
          <>
            <dl className="grid grid-cols-1 gap-3 min-[480px]:grid-cols-2">
              <Figure label={t("finance.hours")} note={`${fmt.minutes(ov.data.teachers.approvedMinutes)} · ${t("finance.decimalHours")}`}>{fmt.hours(ov.data.teachers.approvedMinutes)} h</Figure>
              <Figure label={t("common.amount")}><Money cents={ov.data.teachers.approvedAmountCents} currency={ov.data.currency} /></Figure>
            </dl>
            <Card title={t("finance.payables")}>
              <Table head={[t("approvals.teacher"), `${t("finance.hours")} (h)`, t("common.amount"), t("finance.pendingSessions")]}>
                {ov.data.teachers.summaries.map((s) => (
                  <tr key={s.teacherId}><td className="px-2 py-2 font-medium">{s.teacherName}</td><td className="px-2 py-2 tabular-nums" title={fmt.minutes(s.approvedMinutes)}>{fmt.hours(s.approvedMinutes)}</td><td className="px-2 py-2"><Money cents={s.approvedAmountCents} /></td><td className="px-2 py-2">{s.pendingSessions}</td></tr>
                ))}
              </Table>
            </Card>
          </>
        )}
      </TabPanel>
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
    <div className="rounded-md rounded-xl border border-line p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2"><strong className="text-[15px]">{inv.studentName}</strong><span className="font-mono text-xs text-slate-600">{inv.number}</span>
            <Badge tone={inv.outstandingCents === 0 ? "green" : inv.paidCents > 0 ? "amber" : "slate"}>{inv.outstandingCents === 0 ? `✓ ${t("finance.settled")}` : inv.paidCents > 0 ? `◐ ${t("finance.partial")}` : `○ ${t("finance.unpaid")}`}</Badge></div>
          <p className="mt-0.5 text-sm text-slate-700">{inv.description} · {t("finance.due")} {fmt.date(inv.dueDate)}</p>
        </div>
        <dl className="grid grid-cols-3 gap-4 text-right text-sm">
          <div><dt className="text-xs text-slate-600">{t("finance.billed")}</dt><dd className="font-semibold"><Money cents={inv.totalCents} /></dd></div>
          <div><dt className="text-xs text-slate-600">{t("finance.paid")}</dt><dd className="font-semibold text-[#067a52]"><Money cents={inv.paidCents} /></dd></div>
          <div><dt className="text-xs text-slate-600">{t("finance.outstanding")}</dt><dd className="font-bold"><Money cents={inv.outstandingCents} /></dd></div>
        </dl>
      </div>
      <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-700"><span className="font-medium">{t("finance.installments")}:</span>{inv.installments.map((i) => <span key={i.seq} className="tabular-nums">#{i.seq} {fmt.date(i.dueDate)} <Money cents={i.amountCents} /></span>)}</div>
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
        <form onSubmit={pay} className="mt-3 flex flex-wrap items-end gap-2 border-t border-line-soft pt-3">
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
