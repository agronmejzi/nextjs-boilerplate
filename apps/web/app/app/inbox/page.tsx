"use client";

import { useState } from "react";
import type { MessageKey, NotificationView } from "@edu/shared";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Loading, PageTitle, useFormat } from "@/components/ui";

export default function InboxPage() {
  const { t, can } = useSession();
  const fmt = useFormat();
  const [all, setAll] = useState(false);
  const list = useApi<NotificationView[]>(`/v1/notifications${all ? "?scope=all" : ""}`);
  return (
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
          {list.data?.map((n) => (
            <li key={n.id} className="rounded-md border border-slate-200 p-3 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={n.channel === "whatsapp" ? "green" : n.channel === "email" ? "blue" : "slate"}>{t(`channel.${n.channel}` as MessageKey)}</Badge>
                {n.simulated && n.channel !== "in_app" && <Badge tone="purple">{t("common.simulated")}</Badge>}
                {n.status === "suppressed" && <Badge tone="red">{t("inbox.suppressed")}: {n.suppressedReason}</Badge>}
                <span className="font-semibold">{n.subject}</span>
                <span className="ml-auto text-xs text-slate-600">{all ? `${n.recipientName} · ` : ""}{fmt.dateTime(n.createdAt)}</span>
              </div>
              <p className="mt-1 text-slate-800">{n.body}</p>
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
