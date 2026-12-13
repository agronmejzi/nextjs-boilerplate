"use client";

import Link from "next/link";
import { useState } from "react";
import { download } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Button, Card, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";

interface MoneyBlock { billedCents: number; earnedCents: number; collectedCents: number; costCents: number; profitCents: number; marginBasisPoints: number | null }
interface Row {
  campusId?: string; campusName?: string; groups: number; capacity: number; activeEnrollments: number; students: number; newEnrollments: number; withdrawals: number;
  utilizationBasisPoints: number | null; attendance: { rateBasisPoints: number | null }; classesHeld: number; classesCancelled: number; money: MoneyBlock | null;
  links?: { students: string; schedule: string; finance: string; profitability: string }; sharedStudents?: number;
}
interface Analytics {
  period: { from: string; to: string }; currency: string | null; financeVisible: boolean; branches: Row[]; total: Row & { sharedStudents: number };
  trends: { campusId: string; campusName: string; points: { month: string; newEnrollments: number; attendanceRateBasisPoints: number | null; collectedCents: number | null }[] }[];
  unallocatedOverheadCents: number | null; otherCurrencyInvoices: number | null;
}

const pct = (bp: number | null) => (bp == null ? "—" : `${(bp / 100).toFixed(1).replace(".0", "")}%`);
function Meter({ bp }: { bp: number | null }) {
  const v = bp == null ? 0 : Math.min(100, bp / 100);
  return (
    <div className="flex items-center gap-2">
      <div className="h-1.5 w-16 rounded bg-slate-200"><div className="h-1.5 rounded bg-blue-600" style={{ width: `${v}%` }} /></div>
      <span className="tabular-nums">{pct(bp)}</span>
    </div>
  );
}

/** Requirement 48: compare branches with filters, drill-down links and exports. */
export default function AnalyticsPage() {
  const { t } = useSession();
  const f = useFormat();
  const now = new Date();
  const ym = (d: Date) => d.toISOString().slice(0, 7);
  const [from, setFrom] = useState(ym(new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 2, 1))));
  const [to, setTo] = useState(ym(now));
  const [campusId, setCampusId] = useState("");
  const [programId, setProgramId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const catalog = useApi<{ campuses: { id: string; name: string }[]; programs: { id: string; name: string }[] }>("/v1/catalog");
  const qs = new URLSearchParams({ from, to, ...(campusId ? { campusId } : {}), ...(programId ? { programId } : {}) }).toString();
  const a = useApi<Analytics>(`/v1/analytics/branches?${qs}`);
  const d = a.data;
  const rows: { label: string; r: Row; total?: boolean }[] = d ? [...d.branches.map((b) => ({ label: b.campusName!, r: b })), ...(d.branches.length > 1 ? [{ label: t("an.total"), r: d.total, total: true }] : [])] : [];
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("an.sub")}>{t("an.title")}</PageTitle>
      <Card>
        <div className="flex flex-wrap items-end gap-3">
          <Field label={t("an.from")}><Input type="month" value={from} onChange={(e) => setFrom(e.target.value)} /></Field>
          <Field label={t("an.to")}><Input type="month" value={to} onChange={(e) => setTo(e.target.value)} /></Field>
          <Field label={t("qa.fb.campus")}><Select value={campusId} onChange={(e) => setCampusId(e.target.value)}><option value="">{t("an.allCampuses")}</option>{catalog.data?.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label={t("an.program")}><Select value={programId} onChange={(e) => setProgramId(e.target.value)}><option value="">{t("an.allPrograms")}</option>{catalog.data?.programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Button variant="secondary" onClick={() => void download(`/v1/analytics/branches.xlsx?${qs}`, `branches-${from}-${to}.xlsx`).catch((e: Error) => setError(e.message))}>{t("an.excel")}</Button>
          <Button variant="secondary" onClick={() => void download(`/v1/analytics/branches.csv?${qs}`, `branches-${from}-${to}.csv`).catch((e: Error) => setError(e.message))}>CSV</Button>
        </div>
      </Card>
      {(error || a.error) && <ErrorBox message={error ?? a.error ?? ""} />}
      {!d ? <Loading /> : (
        <>
          <Card title={`${t("an.operations")} · ${f.date(d.period.from)} – ${f.date(d.period.to)}`}>
            <Table head={[t("qa.fb.campus"), t("an.groups"), t("an.capacity"), t("an.active"), t("an.students"), t("an.utilization"), t("an.new"), t("an.withdrawals"), t("an.attendance"), t("an.held"), t("an.cancelled")]}>
              {rows.map(({ label, r, total }) => (
                <tr key={label} className={total ? "bg-slate-50 font-semibold" : ""}>
                  <td className="px-2 py-1.5">{r.links ? <Link className="text-blue-800 hover:underline" href={r.links.students}>{label}</Link> : label}</td>
                  <td className="px-2 py-1.5">{r.groups}</td>
                  <td className="px-2 py-1.5">{r.capacity}</td>
                  <td className="px-2 py-1.5">{r.activeEnrollments}</td>
                  <td className="px-2 py-1.5">{r.students}{total && d.total.sharedStudents > 0 && <div className="text-xs font-normal text-slate-600">{d.total.sharedStudents} {t("an.shared")}</div>}</td>
                  <td className="px-2 py-1.5"><Meter bp={r.utilizationBasisPoints} /></td>
                  <td className="px-2 py-1.5">{r.newEnrollments}</td>
                  <td className="px-2 py-1.5">{r.withdrawals}</td>
                  <td className="px-2 py-1.5"><Meter bp={r.attendance.rateBasisPoints} /></td>
                  <td className="px-2 py-1.5">{r.links ? <Link className="hover:underline" href={r.links.schedule}>{r.classesHeld}</Link> : r.classesHeld}</td>
                  <td className="px-2 py-1.5">{r.classesCancelled}</td>
                </tr>
              ))}
            </Table>
          </Card>
          {d.financeVisible ? (
            <Card title={`${t("an.money")} (${d.currency})`}>
              <Table head={[t("qa.fb.campus"), t("an.billed"), t("an.earned"), t("an.collected"), t("an.costs"), t("an.profit"), t("an.margin")]}>
                {rows.map(({ label, r, total }) => r.money && (
                  <tr key={label} className={total ? "bg-slate-50 font-semibold" : ""}>
                    <td className="px-2 py-1.5">{r.links ? <Link className="text-blue-800 hover:underline" href={r.links.profitability}>{label}</Link> : t("nc.total")}</td>
                    <td className="px-2 py-1.5"><Money cents={r.money.billedCents} currency={d.currency ?? "EUR"} /></td>
                    <td className="px-2 py-1.5"><Money cents={r.money.earnedCents} currency={d.currency ?? "EUR"} /></td>
                    <td className="px-2 py-1.5">{r.links ? <Link className="hover:underline" href={r.links.finance}><Money cents={r.money.collectedCents} currency={d.currency ?? "EUR"} /></Link> : <Money cents={r.money.collectedCents} currency={d.currency ?? "EUR"} />}</td>
                    <td className="px-2 py-1.5"><Money cents={r.money.costCents} currency={d.currency ?? "EUR"} /></td>
                    <td className={`px-2 py-1.5 ${r.money.profitCents < 0 ? "text-red-800" : "text-green-800"}`}><Money cents={r.money.profitCents} currency={d.currency ?? "EUR"} /></td>
                    <td className="px-2 py-1.5">{pct(r.money.marginBasisPoints)}</td>
                  </tr>
                ))}
              </Table>
              <p className="mt-2 text-xs text-slate-600">{t("an.moneyNote")}
                {!!d.unallocatedOverheadCents && <> {t("an.unallocated")}: <Money cents={d.unallocatedOverheadCents} currency={d.currency ?? "EUR"} />.</>}
                {!!d.otherCurrencyInvoices && <> {t("an.otherCurrency")}: {d.otherCurrencyInvoices}.</>}</p>
            </Card>
          ) : <p className="text-sm text-slate-600">{t("an.noFinance")}</p>}
          <Card title={t("an.trends")}>
            <Table head={[t("qa.fb.campus"), ...(d.trends[0]?.points.map((p) => f.shortMonth(p.month)) ?? [])]}>
              {d.trends.flatMap((tr) => [
                <tr key={`${tr.campusId}-n`}><td className="px-2 py-1 font-medium">{tr.campusName}<div className="text-xs font-normal text-slate-600">{t("an.new")}</div></td>{tr.points.map((p) => <td key={p.month} className="px-2 py-1">{p.newEnrollments}</td>)}</tr>,
                <tr key={`${tr.campusId}-a`}><td className="px-2 py-1 text-xs text-slate-600">{t("an.attendance")}</td>{tr.points.map((p) => <td key={p.month} className="px-2 py-1">{pct(p.attendanceRateBasisPoints)}</td>)}</tr>,
                ...(d.financeVisible ? [<tr key={`${tr.campusId}-c`}><td className="px-2 py-1 text-xs text-slate-600">{t("an.collected")}</td>{tr.points.map((p) => <td key={p.month} className="px-2 py-1"><Money cents={p.collectedCents ?? 0} currency={d.currency ?? "EUR"} /></td>)}</tr>] : []),
              ])}
            </Table>
          </Card>
        </>
      )}
    </div>
  );
}
