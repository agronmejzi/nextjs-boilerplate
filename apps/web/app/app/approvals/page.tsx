"use client";

import { useState } from "react";
import type { ApprovalRow, MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Input, Loading, Money, PageTitle, Select, Table, useFormat, MonthInput } from "@/components/ui";

interface Catalog { teachers: { id: string; displayName: string }[]; groups: { id: string; name: string }[] }
interface BulkResult { approved: number; skipped: number; results: { teachingSessionId: string; ok: boolean; code?: string; message?: string }[] }

export default function ApprovalsPage() {
  const { t } = useSession();
  const [status, setStatus] = useState("");
  const [teacherId, setTeacherId] = useState("");
  const [groupId, setGroupId] = useState("");
  const [month, setMonth] = useState("");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulk, setBulk] = useState<BulkResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const catalog = useApi<Catalog>("/v1/catalog");
  const qs = new URLSearchParams(Object.entries({ status, teacherId, groupId, month }).filter(([, v]) => v)).toString();
  const rows = useApi<ApprovalRow[]>(`/v1/approvals/teaching${qs ? `?${qs}` : ""}`);
  const open = (rows.data ?? []).filter((r) => r.approvalStatus === "pending" || r.approvalStatus === "needs_review");
  const toggle = (id: string) => setSelected((s) => { const n = new Set(s); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const allSelected = open.length > 0 && open.every((r) => selected.has(r.teachingSessionId));
  const approveSelected = async () => {
    setError(null); setBulk(null);
    try {
      setBulk(await api<BulkResult>("/v1/approvals/teaching/bulk-approve", { body: { sessionIds: [...selected] } }));
      setSelected(new Set());
      rows.reload();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <div>
      <PageTitle sub={t("approvals.sub")}>{t("approvals.title")}</PageTitle>
      <div className="mb-3 flex flex-wrap items-end gap-2">
        <Select aria-label={t("common.status")} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t("approvals.allStatuses")}</option>
          {["pending", "needs_review", "approved", "rejected", "not_ready"].map((s) => <option key={s} value={s}>{t(`appr.${s}` as MessageKey)}</option>)}
        </Select>
        <Select aria-label={t("approvals.teacher")} value={teacherId} onChange={(e) => setTeacherId(e.target.value)}>
          <option value="">{t("approvals.allTeachers")}</option>
          {catalog.data?.teachers.map((x) => <option key={x.id} value={x.id}>{x.displayName}</option>)}
        </Select>
        <Select aria-label={t("approvals.group")} value={groupId} onChange={(e) => setGroupId(e.target.value)}>
          <option value="">{t("approvals.allGroups")}</option>
          {catalog.data?.groups.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}
        </Select>
        <MonthInput aria-label={t("payroll.month")} value={month} onChange={(e) => setMonth(e.target.value)} />
      </div>
      {open.length > 0 && (
        <div className="mb-3 flex flex-wrap items-center gap-3 rounded-[10px] border border-line bg-white p-3 text-sm">
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={allSelected} onChange={() => setSelected(allSelected ? new Set() : new Set(open.map((r) => r.teachingSessionId)))} />
            {t("approvals.selectAll")} ({open.length})
          </label>
          <Button disabled={selected.size === 0} onClick={() => void approveSelected()}>{t("approvals.bulkApprove")} ({selected.size})</Button>
          <span className="text-xs text-slate-600">{t("approvals.bulkHint")}</span>
        </div>
      )}
      {error && <ErrorBox message={error} />}
      {bulk && (
        <div role="status" className="mb-3 rounded-[10px] border border-green-200 bg-green-50 p-3 text-sm text-green-900">
          {t("approvals.bulkDone").replace("{approved}", String(bulk.approved)).replace("{skipped}", String(bulk.skipped))}
          {bulk.results.filter((r) => !r.ok).length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-amber-900">
              {bulk.results.filter((r) => !r.ok).map((r) => <li key={r.teachingSessionId}>{r.message}</li>)}
            </ul>
          )}
        </div>
      )}
      <Card>
        {rows.loading && !rows.data && <Loading />}
        {rows.error && <ErrorBox message={rows.error} onRetry={rows.reload} />}
        {rows.data && rows.data.length === 0 && <Empty />}
        {rows.data && rows.data.length > 0 && (
          <Table head={["", t("common.date"), t("approvals.teacher"), t("approvals.group"), t("approvals.planned"), t("approvals.actual"), t("approvals.break"), t("approvals.exceptions"), t("common.amount"), t("common.actions")]}>
            {rows.data.map((r) => <Row key={r.teachingSessionId} r={r} reload={rows.reload} checked={selected.has(r.teachingSessionId)} onToggle={() => toggle(r.teachingSessionId)} />)}
          </Table>
        )}
      </Card>
    </div>
  );
}

function Row({ r, reload, checked, onToggle }: { r: ApprovalRow; reload: () => void; checked: boolean; onToggle: () => void }) {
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
      <td className="px-2 py-2">{open && <input type="checkbox" aria-label={`${t("approvals.select")} ${r.teacherName} ${r.localDate}`} checked={checked} onChange={onToggle} />}</td>
      <td className="px-2 py-2 whitespace-nowrap">{fmt.date(r.localDate)}<div className="text-xs text-slate-600 tabular-nums">{r.startedAt && fmt.time(r.startedAt)}–{r.endedAt ? fmt.time(r.endedAt) : "?"}</div></td>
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
