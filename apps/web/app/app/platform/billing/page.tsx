"use client";

import { useState } from "react";
import { MODULES, type AddonView, type ChangeRequestView, type MessageKey, type PlanView, type SubscriptionInvoiceView, type SubscriptionView, type Usage } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";
import { InvoiceTable, ModuleList, PriceText, StatusBadge, UsageTable } from "@/components/billing";

interface Catalog { plans: PlanView[]; addons: AddonView[] }
interface SubRow {
  orgId: string; orgName: string; orgSlug: string; status: SubscriptionView["status"]; planCode: string; interval: "monthly" | "annual";
  modules: string[]; trialEndsOn: string | null; currentPeriodEnd: string | null; illustrative: boolean; openCents: number; openRequests: number;
}
interface Detail {
  subscription: SubscriptionView; plan: PlanView; usage: Usage; invoices: SubscriptionInvoiceView[]; requests: ChangeRequestView[];
  catalog: Catalog; events: { type: string; data: Record<string, unknown>; at: string; actorName: string | null }[];
}
const toCents = (v: string) => (v.trim() === "" ? null : Math.round(Number(v.replace(",", ".")) * 100));
const fromCents = (c: number | null) => (c === null ? "" : (c / 100).toFixed(2));

export default function PlatformBillingPage() {
  const { t, me } = useSession();
  const cat = useApi<Catalog>(me?.isPlatformAdmin ? "/v1/platform/billing/catalog" : null);
  const subs = useApi<SubRow[]>(me?.isPlatformAdmin ? "/v1/platform/billing/subscriptions" : null);
  const [confirm, setConfirm] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  const fmt = useFormat();
  if (!me?.isPlatformAdmin) return <ErrorBox message="403" />;
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); cat.reload(); subs.reload(); } catch (e) { setError((e as Error).message); } };
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("pb.sub")}>{t("pb.title")}</PageTitle>
      <p className="rounded-[10px] border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">{t("pb.ownerNote")}</p>
      {error && <ErrorBox message={error} />}
      <Card title={t("pb.catalog")}>
        <Field label={t("pb.confirmLabel")}><Input value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="APPROVE PRICING" /></Field>
        {cat.loading && !cat.data && <Loading />}
        {cat.error && <ErrorBox message={cat.error} onRetry={cat.reload} />}
        {cat.data && (
          <>
            <Table head={[t("bill.plan"), t("pb.monthly"), t("pb.annual"), t("pb.trialDays"), t("pb.modulesIncluded"), t("pb.limits"), t("common.status"), t("common.actions")]}>
              {cat.data.plans.map((p) => <PlanRow key={p.code} plan={p} confirm={confirm} act={act} />)}
            </Table>
            <h3 className="mt-4 mb-2 font-semibold">{t("pb.addonsTitle")}</h3>
            <Table head={[t("bill.addons"), t("pb.monthly"), t("pb.annual"), t("common.status"), t("common.actions")]}>
              {cat.data.addons.map((a) => <AddonRow key={a.code} addon={a} confirm={confirm} act={act} />)}
            </Table>
          </>
        )}
      </Card>
      <Card title={t("pb.subscriptions")}>
        {subs.loading && !subs.data && <Loading />}
        {subs.error && <ErrorBox message={subs.error} onRetry={subs.reload} />}
        {subs.data && (
          <Table head={[t("pb.school"), t("common.status"), t("bill.plan"), t("bill.modules"), t("bill.period"), t("pb.openBalance"), t("pb.requestsOpen"), t("common.actions")]}>
            {subs.data.map((s) => (
              <tr key={s.orgId}>
                <td className="px-2 py-1.5"><strong>{s.orgName}</strong><div className="text-xs text-slate-600">{s.orgSlug}</div></td>
                <td className="px-2 py-1.5"><StatusBadge status={s.status} /></td>
                <td className="px-2 py-1.5">{s.planCode} · {t(`bill.interval.${s.interval}` as MessageKey)}{s.illustrative && s.status !== "pilot" && <div><Badge tone="slate">{t("bill.illustrative")}</Badge></div>}</td>
                <td className="px-2 py-1.5"><ModuleList modules={s.modules} /></td>
                <td className="px-2 py-1.5">{s.status === "trialing" && s.trialEndsOn ? `${t("bill.trialEnds")} ${fmt.date(s.trialEndsOn)}` : s.currentPeriodEnd ? fmt.date(s.currentPeriodEnd) : "—"}</td>
                <td className="px-2 py-1.5 tabular-nums"><Money cents={s.openCents} /></td>
                <td className="px-2 py-1.5">{s.openRequests ? <Badge tone="amber">{s.openRequests}</Badge> : 0}</td>
                <td className="px-2 py-1.5"><Button variant="secondary" aria-expanded={open === s.orgId} onClick={() => setOpen(open === s.orgId ? null : s.orgId)}>{t("pb.manage")}</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {open && <SchoolDetail key={open} orgId={open} name={subs.data?.find((s) => s.orgId === open)?.orgName ?? ""} onChanged={() => subs.reload()} />}
    </div>
  );
}

function PlanRow({ plan, confirm, act }: { plan: PlanView; confirm: string; act: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useSession();
  const [m, setM] = useState(fromCents(plan.monthlyCents));
  const [a, setA] = useState(fromCents(plan.annualCents));
  const [trial, setTrial] = useState(String(plan.trialDays));
  const dirty = m !== fromCents(plan.monthlyCents) || a !== fromCents(plan.annualCents) || trial !== String(plan.trialDays);
  return (
    <tr>
      <td className="px-2 py-1.5"><strong>{plan.name}</strong><div className="text-xs text-slate-600">{plan.code}</div></td>
      <td className="px-2 py-1.5"><Input aria-label={`${plan.name} ${t("pb.monthly")}`} className="w-24" value={m} onChange={(e) => setM(e.target.value)} placeholder={t("bill.byQuote")} /></td>
      <td className="px-2 py-1.5"><Input aria-label={`${plan.name} ${t("pb.annual")}`} className="w-24" value={a} onChange={(e) => setA(e.target.value)} placeholder={t("bill.byQuote")} /></td>
      <td className="px-2 py-1.5"><Input aria-label={`${plan.name} ${t("pb.trialDays")}`} className="w-16" value={trial} onChange={(e) => setTrial(e.target.value)} /></td>
      <td className="px-2 py-1.5"><ModuleList modules={plan.modules} /></td>
      <td className="px-2 py-1.5 text-xs text-slate-700">{(["students", "staff", "campuses"] as const).map((k) => `${t(`bill.limit.${k}` as MessageKey)}: ${plan.limits[k] ?? t("bill.unlimited")}`).join(" · ")}</td>
      <td className="px-2 py-1.5"><Badge tone={plan.pricingStatus === "approved" ? "green" : "slate"}>{t(plan.pricingStatus === "approved" ? "bill.approved" : "bill.illustrative")}</Badge></td>
      <td className="px-2 py-1.5">
        <div className="flex flex-wrap gap-1">
          <Button variant="secondary" disabled={!dirty} onClick={() => void act(() => api(`/v1/platform/billing/plans/${plan.code}`, { method: "PATCH", body: { monthlyCents: toCents(m), annualCents: toCents(a), trialDays: Number(trial) } }))}>{t("common.save")}</Button>
          {plan.pricingStatus !== "approved" && plan.monthlyCents !== null && (
            <Button disabled={confirm !== "APPROVE PRICING" || dirty} onClick={() => void act(() => api(`/v1/platform/billing/plans/${plan.code}/approve-pricing`, { body: { confirm } }))}>{t("pb.approve")}</Button>
          )}
        </div>
      </td>
    </tr>
  );
}

function AddonRow({ addon, confirm, act }: { addon: AddonView; confirm: string; act: (fn: () => Promise<unknown>) => Promise<void> }) {
  const { t } = useSession();
  const [m, setM] = useState(fromCents(addon.monthlyCents));
  const [a, setA] = useState(fromCents(addon.annualCents));
  const dirty = m !== fromCents(addon.monthlyCents) || a !== fromCents(addon.annualCents);
  const name = t(`module.${addon.code}` as MessageKey);
  return (
    <tr>
      <td className="px-2 py-1.5">{name}</td>
      <td className="px-2 py-1.5"><Input aria-label={`${name} ${t("pb.monthly")}`} className="w-24" value={m} onChange={(e) => setM(e.target.value)} /></td>
      <td className="px-2 py-1.5"><Input aria-label={`${name} ${t("pb.annual")}`} className="w-24" value={a} onChange={(e) => setA(e.target.value)} /></td>
      <td className="px-2 py-1.5"><Badge tone={addon.pricingStatus === "approved" ? "green" : "slate"}>{t(addon.pricingStatus === "approved" ? "bill.approved" : "bill.illustrative")}</Badge></td>
      <td className="px-2 py-1.5">
        <div className="flex flex-wrap gap-1">
          <Button variant="secondary" disabled={!dirty} onClick={() => void act(() => api(`/v1/platform/billing/addons/${addon.code}`, { method: "PATCH", body: { monthlyCents: toCents(m), annualCents: toCents(a) } }))}>{t("common.save")}</Button>
          {addon.pricingStatus !== "approved" && <Button disabled={confirm !== "APPROVE PRICING" || dirty} onClick={() => void act(() => api(`/v1/platform/billing/addons/${addon.code}/approve-pricing`, { body: { confirm } }))}>{t("pb.approve")}</Button>}
        </div>
      </td>
    </tr>
  );
}

function SchoolDetail({ orgId, name, onChanged }: { orgId: string; name: string; onChanged: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const d = useApi<Detail>(`/v1/platform/organizations/${orgId}/subscription`);
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  const [form, setForm] = useState<{ planCode: string; interval: "monthly" | "annual"; addons: string[]; when: "now" | "period_end" } | null>(null);
  const base = `/v1/platform/organizations/${orgId}`;
  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setError(null); setMsg(null);
    try { const r = await fn(); if (ok) setMsg(ok); else if (r && typeof r === "object" && "scheduled" in r) setMsg(t((r as { scheduled: boolean }).scheduled ? "pb.scheduledMsg" : "pb.appliedMsg")); d.reload(); onChanged(); } catch (e) { setError((e as Error).message); }
  };
  if (d.loading && !d.data) return <Card><Loading /></Card>;
  if (d.error) return <Card><ErrorBox message={d.error} onRetry={d.reload} /></Card>;
  if (!d.data) return null;
  const s = d.data.subscription;
  const f = form ?? { planCode: s.planCode, interval: s.interval, addons: s.addons, when: "now" as const };
  const plan = d.data.catalog.plans.find((p) => p.code === f.planCode);
  return (
    <section aria-label={name} className="flex flex-col gap-4">
      <Card title={<span className="flex items-center gap-2">{name} <StatusBadge status={s.status} /></span>}
        actions={<div className="flex flex-wrap gap-1">
          {s.status === "trialing" && <Button variant="secondary" disabled={reason.length < 3} onClick={() => void act(() => api(`${base}/subscription/extend-trial`, { body: { days: 14, reason } }), t("pb.appliedMsg"))}>{t("pb.extendTrial")}</Button>}
          {s.status !== "cancelled" && s.status !== "pilot" && <Button variant="danger" disabled={reason.length < 3} onClick={() => void act(() => api(`${base}/subscription/cancel`, { body: { atPeriodEnd: true, reason } }), t("pb.appliedMsg"))}>{t("pb.cancel")}</Button>}
          <Button variant="ghost" onClick={() => void act(() => api(`${base}/subscription/process`, { body: {} }), t("pb.appliedMsg"))}>{t("pb.process")}</Button>
        </div>}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t("pb.reason")}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
          <Field label={t("pb.reference")}><Input value={reference} onChange={(e) => setReference(e.target.value)} placeholder="BANK-…" /></Field>
        </div>
        {error && <ErrorBox message={error} />}
        {msg && <p className="mt-2 text-sm text-green-800" role="status">{msg}</p>}
        <div className="mt-3"><ModuleList modules={s.modules} /></div>
        {s.scheduledChange && <p className="mt-2 text-sm">{t("bill.scheduled")}: {s.scheduledChange.planCode} {t("bill.from")} {fmt.date(s.scheduledChange.effectiveOn)}</p>}
      </Card>
      <Card title={t("bill.usage")}><UsageTable usage={d.data.usage} limits={s.status === "pilot" ? null : d.data.plan.limits} /></Card>
      <Card title={t("bill.requests")}>
        {d.data.requests.length ? (
          <Table head={[t("bill.plan"), t("bill.addons"), t("bill.note"), t("common.status"), t("common.actions")]}>
            {d.data.requests.map((r) => (
              <tr key={r.id}>
                <td className="px-2 py-1.5">{r.planCode} · {t(`bill.interval.${r.interval}` as MessageKey)}<div className="text-xs text-slate-600">{r.requestedBy} · {fmt.dateTime(r.createdAt)}</div></td>
                <td className="px-2 py-1.5">{r.addons.map((a) => t(`module.${a}` as MessageKey)).join(", ") || "—"}</td>
                <td className="px-2 py-1.5">{r.note}</td>
                <td className="px-2 py-1.5">{t(`bill.req.${r.status}` as MessageKey)}</td>
                <td className="px-2 py-1.5">{r.status === "open" && <div className="flex gap-1">
                  <Button onClick={() => void act(() => api(`${base}/subscription/change`, { body: { planCode: r.planCode, interval: r.interval, addons: r.addons, when: "now", requestId: r.id } }))}>{t("pb.applyRequest")}</Button>
                  <Button variant="danger" disabled={reason.length < 3} onClick={() => void act(() => api(`${base}/subscription-requests/${r.id}/decline`, { body: { reason } }), t("pb.appliedMsg"))}>{t("pb.decline")}</Button>
                </div>}</td>
              </tr>
            ))}
          </Table>
        ) : <Empty />}
      </Card>
      <Card title={t("pb.change")}>
        <div className="grid gap-3 sm:grid-cols-4">
          <Field label={t("bill.plan")}><Select value={f.planCode} onChange={(e) => setForm({ ...f, planCode: e.target.value })}>{d.data.catalog.plans.filter((p) => p.active).map((p) => <option key={p.code} value={p.code}>{p.name}</option>)}</Select></Field>
          <Field label={t("bill.interval")}><Select value={f.interval} onChange={(e) => setForm({ ...f, interval: e.target.value as "monthly" | "annual" })}><option value="monthly">{t("bill.interval.monthly")}</option><option value="annual">{t("bill.interval.annual")}</option></Select></Field>
          <Field label={t("pb.when")}><Select value={f.when} onChange={(e) => setForm({ ...f, when: e.target.value as "now" | "period_end" })}><option value="now">{t("pb.now")}</option><option value="period_end">{t("pb.periodEnd")}</option></Select></Field>
          <div className="text-sm"><div className="text-slate-600">{t("bill.price")}</div>{plan && <PriceText cents={f.interval === "annual" ? plan.annualCents : plan.monthlyCents} interval={f.interval} />}</div>
        </div>
        <div className="mt-2 grid gap-1 sm:grid-cols-3">
          {MODULES.map((m) => {
            const included = plan?.modules.includes(m) ?? false;
            return (
              <label key={m} className="flex items-center gap-2 text-sm">
                <input type="checkbox" disabled={included} checked={included || f.addons.includes(m)} onChange={(e) => setForm({ ...f, addons: e.target.checked ? [...f.addons, m] : f.addons.filter((x) => x !== m) })} />
                {t(`module.${m}` as MessageKey)}{included && <span className="text-xs text-slate-600"> ({t("bill.included")})</span>}
              </label>
            );
          })}
        </div>
        <div className="mt-3"><Button onClick={() => void act(() => api(`${base}/subscription/change`, { body: { ...f, addons: f.addons.filter((a) => !plan?.modules.includes(a as never)) } }))}>{t("pb.apply")}</Button></div>
      </Card>
      <Card title={t("bill.invoices")}>
        {d.data.invoices.length ? <InvoiceTable invoices={d.data.invoices} actions={(i) => i.status === "open" ? (
          <div className="flex flex-wrap gap-1">
            <Button disabled={!reference} onClick={() => void act(() => api(`${base}/invoices/${i.id}/payment`, { body: { reference } }), t("pb.appliedMsg"))}>{t("pb.recordPayment")}</Button>
            <Button variant="ghost" disabled={reason.length < 3} onClick={() => void act(() => api(`${base}/invoices/${i.id}/void`, { body: { reason } }), t("pb.appliedMsg"))}>{t("pb.void")}</Button>
          </div>) : i.status === "illustrative" ? <Button variant="ghost" disabled={reason.length < 3} onClick={() => void act(() => api(`${base}/invoices/${i.id}/void`, { body: { reason } }), t("pb.appliedMsg"))}>{t("pb.void")}</Button> : null} /> : <Empty />}
      </Card>
      <Card title={t("pb.history")}>
        <ul className="text-sm">
          {d.data.events.map((e, i) => <li key={i} className="border-b border-slate-100 py-1"><span className="text-slate-600">{fmt.dateTime(e.at)}</span> · <strong>{e.type}</strong>{e.actorName ? ` · ${e.actorName}` : ""} <span className="text-xs text-slate-600">{JSON.stringify(e.data)}</span></li>)}
        </ul>
      </Card>
    </section>
  );
}
