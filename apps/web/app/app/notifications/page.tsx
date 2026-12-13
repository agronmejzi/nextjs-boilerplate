"use client";

import { useState } from "react";
import {
  CHANNELS, renderTemplate, URGENCIES,
  type DeliveryLogRow, type DeliverySummary, type MessageKey, type NotificationRuleView, type NotificationTemplateView,
} from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";

type Tab = "rules" | "templates" | "log" | "failed";

const STATUS_TONE = { queued: "slate", sent: "blue", delivered: "green", read: "green", failed: "red", suppressed: "amber" } as const;

export default function NotificationCenterPage() {
  const { t } = useSession();
  const [tab, setTab] = useState<Tab>("rules");
  const summary = useApi<DeliverySummary>("/v1/notifications/summary");
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("inbox.explain")}>{t("nav.notifyCenter")}</PageTitle>
      <SummaryCard summary={summary.data} />
      <div role="tablist" className="flex flex-wrap gap-2">
        {(["rules", "templates", "log", "failed"] as const).map((k) => (
          <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{t(`nc.${k}` as MessageKey)}</Button>
        ))}
      </div>
      {tab === "rules" && <Rules />}
      {tab === "templates" && <Templates />}
      {tab === "log" && <Log failedOnly={false} onChange={summary.reload} />}
      {tab === "failed" && <Log failedOnly onChange={summary.reload} />}
    </div>
  );
}

function SummaryCard({ summary }: { summary: DeliverySummary | null }) {
  const { t } = useSession();
  if (!summary) return null;
  const byChannel = CHANNELS.map((c) => {
    const rows = summary.byChannel.filter((r) => r.channel === c);
    return { channel: c, total: rows.reduce((s, r) => s + r.count, 0), cost: rows.reduce((s, r) => s + r.costCents, 0), failed: rows.find((r) => r.status === "failed")?.count ?? 0 };
  });
  return (
    <Card title={t("nc.summary")}>
      <div className="grid gap-3 sm:grid-cols-5">
        {byChannel.map((c) => (
          <div key={c.channel} className="rounded border border-slate-200 p-3 text-sm">
            <div className="text-slate-600">{t(`channel.${c.channel}` as MessageKey)}</div>
            <div className="text-xl font-semibold">{c.total}</div>
            {c.failed > 0 && <div className="text-xs text-red-800">{t("nstatus.failed")}: {c.failed}</div>}
          </div>
        ))}
        <div className="rounded border border-slate-200 p-3 text-sm">
          <div className="text-slate-600">{t("nc.cost")}</div>
          <div className="text-xl font-semibold"><Money cents={summary.totalCostCents} /></div>
          <div className="text-xs text-slate-600">{t("nc.costNote")}</div>
        </div>
      </div>
      {summary.failedOpen > 0 && <p className="mt-3 text-sm font-medium text-red-800">{t("nc.failedOpen")}: {summary.failedOpen}</p>}
    </Card>
  );
}

function Rules() {
  const { t, can } = useSession();
  const rules = useApi<NotificationRuleView[]>("/v1/notification-rules");
  const [error, setError] = useState<string | null>(null);
  // Changes show at once and are replaced by the server's answer (or rolled back on error).
  const [local, setLocal] = useState<Record<string, NotificationRuleView>>({});
  const canEdit = can("notifications.manage");
  const save = async (r: NotificationRuleView, patch: Partial<NotificationRuleView>) => {
    setError(null);
    const next = { ...r, ...patch };
    setLocal((l) => ({ ...l, [r.eventType]: next }));
    try {
      const saved = await api<NotificationRuleView>("/v1/notification-rules", { body: { eventType: next.eventType, channels: next.channels, urgency: next.urgency, enabled: next.enabled, escalateAfterMinutes: next.escalateAfterMinutes } });
      setLocal((l) => ({ ...l, [r.eventType]: saved }));
    } catch (e) {
      setLocal((l) => { const { [r.eventType]: _drop, ...rest } = l; return rest; });
      setError((e as Error).message);
    }
  };
  if (rules.loading && !rules.data) return <Loading />;
  if (rules.error) return <ErrorBox message={rules.error} onRetry={rules.reload} />;
  return (
    <Card>
      {error && <div className="mb-3"><ErrorBox message={error} /></div>}
      <Table head={[t("nc.event"), t("nc.audience"), t("nc.enabled"), ...CHANNELS.map((c) => t(`channel.${c}` as MessageKey)), t("nc.urgency"), t("nc.escalate")]}>
        {rules.data?.map((base) => local[base.eventType] ?? base).map((r) => (
          <tr key={r.eventType} className="border-t border-slate-100">
            <td className="px-2 py-2">
              <div className="font-medium">{t(`event.${r.eventType}` as MessageKey)}</div>
              <div className="flex gap-1">
                {!r.emitted && <Badge>{t("nc.notEmitted")}</Badge>}
                {r.customized && <Badge tone="blue">{t("nc.customized")}</Badge>}
              </div>
            </td>
            <td className="px-2 py-2">{t(`nc.audience.${r.audience}` as MessageKey)}</td>
            <td className="px-2 py-2">
              <input type="checkbox" aria-label={`${t("nc.enabled")} ${r.eventType}`} disabled={!canEdit} checked={r.enabled} onChange={(e) => void save(r, { enabled: e.target.checked })} />
            </td>
            {CHANNELS.map((c) => (
              <td key={c} className="px-2 py-2">
                <input
                  type="checkbox"
                  aria-label={`${r.eventType} ${c}`}
                  disabled={!canEdit || c === "in_app" || (c === "sms" && r.audience !== "guardians")}
                  checked={r.channels.includes(c)}
                  onChange={(e) => void save(r, { channels: e.target.checked ? [...r.channels, c] : r.channels.filter((x) => x !== c) })}
                />
              </td>
            ))}
            <td className="px-2 py-2">
              <Select aria-label={`${t("nc.urgency")} ${r.eventType}`} disabled={!canEdit} value={r.urgency} onChange={(e) => void save(r, { urgency: e.target.value as NotificationRuleView["urgency"] })}>
                {URGENCIES.map((u) => <option key={u} value={u}>{t(`urgency.${u}` as MessageKey)}</option>)}
              </Select>
            </td>
            <td className="px-2 py-2">
              {r.audience === "guardians" ? (
                <Select aria-label={`${t("nc.escalate")} ${r.eventType}`} disabled={!canEdit} value={String(r.escalateAfterMinutes ?? "")}
                  onChange={(e) => void save(r, { escalateAfterMinutes: e.target.value ? Number(e.target.value) : null })}>
                  <option value="">–</option>
                  {[15, 30, 60, 120, 240].map((m) => <option key={m} value={m}>{m}</option>)}
                </Select>
              ) : "–"}
            </td>
          </tr>
        ))}
      </Table>
    </Card>
  );
}

const SAMPLE: Record<string, string> = {
  child: "Elira", group: "Python Fillestar A", room: "Salla 1", time: "08.01 17:00", teacher: "Arben Krasniqi",
  amount: "100,00 €", reason: "Festë zyrtare", title: "Dita e hapur", campus: "Prishtinë", event: "attendance_absent", minutes: "60",
};

function Templates() {
  const { t, can } = useSession();
  const list = useApi<NotificationTemplateView[]>("/v1/notification-templates");
  const [sel, setSel] = useState("attendance_absent|sq");
  const [draft, setDraft] = useState<{ subject: string; body: string; whatsappTemplate: string } | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (list.loading && !list.data) return <Loading />;
  if (list.error) return <ErrorBox message={list.error} onRetry={list.reload} />;
  const current = list.data?.find((x) => `${x.eventType}|${x.locale}` === sel);
  if (!current) return null;
  const d = draft ?? { subject: current.subject, body: current.body, whatsappTemplate: current.whatsappTemplate ?? "" };
  const [eventType, locale] = sel.split("|");
  const run = async (fn: () => Promise<unknown>) => {
    setError(null); setMsg(null);
    try { await fn(); setDraft(null); list.reload(); setMsg(t("nc.saved")); } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <div className="flex flex-col gap-3">
          <Field label={t("nc.event")}>
            <Select value={sel} onChange={(e) => { setSel(e.target.value); setDraft(null); setMsg(null); }}>
              {list.data?.map((x) => (
                <option key={`${x.eventType}|${x.locale}`} value={`${x.eventType}|${x.locale}`}>
                  {t(`event.${x.eventType}` as MessageKey)} · {x.locale.toUpperCase()}{x.customized ? ` · ${t("nc.customized")} v${x.version}` : ""}
                </option>
              ))}
            </Select>
          </Field>
          <p className="text-xs text-slate-600">{t("nc.placeholders")}: {current.placeholders.map((p) => `{${p}}`).join(" ")}</p>
          <Field label={t("nc.subject")}><Input value={d.subject} disabled={!can("notifications.manage")} onChange={(e) => setDraft({ ...d, subject: e.target.value })} /></Field>
          <Field label={t("nc.body")}>
            <textarea className="min-h-28 rounded-md border border-slate-300 px-3 py-2 text-sm" value={d.body} disabled={!can("notifications.manage")} onChange={(e) => setDraft({ ...d, body: e.target.value })} />
          </Field>
          <Field label={t("nc.whatsappTemplate")}><Input value={d.whatsappTemplate} disabled={!can("notifications.manage")} onChange={(e) => setDraft({ ...d, whatsappTemplate: e.target.value })} /></Field>
          {error && <ErrorBox message={error} />}
          {msg && <p role="status" className="text-sm text-green-800">✓ {msg}</p>}
          {can("notifications.manage") && (
            <div className="flex gap-2">
              <Button onClick={() => void run(() => api("/v1/notification-templates", { body: { eventType, locale, subject: d.subject, body: d.body, whatsappTemplate: d.whatsappTemplate || undefined } }))}>{t("common.save")}</Button>
              {current.customized && <Button variant="secondary" onClick={() => void run(() => api("/v1/notification-templates/reset", { body: { eventType, locale } }))}>{t("nc.reset")}</Button>}
            </div>
          )}
        </div>
      </Card>
      <Card title={t("import.preview")}>
        <div className="rounded-md bg-slate-50 p-3 text-sm">
          <div className="font-semibold">{renderTemplate(d.subject, SAMPLE)}</div>
          <p className="mt-1">{renderTemplate(d.body, SAMPLE)}</p>
        </div>
      </Card>
    </div>
  );
}

function Log({ failedOnly, onChange }: { failedOnly: boolean; onChange: () => void }) {
  const { t, can } = useSession();
  const fmt = useFormat();
  const [channel, setChannel] = useState("");
  const [status, setStatus] = useState("");
  const q = new URLSearchParams({ ...(failedOnly ? { status: "failed" } : status ? { status } : {}), ...(channel ? { channel } : {}) }).toString();
  const list = useApi<DeliveryLogRow[]>(`/v1/notifications/log${q ? `?${q}` : ""}`);
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setError(null);
    try { await fn(); setCorrecting(null); setText(""); list.reload(); onChange(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <Card>
      <div className="mb-3 flex flex-wrap gap-2">
        <Select aria-label={t("nc.channels")} value={channel} onChange={(e) => setChannel(e.target.value)}>
          <option value="">{t("nc.channels")}: –</option>
          {CHANNELS.map((c) => <option key={c} value={c}>{t(`channel.${c}` as MessageKey)}</option>)}
        </Select>
        {!failedOnly && (
          <Select aria-label={t("common.status")} value={status} onChange={(e) => setStatus(e.target.value)}>
            <option value="">{t("common.status")}: –</option>
            {Object.keys(STATUS_TONE).map((s) => <option key={s} value={s}>{t(`nstatus.${s}` as MessageKey)}</option>)}
          </Select>
        )}
        <Button variant="secondary" onClick={list.reload}>{t("common.retry")}</Button>
      </div>
      {error && <div className="mb-3"><ErrorBox message={error} /></div>}
      {list.loading && !list.data && <Loading />}
      {list.data && list.data.length === 0 && (failedOnly ? <Empty>{t("nc.noFailed")}</Empty> : <Empty />)}
      <ul className="flex flex-col gap-2">
        {list.data?.map((n) => (
          <li key={n.id} className="rounded-md border border-slate-200 p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={STATUS_TONE[n.status]}>{t(`nstatus.${n.status}` as MessageKey)}</Badge>
              <Badge>{t(`channel.${n.channel}` as MessageKey)}</Badge>
              {n.simulated && <Badge tone="purple">{t("common.simulated")}</Badge>}
              {n.correctionOf && <Badge tone="blue">{t("inbox.correction")}</Badge>}
              <span className="font-semibold">{n.subject}</span>
              <span className="ml-auto text-xs text-slate-600">{n.recipientName}{n.address ? ` · ${n.address}` : ""} · {fmt.dateTime(n.createdAt)}</span>
            </div>
            <p className="mt-1 text-slate-800">{n.body}</p>
            <div className="mt-1 text-xs text-slate-600">
              {t(`event.${n.eventType}` as MessageKey)} · {t("nc.attempts")}: {n.attempts}
              {n.suppressedReason ? ` · ${n.suppressedReason}` : ""}
              {n.lastError ? ` · ${n.lastError}` : ""}
            </div>
            {can("notifications.manage") && n.status !== "suppressed" && n.status !== "queued" && (
              <div className="mt-2 flex flex-wrap gap-2">
                {n.status === "failed" && <Button onClick={() => void run(() => api(`/v1/notifications/${n.id}/retry`, { body: {} }))}>{t("nc.retry")}</Button>}
                <Button variant="secondary" onClick={() => { setCorrecting(correcting === n.id ? null : n.id); setText(""); }}>{t("nc.correction")}</Button>
              </div>
            )}
            {correcting === n.id && (
              <div className="mt-2 flex flex-col gap-2">
                <Field label={t("nc.correctionText")}>
                  <textarea className="min-h-20 rounded-md border border-slate-300 px-3 py-2 text-sm" value={text} onChange={(e) => setText(e.target.value)} />
                </Field>
                <div><Button onClick={() => void run(() => api(`/v1/notifications/${n.id}/correction`, { body: { body: text } }))}>{t("nc.correction")}</Button></div>
              </div>
            )}
          </li>
        ))}
      </ul>
    </Card>
  );
}
