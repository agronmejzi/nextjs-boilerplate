"use client";

import { useState, type FormEvent } from "react";
import { WALLET_CATEGORIES, parseMoneyToCents, type MessageKey, type WalletEntryView, type WalletLimits } from "@edu/shared";
import { api, newKey } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Badge, Button, Field, Input, Money, Table, useFormat } from "@/components/ui";

const KIND_TONE = { topup: "green", purchase: "slate", refund: "blue" } as const;

/** Shown on every wallet screen: real money is disabled in code, not by a setting. */
export function SandboxNotice() {
  const { t } = useSession();
  return <p role="note" className="rounded-[10px] border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{t("wal.sandboxNote")}</p>;
}

export function EntryTable({ entries, onRefund }: { entries: WalletEntryView[]; onRefund?: (e: WalletEntryView) => void }) {
  const { t } = useSession();
  const f = useFormat();
  return (
    <Table head={[t("wal.when"), t("wal.kind"), t("wal.category"), t("wal.merchant"), t("wal.amount"), ""]}>
      {entries.map((e) => (
        <tr key={e.id}>
          <td className="p-2">{f.dateTime(e.at)}</td>
          <td className="p-2"><Badge tone={KIND_TONE[e.kind]}>{t(`wal.kind.${e.kind}` as MessageKey)}</Badge> {e.simulated && <Badge tone="amber">{t("wal.simulated")}</Badge>}</td>
          <td className="p-2">{e.category ? t(`wal.cat.${e.category}` as MessageKey) : "—"}</td>
          <td className="p-2">{e.merchant ?? e.reason ?? "—"}{e.kind === "refund" && e.reason ? ` · ${e.reason}` : ""}</td>
          <td className={`p-2 text-right ${e.amountCents < 0 ? "text-red-800" : "text-green-800"}`}><Money cents={e.amountCents} />{e.refundedCents > 0 && <div className="text-xs text-slate-600">{t("wal.refunded")} <Money cents={e.refundedCents} /></div>}</td>
          <td className="p-2">{onRefund && e.kind === "purchase" && e.refundedCents < -e.amountCents && <Button variant="secondary" onClick={() => onRefund(e)}>{t("wal.refund")}</Button>}</td>
        </tr>
      ))}
    </Table>
  );
}

const eur = (c: number | null | undefined) => (c === null || c === undefined ? "" : (c / 100).toFixed(2));

export function LimitsForm({ studentId, limits, onSaved }: { studentId: string; limits: WalletLimits; onSaved: () => void }) {
  const { t } = useSession();
  const [daily, setDaily] = useState(eur(limits.dailyLimitCents));
  const [low, setLow] = useState(eur(limits.lowBalanceCents));
  const [cats, setCats] = useState<Record<string, string>>(Object.fromEntries(Object.entries(limits.categoryLimits).map(([k, v]) => [k, eur(v)])));
  const [blocked, setBlocked] = useState<string[]>(limits.blockedCategories);
  const [msg, setMsg] = useState<string | null>(null);
  async function save(ev: FormEvent) {
    ev.preventDefault();
    setMsg(null);
    try {
      const categoryLimits = Object.fromEntries(Object.entries(cats).filter(([, v]) => v.trim()).map(([k, v]) => [k, parseMoneyToCents(v)]));
      await api(`/v1/wallets/${studentId}/limits`, { method: "PUT", body: { dailyLimitCents: daily.trim() ? parseMoneyToCents(daily) : null, categoryLimits, blockedCategories: blocked, lowBalanceCents: low.trim() ? parseMoneyToCents(low) : 0 } });
      setMsg(t("wal.saved"));
      onSaved();
    } catch (e) { setMsg((e as Error).message); }
  }
  return (
    <form onSubmit={save} className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("wal.dailyLimit")} hint={t("wal.emptyNoLimit")}><Input inputMode="decimal" value={daily} onChange={(e) => setDaily(e.target.value)} /></Field>
        <Field label={t("wal.lowBalance")}><Input inputMode="decimal" value={low} onChange={(e) => setLow(e.target.value)} /></Field>
      </div>
      <fieldset className="grid gap-2 sm:grid-cols-2">
        <legend className="mb-1 text-sm font-medium">{t("wal.perCategory")}</legend>
        {WALLET_CATEGORIES.map((c) => (
          <div key={c} className="flex items-end gap-2">
            <Field label={`${t(`wal.cat.${c}` as MessageKey)} (${t("wal.perDay")})`}><Input inputMode="decimal" value={cats[c] ?? ""} disabled={blocked.includes(c)} onChange={(e) => setCats({ ...cats, [c]: e.target.value })} /></Field>
            <label className="mb-2 flex items-center gap-1 text-sm"><input type="checkbox" checked={blocked.includes(c)} onChange={(e) => setBlocked(e.target.checked ? [...blocked, c] : blocked.filter((x) => x !== c))} />{t("wal.block")}</label>
          </div>
        ))}
      </fieldset>
      <div className="flex items-center gap-3"><Button type="submit">{t("wal.saveLimits")}</Button>{msg && <span role="status" className="text-sm">{msg}</span>}</div>
    </form>
  );
}

export function useKey() {
  const [k, setK] = useState(newKey);
  return [k, () => setK(newKey())] as const;
}
