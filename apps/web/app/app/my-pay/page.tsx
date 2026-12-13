"use client";

import { useState } from "react";
import type { MessageKey, PayMonthFigures } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";
import { StatementView, type Statement } from "@/components/pay";

interface Dashboard { teacherId: string; teacherName: string; year: number; months: PayMonthFigures[]; totals: Omit<PayMonthFigures, "month" | "locked"> }
interface Correction { id: string; month: string; classDate: string | null; message: string; status: string; resolution: string | null; createdAt: string }


export default function MyPayPage() {
  const { t } = useSession();
  const fmt = useFormat();
  const h = fmt.hours;
  const thisYear = new Date().getFullYear();
  const [year, setYear] = useState(thisYear);
  const [month, setMonth] = useState<string | null>(null);
  const me = useApi<{ teacherId: string }>("/v1/teacher/me");
  const teacherId = me.data?.teacherId ?? null;
  const dash = useApi<Dashboard>(teacherId ? `/v1/teachers/${teacherId}/pay-dashboard?year=${year}` : null);
  const corrections = useApi<Correction[]>(teacherId ? "/v1/pay-corrections" : null);
  const months = (dash.data?.months ?? []).filter((m) => m.plannedMinutes || m.deliveredMinutes || m.grossCents || m.paidGrossCents || m.pendingMinutes);
  return (
    <div>
      <PageTitle sub={t("pay.grossNote")}>{t("pay.title")}</PageTitle>
      <div className="mb-3">
        <Field label={t("pay.year")}>
          <Select value={year} onChange={(e) => { setYear(Number(e.target.value)); setMonth(null); }}>
            {[thisYear + 1, thisYear, thisYear - 1, thisYear - 2].map((y) => <option key={y} value={y}>{y}</option>)}
          </Select>
        </Field>
      </div>
      {(me.loading || dash.loading) && <Loading />}
      {me.error && <ErrorBox message={me.error} onRetry={me.reload} />}
      {dash.error && <ErrorBox message={dash.error} onRetry={dash.reload} />}
      {!teacherId && me.data && <Empty />}
      {dash.data && (
        <>
          <div className="mb-4 grid gap-3 sm:grid-cols-4">
            <Stat label={t("pay.approvedHours")} value={h(dash.data.totals.approvedMinutes)} />
            <Stat label={t("pay.expected")} value={<Money cents={dash.data.totals.expectedCents} />} hint={t("pay.expectedHint")} />
            <Stat label={t("payroll.paidGross")} value={<Money cents={dash.data.totals.paidGrossCents} />} />
            <Stat label={t("payroll.outstanding")} value={<Money cents={dash.data.totals.outstandingCents} />} />
          </div>
          <Card title={`${dash.data.teacherName} · ${year}`}>
            {months.length === 0 ? <Empty /> : (
              <Table head={[t("payroll.month"), t("pay.planned"), t("pay.delivered"), t("pay.approved"), t("pay.pending"), t("pay.disputed"), t("pay.overtime"), t("payroll.gross"), t("payroll.paidGross"), t("payroll.outstanding"), ""]}>
                {months.map((m) => (
                  <tr key={m.month} className={month === m.month ? "bg-slate-50" : ""}>
                    <td className="px-2 py-2">{fmt.month(m.month)} {m.locked && <Badge tone="green">{t("payroll.locked")}</Badge>}</td>
                    <td className="px-2 py-2 tabular-nums">{h(m.plannedMinutes)}</td>
                    <td className="px-2 py-2 tabular-nums">{h(m.deliveredMinutes)}</td>
                    <td className="px-2 py-2 tabular-nums">{h(m.approvedMinutes)}</td>
                    <td className="px-2 py-2 tabular-nums">{h(m.pendingMinutes)}</td>
                    <td className="px-2 py-2 tabular-nums">{h(m.disputedMinutes)}</td>
                    <td className="px-2 py-2 tabular-nums">{h(m.overtimeMinutes)}</td>
                    <td className="px-2 py-2 font-semibold"><Money cents={m.grossCents} /></td>
                    <td className="px-2 py-2"><Money cents={m.paidGrossCents} /></td>
                    <td className="px-2 py-2"><Money cents={m.outstandingCents} /></td>
                    <td className="px-2 py-2"><Button variant="ghost" aria-expanded={month === m.month} onClick={() => setMonth(month === m.month ? null : m.month)}>{t("payroll.details")}</Button></td>
                  </tr>
                ))}
              </Table>
            )}
            <p className="mt-2 text-xs text-slate-600">{t("pay.hoursNote")}</p>
          </Card>
        </>
      )}
      {teacherId && month && <MonthDetail key={month} teacherId={teacherId} month={month} onRequested={() => { corrections.reload(); dash.reload(); }} />}
      {corrections.data && corrections.data.length > 0 && (
        <div className="mt-4">
          <Card title={t("pay.myRequests")}>
            <ul className="divide-y divide-slate-200 text-sm">
              {corrections.data.map((c) => (
                <li key={c.id} className="py-2">
                  <div className="flex flex-wrap items-center gap-2 font-semibold">{fmt.month(c.month)}{c.classDate ? ` · ${fmt.date(c.classDate)}` : ""}
                    <Badge tone={c.status === "open" ? "blue" : c.status === "resolved" ? "green" : "red"}>{t(`pay.req.${c.status}` as MessageKey)}</Badge></div>
                  <p>{c.message}</p>
                  {c.resolution && <p className="text-slate-700">{t("payroll.answer")}: {c.resolution}</p>}
                </li>
              ))}
            </ul>
          </Card>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value, hint }: { label: string; value: React.ReactNode; hint?: string }) {
  return (
    <div className="rounded border border-slate-200 bg-white p-3">
      <div className="text-xs text-slate-600">{label}</div>
      <div className="text-lg font-semibold">{value}</div>
      {hint && <div className="text-xs text-slate-500">{hint}</div>}
    </div>
  );
}

function MonthDetail({ teacherId, month, onRequested }: { teacherId: string; month: string; onRequested: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const s = useApi<Statement>(`/v1/teachers/${teacherId}/statements/${month}`);
  const [sessionId, setSessionId] = useState("");
  const [message, setMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const send = async () => {
    setError(null); setSent(false);
    try {
      await api("/v1/pay-corrections", { body: { month, teachingSessionId: sessionId || undefined, message } });
      setMessage(""); setSent(true); onRequested();
    } catch (e) { setError((e as Error).message); }
  };
  return (
    <div className="mt-4 grid gap-4">
      {s.loading && !s.data && <Loading />}
      {s.error && <ErrorBox message={s.error} onRetry={s.reload} />}
      {s.data && <StatementView s={s.data} />}
      <Card title={t("pay.requestCorrection")}>
        <div className="grid gap-2 sm:grid-cols-2">
          <Field label={t("pay.whichClass")}>
            <Select value={sessionId} onChange={(e) => setSessionId(e.target.value)}>
              <option value="">{t("pay.wholeMonth")}</option>
              {s.data?.lines.map((l) => <option key={l.teachingSessionId} value={l.teachingSessionId}>{fmt.date(l.localDate)} · {l.groupName}</option>)}
            </Select>
          </Field>
          <Field label={t("pay.whatIsWrong")}>
            <textarea className="w-full rounded border border-slate-300 px-2 py-1 text-sm" rows={3} value={message} onChange={(e) => setMessage(e.target.value)} />
          </Field>
        </div>
        <div className="mt-2"><Button disabled={message.trim().length < 5} onClick={() => void send()}>{t("pay.send")}</Button></div>
        {sent && <p role="status" className="mt-1 text-sm text-green-800">{t("pay.sent")}</p>}
        {error && <ErrorBox message={error} />}
      </Card>
    </div>
  );
}
