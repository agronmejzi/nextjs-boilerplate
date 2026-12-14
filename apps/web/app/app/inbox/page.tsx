"use client";

import { useState } from "react";
import type { MessageKey, NotificationView } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Loading, PageTitle, useFormat } from "@/components/ui";

const STATUS_TONE = { queued: "slate", sent: "blue", delivered: "green", read: "slate", failed: "red", suppressed: "amber" } as const;

export default function InboxPage() {
  const { t, can } = useSession();
  const fmt = useFormat();
  const [all, setAll] = useState(false);
  const list = useApi<NotificationView[]>(`/v1/notifications${all ? "?scope=all" : ""}`);
  const read = async (id: string) => { await api(`/v1/notifications/${id}/read`, { body: {} }).catch(() => undefined); list.reload(); };
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_320px]">
      <div>
        <PageTitle sub={t("inbox.explain")}>{t("inbox.title")}</PageTitle>
        <div className="mb-3 flex gap-2">
          {can("notifications.read_all") && (
            <>
              <Button variant={all ? "secondary" : "primary"} onClick={() => setAll(false)}>{t("inbox.mine")}</Button>
              <Button variant={all ? "primary" : "secondary"} onClick={() => setAll(true)}>{t("inbox.all")}</Button>
            </>
          )}
          <Button variant="secondary" onClick={list.reload}>{t("common.retry")}</Button>
        </div>
        <Card>
          {list.loading && !list.data && <Loading />}
          {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
          {list.data && list.data.length === 0 && <Empty />}
          <ul className="flex flex-col gap-2">
            {list.data?.map((n) => {
              const unread = !all && n.channel === "in_app" && n.status === "delivered";
              return (
                <li key={n.id} className={`rounded-md border p-3 text-sm ${unread ? "border-blue-300 bg-blue-50" : "border-line"}`}>
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge tone={n.channel === "whatsapp" ? "green" : n.channel === "email" ? "blue" : "slate"}>{t(`channel.${n.channel}` as MessageKey)}</Badge>
                    {n.simulated && n.channel !== "in_app" && <Badge tone="purple">{t("common.simulated")}</Badge>}
                    {n.urgency !== "normal" && <Badge tone="red">{t(`urgency.${n.urgency}` as MessageKey)}</Badge>}
                    {n.correctionOf && <Badge tone="blue">{t("inbox.correction")}</Badge>}
                    {all && <Badge tone={STATUS_TONE[n.status]}>{t(`nstatus.${n.status}` as MessageKey)}{n.suppressedReason ? `: ${n.suppressedReason}` : ""}</Badge>}
                    <span className="font-semibold">{n.subject}</span>
                    <span className="ml-auto text-xs text-slate-600">{all ? `${n.recipientName} · ` : ""}{fmt.dateTime(n.createdAt)}</span>
                  </div>
                  <p className="mt-1 text-slate-800">{fmt.inText(n.body)}</p>
                  {unread && <Button className="mt-2" variant="secondary" onClick={() => void read(n.id)}>{t("inbox.markRead")}</Button>}
                </li>
              );
            })}
          </ul>
        </Card>
      </div>
      <Preferences />
    </div>
  );
}

function Preferences() {
  const { t } = useSession();
  const prefs = useApi<{ inApp: boolean; email: boolean; whatsapp: boolean; sms: boolean }>("/v1/me/notification-preferences");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<Partial<Record<"email" | "whatsapp" | "sms", boolean>>>({});
  if (!prefs.data) return prefs.error ? <ErrorBox message={prefs.error} onRetry={prefs.reload} /> : null;
  // Show the new state at once; roll back if saving fails.
  const p = { ...prefs.data, ...pending };
  const toggle = async (k: "email" | "whatsapp" | "sms", v: boolean) => {
    setError(null);
    setPending({ ...pending, [k]: v });
    try { await api("/v1/me/notification-preferences", { body: { email: p.email, whatsapp: p.whatsapp, sms: p.sms, [k]: v } }); prefs.reload(); }
    catch (e) { setPending({}); setError((e as Error).message); }
  };
  return (
    <Card title={t("prefs.title")}>
      <p className="mb-3 text-sm text-slate-600">{t("prefs.explain")}</p>
      <div className="flex flex-col gap-2 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" checked disabled /> {t("channel.in_app")}</label>
        {(["email", "whatsapp", "sms"] as const).map((k) => (
          <label key={k} className="flex items-center gap-2">
            <input type="checkbox" checked={p[k]} onChange={(e) => void toggle(k, e.target.checked)} /> {t(`prefs.${k}` as MessageKey)}
          </label>
        ))}
      </div>
      {error && <div className="mt-3"><ErrorBox message={error} /></div>}
    </Card>
  );
}
