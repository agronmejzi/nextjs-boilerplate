"use client";

import Link from "next/link";
import { useState } from "react";
import type { MessageKey, MorningReport, MorningReportSettingsT } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, useFormat } from "@/components/ui";

/** Requirement 46: the director's morning report, as sent this morning or built live for another day. */
export default function MorningReportPage() {
  const { t } = useSession();
  const f = useFormat();
  const [date, setDate] = useState("");
  const r = useApi<{ stored: boolean; report: MorningReport }>(`/v1/morning-report${date ? `?date=${date}` : ""}`);
  const hist = useApi<{ day: string }[]>("/v1/morning-report/history");
  const rep = r.data?.report;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("mr.sub")}>{t("mr.title")}</PageTitle>
      <div className="flex flex-wrap items-end gap-3">
        <Field label={t("mr.day")}><Input type="date" value={date || rep?.day || ""} onChange={(e) => setDate(e.target.value)} /></Field>
        {!!hist.data?.length && <Field label={t("mr.sent")}><Select value="" onChange={(e) => e.target.value && setDate(e.target.value)}>
          <option value="">—</option>{hist.data.map((h) => <option key={h.day} value={h.day}>{f.date(h.day)}</option>)}</Select></Field>}
        {rep && <p className="pb-2 text-sm text-slate-600">{r.data!.stored ? t("mr.storedCopy") : t("mr.liveCopy")} · {f.dateTime(rep.generatedAt)}</p>}
      </div>
      {r.error && <ErrorBox message={r.error} />}
      {!rep ? <Loading /> : <ReportView r={rep} />}
      <Settings />
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: React.ReactNode; tone?: string }) {
  return <div className="rounded border border-slate-200 p-2"><dt className="text-xs text-slate-600">{label}</dt><dd className={`text-xl font-semibold ${tone ?? ""}`}>{value}</dd></div>;
}

function ReportView({ r }: { r: MorningReport }) {
  const { t } = useSession();
  const f = useFormat();
  return (
    <div className="flex flex-col gap-4">
      <Card title={t("mr.actions")}>
        {!r.actions.length ? <p className="text-sm text-green-800">{t("mr.noActions")}</p> : (
          <ul className="flex flex-col gap-1">
            {r.actions.map((a) => (
              <li key={a.key} className="flex items-center gap-2 text-sm">
                <Badge tone={a.priority === 1 ? "red" : a.priority === 2 ? "amber" : "slate"}>{a.count}</Badge>
                <Link href={a.link} className="text-blue-800 hover:underline">{t(`mr.act.${a.key}` as MessageKey)}</Link>
              </li>
            ))}
          </ul>
        )}
      </Card>
      {r.money && (
        <Card title={`${t("mr.money")} (${f.date(r.yesterday)})`}>
          <dl className="grid grid-cols-2 gap-2 md:grid-cols-5">
            <Stat label={t("mr.receipts")} value={<Money cents={r.money.receiptsCents} />} />
            <Stat label={t("mr.reversals")} value={<Money cents={r.money.reversalsCents} />} />
            <Stat label={t("mr.expenses")} value={<Money cents={r.money.expensesCents} />} />
            <Stat label={t("mr.net")} value={<Money cents={r.money.netCents} />} tone={r.money.netCents < 0 ? "text-red-800" : "text-green-800"} />
            <Stat label={`${t("mr.overdue")} (${r.money.overdueInvoices})`} value={<Money cents={r.money.overdueCents} />} />
          </dl>
          {r.money.teachingPayCents != null && <p className="mt-2 text-xs text-slate-600">{t("mr.teachingPay")}: <Money cents={r.money.teachingPayCents} /> · {t("mr.netNote")}</p>}
        </Card>
      )}
      <div className="grid gap-4 md:grid-cols-2">
        <Card title={`${t("mr.today")} (${f.date(r.day)})`}>
          <dl className="grid grid-cols-2 gap-2">
            <Stat label={t("mr.classes")} value={r.today.classes} />
            <Stat label={t("mr.hours")} value={r.today.firstStart ? `${r.today.firstStart}–${r.today.lastEnd}` : "—"} />
            <Stat label={t("mr.cancelled")} value={r.today.cancelled} />
            <Stat label={t("mr.uncovered")} value={r.today.uncovered} tone={r.today.uncovered ? "text-red-800" : ""} />
          </dl>
        </Card>
        <Card title={t("mr.students")}>
          <dl className="grid grid-cols-3 gap-2">
            <Stat label={t("mr.active")} value={r.students.active} />
            <Stat label={t("mr.newEnrollments")} value={r.students.newEnrollments} />
            <Stat label={t("mr.withdrawals")} value={r.students.withdrawals} />
          </dl>
        </Card>
        {r.admissions && (
          <Card title={t("mr.admissions")}>
            <dl className="grid grid-cols-2 gap-2">
              <Stat label={t("mr.newLeads")} value={r.admissions.newLeads} />
              <Stat label={t("mr.openLeads")} value={r.admissions.openLeads} />
              <Stat label={t("mr.followUps")} value={r.admissions.followUpsToday} />
              <Stat label={t("mr.applications")} value={r.admissions.applicationsToReview} />
            </dl>
          </Card>
        )}
        {r.staffing && (
          <Card title={t("mr.staffing")}>
            <dl className="grid grid-cols-2 gap-2">
              <Stat label={t("mr.onLeave")} value={r.staffing.onLeave} />
              <Stat label={t("mr.openSubs")} value={r.staffing.openSubstitutions} />
            </dl>
            {r.staffing.onLeaveNames && r.staffing.onLeaveNames.length > 0 && <p className="mt-2 text-sm">{r.staffing.onLeaveNames.join(", ")}</p>}
          </Card>
        )}
      </div>
      <Card title={t("mr.pending")}>
        <dl className="grid grid-cols-2 gap-2 md:grid-cols-6">
          {(Object.entries(r.pending) as [string, number | null][]).filter(([, v]) => v !== null).map(([k, v]) => <Stat key={k} label={t(`mr.p.${k}` as MessageKey)} value={v} />)}
        </dl>
      </Card>
    </div>
  );
}

function Settings() {
  const { t } = useSession();
  const s = useApi<MorningReportSettingsT & { canEdit: boolean }>("/v1/morning-report/settings");
  const [v, setV] = useState<MorningReportSettingsT | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!s.data) return null;
  const cur = v ?? s.data;
  const roles = ["org_admin", "manager", "finance"] as const;
  return (
    <Card title={t("mr.settings")}>
      <div className="flex flex-wrap items-end gap-4 text-sm">
        <label className="flex items-center gap-2"><input type="checkbox" disabled={!s.data.canEdit} checked={cur.enabled} onChange={(e) => setV({ ...cur, enabled: e.target.checked })} />{t("mr.enabled")}</label>
        <Field label={t("mr.time")}><Input type="time" disabled={!s.data.canEdit} value={cur.time} onChange={(e) => setV({ ...cur, time: e.target.value })} /></Field>
        <fieldset className="flex gap-3"><legend className="mb-1 font-medium">{t("mr.readers")}</legend>
          {roles.map((r) => <label key={r} className="flex items-center gap-1"><input type="checkbox" disabled={!s.data!.canEdit} checked={cur.roles.includes(r)}
            onChange={(e) => setV({ ...cur, roles: e.target.checked ? [...cur.roles, r] : cur.roles.filter((x) => x !== r) })} />{t(`role.${r}` as MessageKey)}</label>)}
        </fieldset>
        {s.data.canEdit && <Button disabled={!v} onClick={async () => {
          setError(null); setMsg(null);
          try { await api("/v1/morning-report/settings", { method: "PUT", body: cur }); setV(null); s.reload(); setMsg(t("mr.saved")); } catch (e) { setError((e as Error).message); }
        }}>{t("tasks.save")}</Button>}
      </div>
      <p className="mt-2 text-xs text-slate-600">{t("mr.settingsNote")}</p>
      {msg && <p role="status" className="text-sm text-green-800">{msg}</p>}
      {error && <ErrorBox message={error} />}
    </Card>
  );
}
