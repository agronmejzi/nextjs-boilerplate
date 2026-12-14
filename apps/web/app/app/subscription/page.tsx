"use client";

import { useState, type FormEvent } from "react";
import { MODULES, type ChangeRequestView, type MessageKey, type PlanView, type AddonView, type SubscriptionInvoiceView, type SubscriptionView, type Usage } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";
import { InvoiceTable, ModuleList, PriceText, StatusBadge, UsageTable } from "@/components/billing";

interface Overview {
  subscription: SubscriptionView | null; plan: PlanView | null; usage: Usage; invoices: SubscriptionInvoiceView[];
  requests: ChangeRequestView[]; catalog: { plans: PlanView[]; addons: AddonView[] };
}
const REQ_TONE = { open: "amber", applied: "green", declined: "red", withdrawn: "slate" } as const;

export default function SubscriptionPage() {
  const { t, can } = useSession();
  const fmt = useFormat();
  const d = useApi<Overview>(can("subscription.manage") ? "/v1/subscription" : null);
  const [error, setError] = useState<string | null>(null);
  if (!can("subscription.manage")) return <ErrorBox message="403" />;
  const s = d.data?.subscription;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("bill.sub")}>{t("bill.title")}</PageTitle>
      <p className="rounded-[10px] border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{t("bill.illustrativeNote")}</p>
      {d.loading && !d.data && <Loading />}
      {d.error && <ErrorBox message={d.error} onRetry={d.reload} />}
      {error && <ErrorBox message={error} />}
      {d.data && s && (
        <>
          {s.status === "restricted" && <p role="alert" className="rounded-[10px] border border-red-200 bg-red-50 p-3 text-sm text-red-900">{t("bill.restrictedNote")}</p>}
          {s.status === "past_due" && <p role="alert" className="rounded-[10px] border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{t("bill.pastDueNote")} {s.graceDays}</p>}
          <Card title={<span className="flex items-center gap-2">{t("bill.plan")}: {s.planName} <StatusBadge status={s.status} />{s.illustrative && s.status !== "pilot" && <Badge tone="slate">{t("bill.illustrative")}</Badge>}</span>}>
            <dl className="grid gap-3 text-sm sm:grid-cols-2 lg:grid-cols-4">
              <div><dt className="text-slate-600">{t("bill.interval")}</dt><dd>{t(`bill.interval.${s.interval}` as MessageKey)}</dd></div>
              {s.status === "trialing" && s.trialEndsOn && <div><dt className="text-slate-600">{t("bill.trialEnds")}</dt><dd>{fmt.date(s.trialEndsOn)}</dd></div>}
              {s.currentPeriodStart && s.currentPeriodEnd && <div><dt className="text-slate-600">{t("bill.period")}</dt><dd>{fmt.date(s.currentPeriodStart)} – {fmt.date(s.currentPeriodEnd)}</dd></div>}
              {s.status !== "pilot" && <div><dt className="text-slate-600">{t("bill.price")}</dt><dd><PriceText cents={s.priceCents} interval={s.interval} /></dd></div>}
              {s.scheduledChange && <div><dt className="text-slate-600">{t("bill.scheduled")}</dt><dd>{s.scheduledChange.planCode} {t("bill.from")} {fmt.date(s.scheduledChange.effectiveOn)}</dd></div>}
              {s.cancelAtPeriodEnd && <div><dd><Badge tone="red">{t("bill.cancelAtEnd")}</Badge></dd></div>}
            </dl>
            <div className="mt-3"><div className="mb-1 text-sm text-slate-600">{t("bill.modules")}</div><ModuleList modules={s.modules} /></div>
            {s.status === "pilot" && <p className="mt-3 text-sm text-slate-600">{t("bill.pilotNote")}</p>}
          </Card>
          <Card title={t("bill.usage")}><UsageTable usage={d.data.usage} limits={s.status === "pilot" ? null : d.data.plan?.limits ?? null} /></Card>
          <Card title={t("bill.invoices")}>{d.data.invoices.length ? <InvoiceTable invoices={d.data.invoices} /> : <Empty />}</Card>
          <RequestForm data={d.data} onDone={d.reload} />
          <Card title={t("bill.requests")}>
            {d.data.requests.length ? (
              <Table head={[t("bill.plan"), t("bill.addons"), t("bill.note"), t("common.status"), t("common.date"), t("common.actions")]}>
                {d.data.requests.map((r) => (
                  <tr key={r.id}>
                    <td className="px-2 py-1.5">{r.planCode} · {t(`bill.interval.${r.interval}` as MessageKey)}</td>
                    <td className="px-2 py-1.5">{r.addons.map((a) => t(`module.${a}` as MessageKey)).join(", ") || "—"}</td>
                    <td className="px-2 py-1.5">{r.note ?? ""}{r.decisionReason && <div className="text-xs text-slate-600">{r.decisionReason}</div>}</td>
                    <td className="px-2 py-1.5"><Badge tone={REQ_TONE[r.status]}>{t(`bill.req.${r.status}` as MessageKey)}</Badge></td>
                    <td className="px-2 py-1.5">{fmt.dateTime(r.createdAt)}</td>
                    <td className="px-2 py-1.5">{r.status === "open" && <Button variant="secondary" onClick={() => void api(`/v1/subscription/requests/${r.id}/withdraw`, { body: {} }).then(d.reload, (e: Error) => setError(e.message))}>{t("bill.withdraw")}</Button>}</td>
                  </tr>
                ))}
              </Table>
            ) : <Empty />}
          </Card>
        </>
      )}
    </div>
  );
}

function RequestForm({ data, onDone }: { data: Overview; onDone: () => void }) {
  const { t } = useSession();
  const [planCode, setPlanCode] = useState(data.subscription?.planCode ?? "professional");
  const [interval, setInterval] = useState<"monthly" | "annual">(data.subscription?.interval ?? "monthly");
  const [addons, setAddons] = useState<string[]>(data.subscription?.addons ?? []);
  const [note, setNote] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const plan = data.catalog.plans.find((p) => p.code === planCode);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null); setMsg(null);
    try { await api("/v1/subscription/requests", { body: { planCode, interval, addons, note: note || undefined } }); setMsg(t("bill.sent")); setNote(""); onDone(); } catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={t("bill.request")}>
      <form onSubmit={(e) => void submit(e)} className="flex flex-col gap-3">
        <div className="grid gap-3 sm:grid-cols-3">
          <Field label={t("bill.plan")}>
            <Select value={planCode} onChange={(e) => setPlanCode(e.target.value)}>
              {data.catalog.plans.filter((p) => p.active).map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}
            </Select>
          </Field>
          <Field label={t("bill.interval")}>
            <Select value={interval} onChange={(e) => setInterval(e.target.value as "monthly" | "annual")}>
              <option value="monthly">{t("bill.interval.monthly")}</option><option value="annual">{t("bill.interval.annual")}</option>
            </Select>
          </Field>
          <div className="text-sm"><div className="text-slate-600">{t("bill.price")}</div>
            {plan && <PriceText cents={interval === "annual" ? plan.annualCents : plan.monthlyCents} interval={interval} />}
            {plan && <Badge tone={plan.pricingStatus === "approved" ? "green" : "slate"}>{t(plan.pricingStatus === "approved" ? "bill.approved" : "bill.illustrative")}</Badge>}
          </div>
        </div>
        <fieldset>
          <legend className="mb-1 text-sm font-medium">{t("bill.addons")}</legend>
          <div className="grid gap-1 sm:grid-cols-3">
            {MODULES.map((m) => {
              const included = plan?.modules.includes(m) ?? false;
              const a = data.catalog.addons.find((x) => x.code === m);
              return (
                <label key={m} className="flex items-center gap-2 text-sm">
                  <input type="checkbox" disabled={included} checked={included || addons.includes(m)}
                    onChange={(e) => setAddons(e.target.checked ? [...addons, m] : addons.filter((x) => x !== m))} />
                  {t(`module.${m}` as MessageKey)} <span className="text-xs text-slate-600">{included ? t("bill.included") : a && <PriceText cents={interval === "annual" ? a.annualCents : a.monthlyCents} />}</span>
                </label>
              );
            })}
          </div>
        </fieldset>
        <Field label={t("bill.note")}><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
        <p className="text-xs text-slate-600">{t("bill.requestNote")}</p>
        {error && <ErrorBox message={error} />}
        {msg && <p className="text-sm text-green-800">{msg}</p>}
        <div><Button type="submit">{t("bill.send")}</Button></div>
      </form>
    </Card>
  );
}
