"use client";

import { useState, type FormEvent } from "react";
import { WALLET_CATEGORIES, parseMoneyToCents, type MessageKey, type StudentSummary, type WalletEntryView, type WalletOverview, type WalletReconciliation, type WalletView } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, DateInput } from "@/components/ui";
import { EntryTable, LimitsForm, SandboxNotice, useKey } from "@/components/wallet";

const today = () => new Date().toISOString().slice(0, 10);

/** Requirement 41, school side: point of sale, balances, refunds and daily reconciliation (sandbox only). */
export default function WalletPage() {
  const { t, can } = useSession();
  const ov = useApi<WalletOverview>(can("wallet.manage") ? "/v1/wallet/overview" : null);
  const [openId, setOpenId] = useState<string | null>(null);
  const [rev, setRev] = useState(0);
  const changed = () => { ov.reload(); setRev((r) => r + 1); };
  const [error, setError] = useState<string | null>(null);
  if (!can("wallet.manage")) return <ErrorBox message="403" />;
  async function setMode(mode: "off" | "sandbox") {
    setError(null);
    try { await api("/v1/wallet/mode", { method: "PUT", body: { mode } }); ov.reload(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("wal.sub")}>{t("wal.title")}</PageTitle>
      <SandboxNotice />
      {error && <ErrorBox message={error} />}
      {ov.loading && !ov.data && <Loading />}
      {ov.error && <ErrorBox message={ov.error} onRetry={ov.reload} />}
      {ov.data && (
        <>
          <Card title={<span className="flex items-center gap-2">{t("wal.mode")} <Badge tone={ov.data.mode === "sandbox" ? "amber" : "slate"}>{t(`wal.mode.${ov.data.mode}` as MessageKey)}</Badge></span>}
            actions={<Button variant="secondary" onClick={() => setMode(ov.data!.mode === "off" ? "sandbox" : "off")}>{ov.data.mode === "off" ? t("wal.enableSandbox") : t("wal.turnOff")}</Button>}>
            <p className="text-sm text-slate-700">{t("wal.realMoneyOff")}</p>
          </Card>
          {ov.data.mode === "sandbox" && <PointOfSale onDone={(id) => { changed(); setOpenId(id); }} />}
          <Card title={t("wal.balances")}>
            <Table head={[t("wal.student"), t("wal.balance"), t("wal.entries"), ""]}>
              {ov.data.students.map((s) => (
                <tr key={s.studentId}>
                  <td className="p-2">{s.name}</td>
                  <td className="p-2 text-right"><Money cents={s.balanceCents} /></td>
                  <td className="p-2 text-right">{s.entries}</td>
                  <td className="p-2"><Button variant="ghost" onClick={() => setOpenId(openId === s.studentId ? null : s.studentId)}>{t("wal.open")}</Button></td>
                </tr>
              ))}
            </Table>
          </Card>
          {openId && <StudentWallet key={`${openId}-${rev}`} id={openId} onChanged={changed} />}
          <Reconciliation key={rev} />
        </>
      )}
    </div>
  );
}

function PointOfSale({ onDone }: { onDone: (studentId: string | null) => void }) {
  const { t } = useSession();
  const students = useApi<StudentSummary[]>("/v1/students");
  const [source, setSource] = useState<"manual" | "rfid" | "qr">("manual");
  const [studentId, setStudentId] = useState("");
  const [credential, setCredential] = useState("");
  const [amount, setAmount] = useState("");
  const [category, setCategory] = useState<string>("cafeteria");
  const [merchant, setMerchant] = useState("Kafeteria");
  const [key, nextKey] = useKey();
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setMsg(null);
    try {
      const body = { source, amountCents: parseMoneyToCents(amount), category, merchant, idempotencyKey: key, ...(source === "manual" ? { studentId } : { credential }) };
      const r = await api<{ balanceCents: number }>("/v1/wallet/charges", { body });
      nextKey();
      setMsg({ ok: true, text: `${t("wal.charged")} ${(r.balanceCents / 100).toFixed(2)} €` });
      setAmount(""); setCredential("");
      onDone(source === "manual" ? studentId : null);
    } catch (e) {
      const code = (e as Error & { code?: string }).code;
      setMsg({ ok: false, text: code && ["insufficient_balance", "daily_limit", "category_limit", "category_blocked", "unknown_credential"].includes(code) ? t(`wal.err.${code}` as MessageKey) : (e as Error).message });
    }
  }
  return (
    <Card title={t("wal.pos")}>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
        <Field label={t("wal.source")}>
          <Select value={source} onChange={(e) => setSource(e.target.value as typeof source)}>
            {(["manual", "rfid", "qr"] as const).map((s) => <option key={s} value={s}>{t(`wal.source.${s}` as MessageKey)}</option>)}
          </Select>
        </Field>
        {source === "manual" ? (
          <Field label={t("wal.student")}>
            <Select value={studentId} onChange={(e) => setStudentId(e.target.value)} required>
              <option value="">—</option>
              {students.data?.filter((s) => s.status === "active").map((s) => <option key={s.id} value={s.id}>{s.firstName} {s.lastName}</option>)}
            </Select>
          </Field>
        ) : <Field label={t("wal.credential")}><Input value={credential} onChange={(e) => setCredential(e.target.value)} required autoComplete="off" /></Field>}
        <Field label={t("wal.category")}>
          <Select value={category} onChange={(e) => setCategory(e.target.value)}>
            {WALLET_CATEGORIES.map((c) => <option key={c} value={c}>{t(`wal.cat.${c}` as MessageKey)}</option>)}
          </Select>
        </Field>
        <Field label={t("wal.merchant")}><Input value={merchant} onChange={(e) => setMerchant(e.target.value)} required /></Field>
        <Field label={`${t("wal.amount")} (€)`}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
        <div className="flex items-end"><Button type="submit">{t("wal.charge")}</Button></div>
      </form>
      {msg && <p role={msg.ok ? "status" : "alert"} className={`mt-2 text-sm ${msg.ok ? "text-green-800" : "text-red-800"}`}>{msg.text}</p>}
    </Card>
  );
}

function StudentWallet({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { t } = useSession();
  const w = useApi<WalletView>(`/v1/wallets/${id}`);
  const [refunding, setRefunding] = useState<WalletEntryView | null>(null);
  const [amount, setAmount] = useState("");
  const [reason, setReason] = useState("");
  const [key, nextKey] = useKey();
  const [error, setError] = useState<string | null>(null);
  async function refund(ev: FormEvent) {
    ev.preventDefault();
    if (!refunding) return;
    setError(null);
    try {
      await api(`/v1/wallet/entries/${refunding.id}/refund`, { body: { amountCents: parseMoneyToCents(amount), reason, idempotencyKey: key } });
      nextKey(); setRefunding(null); setReason(""); w.reload(); onChanged();
    } catch (e) { setError((e as Error).message); }
  }
  if (!w.data) return w.error ? <ErrorBox message={w.error} /> : <Loading />;
  return (
    <Card title={`${w.data.studentName}`} actions={<span className="text-lg font-semibold"><Money cents={w.data.balanceCents} /></span>}>
      <div className="flex flex-col gap-4">
        {refunding && (
          <form onSubmit={refund} className="flex flex-wrap items-end gap-3 rounded-[10px] border border-line p-3">
            <span className="text-sm">{t("wal.refundOf")} {refunding.merchant} (<Money cents={-refunding.amountCents - refunding.refundedCents} />)</span>
            <Field label={`${t("wal.amount")} (€)`}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
            <Field label={t("wal.reason")}><Input value={reason} onChange={(e) => setReason(e.target.value)} required minLength={3} /></Field>
            <Button type="submit">{t("wal.confirmRefund")}</Button>
            <Button type="button" variant="ghost" onClick={() => setRefunding(null)}>{t("common.cancel")}</Button>
          </form>
        )}
        {error && <ErrorBox message={error} />}
        <EntryTable entries={w.data.entries} onRefund={(e) => { setRefunding(e); setAmount(((-e.amountCents - e.refundedCents) / 100).toFixed(2)); }} />
        <details><summary className="cursor-pointer text-sm font-medium">{t("wal.limits")}</summary><div className="mt-3"><LimitsForm studentId={id} limits={w.data.limits} onSaved={w.reload} /></div></details>
      </div>
    </Card>
  );
}

function Reconciliation() {
  const { t } = useSession();
  const [day, setDay] = useState(today);
  const r = useApi<WalletReconciliation>(`/v1/wallet/reconciliation?date=${day}`);
  return (
    <Card title={t("wal.reconciliation")} actions={<DateInput aria-label={t("wal.day")} value={day} onChange={(e) => setDay(e.target.value)} />}>
      {r.data ? (
        <div className="flex flex-col gap-2 text-sm">
          <p><Badge tone={r.data.matched ? "green" : "red"}>{r.data.matched ? t("wal.matched") : t("wal.notMatched")}</Badge> {t("wal.partnerTopups")}: {r.data.partnerTopups.count} · <Money cents={r.data.partnerTopups.cents} /></p>
          <Table head={[t("wal.kind"), t("wal.count"), t("wal.amount")]}>
            {(["topup", "purchase", "refund"] as const).map((k) => (
              <tr key={k}><td className="p-2">{t(`wal.kind.${k}` as MessageKey)}</td><td className="p-2 text-right">{r.data!.ledger[k]?.count ?? 0}</td><td className="p-2 text-right"><Money cents={r.data!.ledger[k]?.cents ?? 0} /></td></tr>
            ))}
          </Table>
          <p>{t("wal.held")}: <Money cents={r.data.heldCents} /> · {t("wal.negative")}: {r.data.negativeBalances.length}{r.data.unmatched.length ? ` · ${t("wal.unmatched")}: ${r.data.unmatched.length}` : ""}</p>
        </div>
      ) : r.error ? <ErrorBox message={r.error} /> : <Loading />}
    </Card>
  );
}
