"use client";

import { useState, type FormEvent } from "react";
import { parseMoneyToCents, type WalletView } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Button, Card, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle } from "@/components/ui";
import { EntryTable, LimitsForm, SandboxNotice, useKey } from "@/components/wallet";

/** Requirement 41, guardian side: balance, simulated top-up, limits and history for each linked child. */
export default function MyWalletPage() {
  const { t } = useSession();
  const d = useApi<WalletView[]>("/v1/wallets/mine");
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("wal.mySub")}>{t("wal.myTitle")}</PageTitle>
      <SandboxNotice />
      {d.loading && !d.data && <Loading />}
      {d.error && <ErrorBox message={d.error} onRetry={d.reload} />}
      {d.data && !d.data.length && <Empty>{t("wal.noChildren")}</Empty>}
      {d.data?.map((w) => <ChildWallet key={w.studentId} w={w} onChanged={d.reload} />)}
    </div>
  );
}

function ChildWallet({ w, onChanged }: { w: WalletView; onChanged: () => void }) {
  const { t } = useSession();
  const [amount, setAmount] = useState("10.00");
  const [key, nextKey] = useKey();
  const [msg, setMsg] = useState<string | null>(null);
  const [showLimits, setShowLimits] = useState(false);
  async function topUp(ev: FormEvent) {
    ev.preventDefault();
    setMsg(null);
    try {
      await api(`/v1/wallets/${w.studentId}/topups`, { body: { amountCents: parseMoneyToCents(amount), idempotencyKey: key } });
      nextKey();
      setMsg(t("wal.toppedUp"));
      onChanged();
    } catch (e) { setMsg((e as Error).message); }
  }
  return (
    <Card title={`${w.studentName}`} actions={<span className="text-lg font-semibold" aria-label={t("wal.balance")}><Money cents={w.balanceCents} /></span>}>
      {w.mode === "off" ? <p className="text-sm">{t("wal.offNote")}</p> : (
        <div className="flex flex-col gap-4">
          <form onSubmit={topUp} className="flex flex-wrap items-end gap-3">
            <Field label={`${t("wal.topUpAmount")} (€)`}><Input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} /></Field>
            <Button type="submit">{t("wal.topUp")}</Button>
            <Button type="button" variant="secondary" onClick={() => setShowLimits(!showLimits)}>{t("wal.limits")}</Button>
            {msg && <span role="status" className="text-sm">{msg}</span>}
          </form>
          {showLimits && <LimitsForm studentId={w.studentId} limits={w.limits} onSaved={onChanged} />}
          {w.entries.length ? <EntryTable entries={w.entries} /> : <Empty>{t("wal.noEntries")}</Empty>}
        </div>
      )}
    </Card>
  );
}
