"use client";

import { useState } from "react";
import type { ApprovalRow, MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Input, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";

export default function ApprovalsPage() {
  const { t } = useSession();
  const [status, setStatus] = useState("");
  const rows = useApi<ApprovalRow[]>(`/v1/approvals/teaching${status ? `?status=${status}` : ""}`);
  return (
    <div>
      <PageTitle>{t("approvals.title")}</PageTitle>
      <div className="mb-3">
        <Select aria-label={t("common.status")} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">—</option>
          {["pending", "needs_review", "approved", "rejected", "not_ready"].map((s) => <option key={s} value={s}>{t(`appr.${s}` as MessageKey)}</option>)}
        </Select>
      </div>
      <Card>
        {rows.loading && !rows.data && <Loading />}
        {rows.error && <ErrorBox message={rows.error} onRetry={rows.reload} />}
        {rows.data && rows.data.length === 0 && <Empty />}
        {rows.data && rows.data.length > 0 && (
          <Table head={[t("common.date"), t("approvals.teacher"), t("approvals.group"), t("approvals.planned"), t("approvals.actual"), t("approvals.break"), t("approvals.exceptions"), t("common.amount"), t("common.actions")]}>
            {rows.data.map((r) => <Row key={r.teachingSessionId} r={r} reload={rows.reload} />)}
          </Table>
        )}
      </Card>
    </div>
  );
}

function Row({ r, reload }: { r: ApprovalRow; reload: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  const tone = { pending: "blue", needs_review: "amber", approved: "green", rejected: "red", not_ready: "slate" } as const;
  const act = async (kind: "approve" | "reject") => {
    setError(null);
    try { await api(`/v1/approvals/teaching/${r.teachingSessionId}/${kind}`, { body: { note: note || undefined } }); reload(); }
    catch (e) { setError((e as Error).message); }
  };
  const open = r.approvalStatus === "pending" || r.approvalStatus === "needs_review";
  return (
    <tr className="align-top">
      <td className="px-2 py-2">{fmt.date(r.localDate)}<div className="text-xs text-slate-600 tabular-nums">{r.startedAt && fmt.time(r.startedAt)}–{r.endedAt ? fmt.time(r.endedAt) : "?"}</div></td>
      <td className="px-2 py-2">{r.teacherName}</td>
      <td className="px-2 py-2">{r.groupName}</td>
      <td className="px-2 py-2 tabular-nums">{r.plannedMinutes}</td>
      <td className="px-2 py-2 tabular-nums font-semibold">{r.payableMinutes ?? "—"}</td>
      <td className="px-2 py-2 tabular-nums">{r.pausedMinutes}</td>
      <td className="px-2 py-2"><div className="flex flex-wrap gap-1">{r.exceptions.map((x) => <Badge key={x} tone="amber">{t(`exc.${x}` as MessageKey)}</Badge>)}</div></td>
      <td className="px-2 py-2">{r.amountCents != null ? <Money cents={r.amountCents} /> : "—"}</td>
      <td className="px-2 py-2">
        <Badge tone={tone[r.approvalStatus]}>{t(`appr.${r.approvalStatus}` as MessageKey)}</Badge>
        {open && (
          <div className="mt-2 flex flex-col gap-1">
            <Input aria-label={t("approvals.note")} placeholder={t("approvals.note")} value={note} onChange={(e) => setNote(e.target.value)} />
            {r.approvalStatus === "needs_review" && <span className="text-xs text-amber-900">{t("approvals.noteRequired")}</span>}
            <div className="flex gap-1">
              <Button onClick={() => void act("approve")}>{t("approvals.approve")}</Button>
              <Button variant="secondary" onClick={() => void act("reject")}>{t("approvals.reject")}</Button>
            </div>
            {error && <ErrorBox message={error} />}
          </div>
        )}
      </td>
    </tr>
  );
}
