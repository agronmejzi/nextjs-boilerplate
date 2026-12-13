"use client";

import { useState } from "react";
import type { MessageKey, SupportGrant } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Loading, PageTitle, Table, useFormat } from "@/components/ui";

export default function SupportPage() {
  const { t } = useSession();
  const fmt = useFormat();
  const list = useApi<SupportGrant[]>("/v1/support-requests");
  const [error, setError] = useState<string | null>(null);
  const act = async (id: string, kind: "approve" | "revoke") => {
    setError(null);
    try { await api(`/v1/support-requests/${id}/${kind}`, { body: {} }); list.reload(); } catch (e) { setError((e as Error).message); }
  };
  const tone = { pending: "amber", active: "green", revoked: "slate" } as const;
  return (
    <div>
      <PageTitle sub={t("support.explain")}>{t("support.title")}</PageTitle>
      {error && <ErrorBox message={error} />}
      <Card>
        {list.loading && !list.data && <Loading />}
        {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
        {list.data?.length === 0 && <Empty />}
        {list.data && list.data.length > 0 && (
          <Table head={[t("common.date"), "", t("platform.reason"), t("platform.minutes"), t("common.status"), t("common.actions")]}>
            {list.data.map((g) => (
              <tr key={g.id}>
                <td className="px-2 py-2">{fmt.dateTime(g.createdAt)}</td>
                <td className="px-2 py-2">{g.platformUserName}</td>
                <td className="px-2 py-2">{g.reason}</td>
                <td className="px-2 py-2 tabular-nums">{g.requestedMinutes}</td>
                <td className="px-2 py-2">
                  <Badge tone={tone[g.status]}>{t(`support.status.${g.status}` as MessageKey)}</Badge>
                  {g.status === "active" && g.expiresAt && <div className="text-xs text-slate-600">{t("support.expires")}: {fmt.dateTime(g.expiresAt)}</div>}
                </td>
                <td className="px-2 py-2 flex gap-1">
                  {g.status === "pending" && <Button onClick={() => void act(g.id, "approve")}>{t("support.approve")}</Button>}
                  {g.status !== "revoked" && <Button variant="secondary" onClick={() => void act(g.id, "revoke")}>{t("support.revoke")}</Button>}
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
    </div>
  );
}
