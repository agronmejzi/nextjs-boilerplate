"use client";

import { useState } from "react";
import Link from "next/link";
import type { ExceptionRow, MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Input, Loading, PageTitle, Select, useFormat } from "@/components/ui";

const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date());

/** Requirement 23: classes with exceptions and classes never started, with the teacher's explanations. */
export default function ExceptionsPage() {
  const { t } = useSession();
  const [to, setTo] = useState(today);
  const [from, setFrom] = useState(() => `${today().slice(0, 7)}-01`);
  const [onlyOpen, setOnlyOpen] = useState(true);
  const rows = useApi<ExceptionRow[]>(`/v1/exceptions?from=${from}&to=${to}${onlyOpen ? "&open=1" : ""}`);
  return (
    <div>
      <PageTitle sub={t("excp.sub")}>{t("excp.title")}</PageTitle>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <Input type="date" aria-label={t("excp.from")} value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input type="date" aria-label={t("excp.to")} value={to} onChange={(e) => setTo(e.target.value)} />
        <label className="flex items-center gap-2"><input type="checkbox" checked={onlyOpen} onChange={(e) => setOnlyOpen(e.target.checked)} /> {t("excp.onlyOpen")}</label>
      </div>
      {rows.loading && !rows.data && <Loading />}
      {rows.error && <ErrorBox message={rows.error} onRetry={rows.reload} />}
      {rows.data && rows.data.length === 0 && <Card><Empty>{t("excp.none")}</Empty></Card>}
      <div className="flex flex-col gap-3">
        {rows.data?.map((r) => <ExceptionCard key={r.occurrenceId} row={r} onChange={rows.reload} />)}
      </div>
    </div>
  );
}

function ExceptionCard({ row, onChange }: { row: ExceptionRow; onChange: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const [outcome, setOutcome] = useState("not_taught");
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function review() {
    setError(null);
    try { await api(`/v1/occurrences/${row.occurrenceId}/missed-review`, { body: { outcome, note } }); onChange(); }
    catch (e) { setError((e as Error).message); }
  }
  const stateTone = row.state === "missed" ? "red" : row.state === "ended" ? "blue" : "amber";
  return (
    <Card
      title={<span>{row.groupName} <span className="font-normal text-slate-600">· {row.teacherName}</span></span>}
      actions={<Badge tone={stateTone}>{t(`excp.state.${row.state}` as MessageKey)}</Badge>}
    >
      <p className="text-sm text-slate-700 tabular-nums">{fmt.date(row.localDate)} · {fmt.time(row.startsAt)}–{fmt.time(row.endsAt)}</p>
      <div className="mt-2 flex flex-wrap gap-1">{row.exceptions.map((x) => <Badge key={x} tone="amber">{t(`exc.${x}` as MessageKey)}</Badge>)}</div>
      {row.manualReason && <p className="mt-2 text-sm"><span className="font-medium">{t("excp.manualReason")}:</span> {row.manualReason}</p>}
      <div className="mt-3">
        <h3 className="text-sm font-semibold">{t("excp.explanations")}</h3>
        {row.explanations.length === 0 ? <p className="text-sm text-slate-600">{t("excp.noExplanation")}</p> : (
          <ul className="mt-1 flex flex-col gap-1 text-sm">
            {row.explanations.map((e, i) => <li key={i} className="rounded bg-slate-50 p-2">“{e.body}” <span className="text-xs text-slate-600">· {e.authorName}, {fmt.dateTime(e.at)}</span></li>)}
          </ul>
        )}
      </div>
      {row.state === "missed" && (row.missedReview ? (
        <p className="mt-3 text-sm"><Badge tone="green">{t(`excp.outcome.${row.missedReview.outcome}` as MessageKey)}</Badge> {row.missedReview.note} <span className="text-xs text-slate-600">· {row.missedReview.reviewerName}</span></p>
      ) : (
        <div className="mt-3 flex flex-wrap items-end gap-2 border-t border-slate-200 pt-3">
          <Select aria-label={t("excp.outcome")} value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            {["not_taught", "excused", "makeup_planned", "taught_unrecorded"].map((o) => <option key={o} value={o}>{t(`excp.outcome.${o}` as MessageKey)}</option>)}
          </Select>
          <Input aria-label={t("excp.reviewNote")} placeholder={t("excp.reviewNote")} value={note} onChange={(e) => setNote(e.target.value)} className="min-w-64" />
          <Button disabled={note.trim().length < 3} onClick={() => void review()}>{t("excp.saveReview")}</Button>
          <p className="w-full text-xs text-slate-600">{t("excp.noPayHint")}</p>
        </div>
      ))}
      {row.teachingSessionId && row.state === "ended" && (
        <p className="mt-3 text-sm"><Link className="text-blue-800 underline" href="/app/approvals">{t("excp.toApprovals")}</Link></p>
      )}
      {error && <div className="mt-2"><ErrorBox message={error} /></div>}
    </Card>
  );
}
