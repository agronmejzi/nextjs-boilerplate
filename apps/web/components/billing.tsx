"use client";

import type { BillingInterval, LimitKey, MessageKey, PlanLimits, SubscriptionInvoiceView, SubscriptionStatus, Usage } from "@edu/shared";
import { LIMIT_KEYS } from "@edu/shared";
import { useSession } from "@/lib/session";
import { Badge, Money, Table, useFormat } from "@/components/ui";

export const STATUS_TONE: Record<SubscriptionStatus, "green" | "blue" | "amber" | "red" | "slate" | "purple"> = {
  pilot: "purple", trialing: "blue", active: "green", past_due: "amber", restricted: "red", cancelled: "slate",
};
const INVOICE_TONE = { illustrative: "slate", open: "amber", paid: "green", void: "slate" } as const;

export function StatusBadge({ status }: { status: SubscriptionStatus }) {
  const { t } = useSession();
  return <Badge tone={STATUS_TONE[status]}>{t(`bill.status.${status}` as MessageKey)}</Badge>;
}

export function PriceText({ cents, interval }: { cents: number | null; interval?: BillingInterval }) {
  const { t } = useSession();
  if (cents === null) return <span>{t("bill.byQuote")}</span>;
  return <span><Money cents={cents} />{interval ? ` / ${t(`bill.interval.${interval}` as MessageKey).toLowerCase()}` : ""}</span>;
}

export function ModuleList({ modules }: { modules: readonly string[] }) {
  const { t } = useSession();
  if (!modules.length) return <span className="text-sm text-slate-600">{t("bill.noModules")}</span>;
  return <div className="flex flex-wrap gap-1">{modules.map((m) => <Badge key={m} tone="blue">{t(`module.${m}` as MessageKey)}</Badge>)}</div>;
}

export function UsageTable({ usage, limits }: { usage: Usage; limits: PlanLimits | null }) {
  const { t } = useSession();
  return (
    <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {LIMIT_KEYS.map((k: LimitKey) => {
        const limit = limits?.[k] ?? null;
        const pct = limit ? Math.min(100, Math.round((usage[k] / limit) * 100)) : 0;
        const tone = pct >= 100 ? "bg-red-600" : pct >= 80 ? "bg-amber-500" : "bg-blue-600";
        return (
          <div key={k} className="rounded-[10px] border border-line p-3">
            <div className="text-sm text-slate-700">{t(`bill.limit.${k}` as MessageKey)}</div>
            <div className="text-lg font-semibold tabular-nums">{usage[k]} <span className="text-sm font-normal text-slate-600">/ {limit === null ? t("bill.unlimited") : limit}</span></div>
            {limit !== null && <div className="mt-1 h-1.5 rounded bg-slate-200" role="meter" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} aria-label={t(`bill.limit.${k}` as MessageKey)}><div className={`h-1.5 rounded ${tone}`} style={{ width: `${pct}%` }} /></div>}
          </div>
        );
      })}
    </div>
  );
}

export function InvoiceTable({ invoices, actions }: { invoices: SubscriptionInvoiceView[]; actions?: (i: SubscriptionInvoiceView) => React.ReactNode }) {
  const { t } = useSession();
  const fmt = useFormat();
  return (
    <Table head={[t("bill.number"), t("bill.periodCol"), t("bill.due"), t("common.amount"), t("common.status"), ...(actions ? [t("common.actions")] : [])]}>
      {invoices.map((i) => (
        <tr key={i.id}>
          <td className="px-2 py-1.5"><strong>{i.number}</strong><div className="text-xs text-slate-600">{i.lines.map((l) => l.description).join(" · ")}</div></td>
          <td className="px-2 py-1.5">{fmt.date(i.periodStart)} – {fmt.date(i.periodEnd)}</td>
          <td className="px-2 py-1.5">{fmt.date(i.dueOn)}</td>
          <td className="px-2 py-1.5 tabular-nums"><Money cents={i.totalCents} currency={i.currency} /></td>
          <td className="px-2 py-1.5"><Badge tone={INVOICE_TONE[i.status]}>{t(`bill.inv.${i.status}` as MessageKey)}</Badge>{i.paymentReference && <div className="text-xs text-slate-600">{i.paymentReference}</div>}</td>
          {actions && <td className="px-2 py-1.5">{actions(i)}</td>}
        </tr>
      ))}
    </Table>
  );
}
