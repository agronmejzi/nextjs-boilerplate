"use client";

import Link from "next/link";
import { useState } from "react";
import type { Campus, MessageKey } from "@edu/shared";
import { useApi, useSession } from "@/lib/session";
import { Card, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, useFormat } from "@/components/ui";

interface Metric {
  key: string; value: number | null; currency?: string; detail?: Record<string, number>; link: string | null;
  lastRecordAt: string | null; unavailable?: "no_permission" | "not_available_yet";
}
interface Dashboard { from: string; to: string; computedAt: string; metrics: Metric[] }

const MONEY = new Set(["collections", "overdue_balances", "teaching_pay_approved", "other_costs"]);

function monthStart() {
  const d = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date());
  return { from: `${d.slice(0, 8)}01`, to: d };
}

export default function DashboardPage() {
  const { t } = useSession();
  const fmt = useFormat();
  const [range, setRange] = useState(monthStart());
  const [campusId, setCampusId] = useState("");
  const [programId, setProgramId] = useState("");
  const catalog = useApi<{ campuses: Campus[]; programs: { id: string; name: string }[] }>("/v1/catalog");
  const q = new URLSearchParams({ from: range.from, to: range.to, ...(campusId ? { campusId } : {}), ...(programId ? { programId } : {}) });
  const d = useApi<Dashboard>(`/v1/dashboard?${q}`);
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("dash.explain")}>{t("dash.title")}</PageTitle>
      <div className="flex flex-wrap gap-3">
        <Field label={t("dash.from")}><Input type="date" value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
        <Field label={t("dash.to")}><Input type="date" value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
        <Field label={t("students.campus")}>
          <Select value={campusId} onChange={(e) => setCampusId(e.target.value)}>
            <option value="">{t("dash.allCampuses")}</option>
            {catalog.data?.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label={t("dash.program")}>
          <Select value={programId} onChange={(e) => setProgramId(e.target.value)}>
            <option value="">{t("dash.allPrograms")}</option>
            {catalog.data?.programs?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
      </div>
      {d.loading && !d.data && <Loading />}
      {d.error && <ErrorBox message={d.error} onRetry={d.reload} />}
      {d.data && (
        <>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {d.data.metrics.map((m) => (
              <Card key={m.key}>
                <div className="flex flex-col gap-1">
                  <h2 className="text-sm font-medium text-slate-600">{t(`metric.${m.key}` as MessageKey)}</h2>
                  <div className="text-3xl font-semibold tabular-nums">
                    {m.value === null ? "–"
                      : MONEY.has(m.key) ? <Money cents={m.value} currency={m.currency} />
                      : m.key === "attendance_rate" || m.key === "academic_performance" ? `${(m.value / 100).toFixed(1).replace(".", ",")} %`
                      : m.value}
                  </div>
                  {m.detail && (
                    <p className="text-xs text-slate-600">
                      {Object.entries(m.detail).map(([k, v]) => `${v} ${t(`detail.${k}` as MessageKey)}`).join(" · ")}
                    </p>
                  )}
                  {m.unavailable && <p className="text-xs text-slate-600">{t(m.unavailable === "no_permission" ? "dash.noPermission" : "dash.notYet")}</p>}
                  {!m.unavailable && (
                    <p className="text-xs text-slate-500">
                      {m.lastRecordAt ? `${t("dash.lastRecord")}: ${fmt.dateTime(m.lastRecordAt)}` : t("dash.noRecords")}
                    </p>
                  )}
                  {m.link && <Link href={m.link} className="text-sm text-blue-800 underline">{t("dash.records")}</Link>}
                </div>
              </Card>
            ))}
          </div>
          <p className="text-xs text-slate-500">{t("dash.computedAt")}: {fmt.dateTime(d.data.computedAt)}</p>
        </>
      )}
    </div>
  );
}
