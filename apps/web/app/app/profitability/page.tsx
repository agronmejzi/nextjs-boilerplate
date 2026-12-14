"use client";

import { useState, type FormEvent } from "react";
import type { CourseProfitRow } from "@edu/shared";
import { api, download } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, DateInput, MonthInput } from "@/components/ui";

interface Totals {
  students: number; billedCents: number; earnedCents: number; collectedCents: number; receivableCents: number;
  teachingCents: number; roomCents: number; materialCents: number; overheadCents: number; totalCostCents: number;
  estimatedProfitCents: number; marginBasisPoints: number | null;
}
interface Report {
  basis: "accrual"; period: { from: string; to: string }; currency: string;
  groups: CourseProfitRow[]; campuses: (Totals & { campusId: string; campusName: string; groups: number })[]; totals: Totals;
  unallocatedOverheadCents: number; unlinkedBilledCents: number; unlinkedInvoices: number; otherCurrencyInvoices: number;
}
interface Costs {
  groupCosts: { id: string; groupName: string; kind: string; amountCents: number; incurredOn: string; note: string; createdBy: string }[];
  overheads: { id: string; month: string; campusName: string | null; amountCents: number; note: string; createdBy: string }[];
  rooms: { id: string; name: string; campusName: string; hourlyCostCents: number }[];
}

const thisMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date()).slice(0, 7);
const toCents = (v: string) => Math.round(Number(v.replace(",", ".")) * 100);

/** Requirement 24: billed, earned and collected income against teaching, room, material and overhead costs. */
export default function ProfitabilityPage() {
  const { t, can } = useSession();
  const [from, setFrom] = useState(thisMonth);
  const [to, setTo] = useState(thisMonth);
  const report = useApi<Report>(`/v1/profitability?from=${from}&to=${to}`);
  const costs = useApi<Costs>(`/v1/profitability/costs?from=${from}&to=${to}`);
  const reload = () => { report.reload(); costs.reload(); };
  const r = report.data;
  const [exportError, setExportError] = useState<string | null>(null);
  const cur = r?.currency ?? "EUR";
  const margin = (bp: number | null) => (bp == null ? <span title={t("prof.marginUndefinedHint")}>{t("prof.undefined")}</span> : `${(bp / 100).toFixed(1)}%`);
  return (
    <div>
      <PageTitle sub={t("prof.sub")}>{t("prof.title")}</PageTitle>
      <div className="mb-3 flex flex-wrap items-center gap-2 text-sm">
        <MonthInput aria-label={t("excp.from")} value={from} onChange={(e) => setFrom(e.target.value)} />
        <MonthInput aria-label={t("excp.to")} value={to} onChange={(e) => setTo(e.target.value)} />
        <Badge tone="blue">{t("prof.basis")}</Badge>
        <Button variant="secondary" onClick={() => void download(`/v1/profitability.xlsx?from=${from}&to=${to}`, `profitability-${from}-${to}.xlsx`).catch((e: Error) => setExportError(e.message))}>{t("an.excel")}</Button>
        <Button variant="secondary" onClick={() => void download(`/v1/profitability.csv?from=${from}&to=${to}`, `profitability-${from}-${to}.csv`).catch((e: Error) => setExportError(e.message))}>CSV</Button>
      </div>
      {exportError && <ErrorBox message={exportError} />}
      {report.loading && !r && <Loading />}
      {report.error && <ErrorBox message={report.error} onRetry={reload} />}
      {r && (
        <div className="flex flex-col gap-4">
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {([
              ["prof.billed", r.totals.billedCents], ["prof.earned", r.totals.earnedCents], ["prof.collected", r.totals.collectedCents],
              ["prof.totalCost", r.totals.totalCostCents], ["prof.profit", r.totals.estimatedProfitCents],
            ] as const).map(([k, v]) => (
              <div key={k} className="rounded-lg border border-line bg-white p-3">
                <div className="text-xs text-slate-600">{t(k)}</div>
                <div className={`text-lg font-semibold ${k === "prof.profit" && v < 0 ? "text-red-800" : ""}`}><Money cents={v} currency={cur} /></div>
                {k === "prof.profit" && <div className="text-xs text-slate-600">{t("prof.margin")}: {margin(r.totals.marginBasisPoints)}</div>}
              </div>
            ))}
          </div>

          <Card title={t("prof.byCourse")}>
            <Table head={[t("prof.course"), t("prof.students"), t("prof.classes"), t("prof.billed"), t("prof.earned"), t("prof.collected"), t("prof.receivable"),
              t("prof.teaching"), t("prof.room"), t("prof.material"), t("prof.overhead"), t("prof.profit"), t("prof.margin"), t("prof.costPerStudent"), t("prof.breakEven")]}>
              {r.groups.map((g) => (
                <tr key={g.groupId}>
                  <td className="min-w-[200px] px-2 py-2"><div className="font-medium">{g.groupName}</div><div className="text-xs text-slate-600">{g.programName} · {g.campusName}</div>
                    {g.unapprovedClasses > 0 && <Badge tone="amber">{t("prof.unapproved").replace("{n}", String(g.unapprovedClasses))}</Badge>}</td>
                  <td className="px-2 py-2 tabular-nums">{g.students}/{g.capacity}</td>
                  <td className="px-2 py-2 tabular-nums">{g.classesHeld} · {g.heldHours} h</td>
                  <td className="px-2 py-2"><Money cents={g.billedCents} currency={cur} /></td>
                  <td className="px-2 py-2"><Money cents={g.earnedCents} currency={cur} /></td>
                  <td className="px-2 py-2"><Money cents={g.collectedCents} currency={cur} /></td>
                  <td className="px-2 py-2"><Money cents={g.receivableCents} currency={cur} /></td>
                  <td className="px-2 py-2"><Money cents={g.teachingCents} currency={cur} /></td>
                  <td className="px-2 py-2"><Money cents={g.roomCents} currency={cur} /></td>
                  <td className="px-2 py-2"><Money cents={g.materialCents} currency={cur} /></td>
                  <td className="px-2 py-2"><Money cents={g.overheadCents} currency={cur} /></td>
                  <td className={`px-2 py-2 font-medium ${g.estimatedProfitCents < 0 ? "text-red-800" : ""}`}><Money cents={g.estimatedProfitCents} currency={cur} /></td>
                  <td className="px-2 py-2 tabular-nums">{margin(g.marginBasisPoints)}</td>
                  <td className="px-2 py-2">{g.costPerStudentCents == null ? "—" : <Money cents={g.costPerStudentCents} currency={cur} />}</td>
                  <td className="px-2 py-2 tabular-nums">{g.breakEvenStudents ?? "—"}</td>
                </tr>
              ))}
            </Table>
          </Card>

          <Card title={t("prof.byBranch")}>
            <Table head={[t("prof.branch"), t("prof.courses"), t("prof.students"), t("prof.earned"), t("prof.collected"), t("prof.totalCost"), t("prof.profit"), t("prof.margin")]}>
              {r.campuses.map((c) => (
                <tr key={c.campusId}>
                  <td className="px-2 py-2 font-medium">{c.campusName}</td>
                  <td className="px-2 py-2">{c.groups}</td>
                  <td className="px-2 py-2">{c.students}</td>
                  <td className="px-2 py-2"><Money cents={c.earnedCents} currency={cur} /></td>
                  <td className="px-2 py-2"><Money cents={c.collectedCents} currency={cur} /></td>
                  <td className="px-2 py-2"><Money cents={c.totalCostCents} currency={cur} /></td>
                  <td className="px-2 py-2"><Money cents={c.estimatedProfitCents} currency={cur} /></td>
                  <td className="px-2 py-2">{margin(c.marginBasisPoints)}</td>
                </tr>
              ))}
            </Table>
          </Card>

          <Card title={t("prof.notes")}>
            <ul className="list-disc pl-5 text-sm text-slate-700">
              <li>{t("prof.note.basis")}</li>
              <li>{t("prof.note.once")}</li>
              {r.unallocatedOverheadCents !== 0 && <li>{t("prof.note.unallocated")} <Money cents={r.unallocatedOverheadCents} currency={cur} /></li>}
              {r.unlinkedInvoices > 0 && <li>{t("prof.note.unlinked")} <Money cents={r.unlinkedBilledCents} currency={cur} /> ({r.unlinkedInvoices})</li>}
              {r.otherCurrencyInvoices > 0 && <li>{t("prof.note.currency").replace("{n}", String(r.otherCurrencyInvoices))}</li>}
            </ul>
          </Card>

          {can("finance.write") && <CostEntry report={r} costs={costs.data ?? null} onSaved={reload} />}
        </div>
      )}
    </div>
  );
}

function CostEntry({ report, costs, onSaved }: { report: Report; costs: Costs | null; onSaved: () => void }) {
  const { t } = useSession();
  const [error, setError] = useState<string | null>(null);
  const [g, setG] = useState({ groupId: report.groups[0]?.groupId ?? "", kind: "material", amount: "", incurredOn: `${report.period.from}`, note: "" });
  const [o, setO] = useState({ month: report.period.to.slice(0, 7), campusId: "", amount: "", note: "" });
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); onSaved(); } catch (e) { setError((e as Error).message); } };
  const addGroup = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    await api(`/v1/groups/${g.groupId}/costs`, { body: { kind: g.kind, amountCents: toCents(g.amount), incurredOn: g.incurredOn, note: g.note } });
    setG({ ...g, amount: "", note: "" });
  }); };
  const addOverhead = (e: FormEvent) => { e.preventDefault(); void run(async () => {
    await api("/v1/overhead-costs", { body: { month: o.month, campusId: o.campusId || null, amountCents: toCents(o.amount), note: o.note } });
    setO({ ...o, amount: "", note: "" });
  }); };
  return (
    <Card title={t("prof.costs")}>
      {error && <div className="mb-2"><ErrorBox message={error} /></div>}
      <div className="grid gap-6 lg:grid-cols-2">
        <form onSubmit={addGroup} className="flex flex-col gap-2" aria-label={t("prof.addGroupCost")}>
          <h3 className="text-sm font-semibold">{t("prof.addGroupCost")}</h3>
          <Field label={t("prof.course")}><Select value={g.groupId} onChange={(e) => setG({ ...g, groupId: e.target.value })}>{report.groups.map((x) => <option key={x.groupId} value={x.groupId}>{x.groupName}</option>)}</Select></Field>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 [&>*:last-child]:col-span-2 sm:[&>*:last-child]:col-span-1">
            <Field label={t("prof.kind")}><Select value={g.kind} onChange={(e) => setG({ ...g, kind: e.target.value })}><option value="material">{t("prof.material")}</option><option value="other">{t("prof.other")}</option></Select></Field>
            <Field label={t("prof.amount")}><Input inputMode="decimal" value={g.amount} onChange={(e) => setG({ ...g, amount: e.target.value })} placeholder="20,00" /></Field>
            <Field label={t("common.date")}><DateInput value={g.incurredOn} onChange={(e) => setG({ ...g, incurredOn: e.target.value })} /></Field>
          </div>
          <Field label={t("prof.note")} hint={t("prof.negativeHint")}><Input value={g.note} onChange={(e) => setG({ ...g, note: e.target.value })} /></Field>
          <Button type="submit" disabled={!g.amount || g.note.trim().length < 3}>{t("prof.add")}</Button>
        </form>
        <form onSubmit={addOverhead} className="flex flex-col gap-2" aria-label={t("prof.addOverhead")}>
          <h3 className="text-sm font-semibold">{t("prof.addOverhead")}</h3>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t("payroll.month")}><MonthInput value={o.month} onChange={(e) => setO({ ...o, month: e.target.value })} /></Field>
            <Field label={t("prof.branch")}><Select value={o.campusId} onChange={(e) => setO({ ...o, campusId: e.target.value })}>
              <option value="">{t("prof.wholeSchool")}</option>
              {report.campuses.map((c) => <option key={c.campusId} value={c.campusId}>{c.campusName}</option>)}
            </Select></Field>
          </div>
          <Field label={t("prof.amount")}><Input inputMode="decimal" value={o.amount} onChange={(e) => setO({ ...o, amount: e.target.value })} placeholder="100,00" /></Field>
          <Field label={t("prof.note")} hint={t("prof.overheadHint")}><Input value={o.note} onChange={(e) => setO({ ...o, note: e.target.value })} /></Field>
          <Button type="submit" disabled={!o.amount || o.note.trim().length < 3}>{t("prof.add")}</Button>
        </form>
      </div>
      {costs && (
        <div className="mt-6 grid gap-6 lg:grid-cols-2 [&>*]:min-w-0">
          <div>
            <h3 className="mb-1 text-sm font-semibold">{t("prof.entries")}</h3>
            <ul className="flex flex-col gap-1 text-sm">
              {costs.groupCosts.map((c) => <li key={c.id}>{c.incurredOn} · {c.groupName} · {t(c.kind === "material" ? "prof.material" : "prof.other")}: <Money cents={c.amountCents} /> · {c.note}</li>)}
              {costs.overheads.map((c) => <li key={c.id}>{c.month} · {c.campusName ?? t("prof.wholeSchool")} · {t("prof.overhead")}: <Money cents={c.amountCents} /> · {c.note}</li>)}
            </ul>
          </div>
          <RoomRates rooms={costs.rooms} onSaved={onSaved} />
        </div>
      )}
    </Card>
  );
}

function RoomRates({ rooms, onSaved }: { rooms: Costs["rooms"]; onSaved: () => void }) {
  const { t } = useSession();
  const [vals, setVals] = useState<Record<string, string>>(() => Object.fromEntries(rooms.map((r) => [r.id, (r.hourlyCostCents / 100).toFixed(2)])));
  const [error, setError] = useState<string | null>(null);
  async function save(id: string) {
    setError(null);
    try { await api(`/v1/rooms/${id}/cost`, { method: "PUT", body: { hourlyCostCents: toCents(vals[id] ?? "0") } }); onSaved(); }
    catch (e) { setError((e as Error).message); }
  }
  return (
    <div>
      <h3 className="mb-1 text-sm font-semibold">{t("prof.roomRates")}</h3>
      {error && <ErrorBox message={error} />}
      <ul className="flex flex-col gap-2 text-sm">
        {rooms.map((r) => (
          <li key={r.id} className="flex flex-wrap items-center gap-2">
            <span className="w-full sm:w-48">{r.name} <span className="text-xs text-slate-600">· {r.campusName}</span></span>
            <Input aria-label={`${t("prof.roomRates")}: ${r.name}`} inputMode="decimal" className="w-24" value={vals[r.id] ?? ""} onChange={(e) => setVals({ ...vals, [r.id]: e.target.value })} />
            <Button variant="secondary" onClick={() => void save(r.id)}>{t("common.save")}</Button>
          </li>
        ))}
      </ul>
    </div>
  );
}
