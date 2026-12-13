"use client";

import { useState } from "react";
import type { MessageKey } from "@edu/shared";
import { api, download } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Input, Money, Table, useFormat } from "@/components/ui";

export interface Statement {
  teacherId: string; teacherName: string; month: string; locked: boolean; lockedAt: string | null;
  minutes: number; earningsCents: number; adjustmentsCents: number; grossCents: number;
  lines: { teachingSessionId: string; localDate: string; groupName: string; payableMinutes: number; basis: string; rateCents: number; amountCents: number; classMonth: string; note: string | null }[];
  periodLines?: { kind: "period" | "late_cancellation"; basis: string; groupName: string | null; localDate: string | null; quantity: number; rateCents: number; amountCents: number; overtimeMinutes: number; minutes: number; detail: Record<string, number | string | boolean | null> }[];
  adjustments: { id: string; amountCents: number; minutes: number; reason: string; relatesToMonth: string | null; createdAt: string }[];
  payments: { id: string; grossCents: number; withheldCents: number; netCents: number; paidOn: string; method: string; reference: string | null; reversesId: string | null; reason: string | null }[];
  paidGrossCents: number; withheldCents: number; paidNetCents: number; outstandingCents: number;
}

/** One teacher's statement for one month: approved classes, adjustments, payments and balance. */
export function StatementView({ s, onReverse }: { s: Statement; onReverse?: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const [error, setError] = useState<string | null>(null);
  const reversed = new Set(s.payments.filter((p) => p.reversesId).map((p) => p.reversesId));
  return (
    <Card
      title={<>{s.teacherName} · {fmt.month(s.month)} {s.locked ? <Badge tone="green">{t("payroll.locked")}</Badge> : <Badge tone="amber">{t("payroll.draft")}</Badge>}</>}
      actions={<Button variant="secondary" onClick={() => void download(`/v1/teachers/${s.teacherId}/statements/${s.month}/pdf`, `statement-${s.month}.pdf`).catch((e: Error) => setError(e.message))}>{t("payroll.pdf")}</Button>}
    >
      {error && <ErrorBox message={error} />}
      <h3 className="mb-1 text-sm font-semibold">{t("payroll.lines")}</h3>
      {s.lines.length === 0 ? <Empty /> : (
        <Table head={[t("common.date"), t("approvals.group"), t("approvals.actual"), t("pay.rate"), t("common.amount")]}>
          {s.lines.map((l) => (
            <tr key={l.teachingSessionId}>
              <td className="px-2 py-2">{fmt.date(l.localDate)}{l.classMonth !== s.month && <div className="text-xs text-amber-900">{t("payroll.lateFor").replace("{month}", fmt.month(l.classMonth))}</div>}</td>
              <td className="px-2 py-2">{l.groupName}</td>
              <td className="px-2 py-2 tabular-nums">{l.payableMinutes}</td>
              <td className="px-2 py-2"><Money cents={l.rateCents} /> {t(`basis.${l.basis}` as MessageKey)}</td>
              <td className="px-2 py-2 font-semibold"><Money cents={l.amountCents} /></td>
            </tr>
          ))}
        </Table>
      )}
      {(s.periodLines?.length ?? 0) > 0 && (
        <>
          <h3 className="mb-1 mt-3 text-sm font-semibold">{t("rate.periodLines")}</h3>
          <ul className="text-sm">
            {s.periodLines!.map((l, i) => (
              <li key={i} className="flex justify-between gap-2 border-b border-slate-100 py-1">
                <span>
                  {l.kind === "late_cancellation" ? <>{fmt.date(l.localDate!)} · {t("rate.lateCancelLine")}</> : t(`rate.basis.${l.basis}` as MessageKey)}
                  {l.groupName ? ` · ${l.groupName}` : ""}
                  <span className="text-xs text-slate-600">
                    {l.basis === "per_day" && l.kind === "period" && ` · ${l.quantity} ${t("rate.days")}`}
                    {l.basis === "base_plus_overtime" && ` · ${fmt.hours(Number(l.detail.approvedMinutes ?? 0))} h, ${t("rate.overtime")} ${fmt.hours(l.overtimeMinutes)} h`}
                    {l.kind === "late_cancellation" && ` · ${l.minutes} min, ${t("rate.notice")} ${l.detail.noticeHours} h`}
                  </span>
                </span>
                <span className="font-semibold"><Money cents={l.amountCents} /></span>
              </li>
            ))}
          </ul>
        </>
      )}
      {s.adjustments.length > 0 && (
        <>
          <h3 className="mb-1 mt-3 text-sm font-semibold">{t("payroll.adjustments")}</h3>
          <ul className="text-sm">
            {s.adjustments.map((a) => (
              <li key={a.id} className="flex justify-between gap-2 border-b border-slate-100 py-1">
                <span>{a.reason}{a.relatesToMonth ? ` (${fmt.month(a.relatesToMonth)})` : ""}</span>
                <span className="font-semibold"><Money cents={a.amountCents} /></span>
              </li>
            ))}
          </ul>
        </>
      )}
      <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-1 text-sm sm:grid-cols-4">
        <dt className="text-slate-600">{t("payroll.hours")}</dt><dd className="tabular-nums">{fmt.hours(s.minutes)}</dd>
        <dt className="text-slate-600">{t("payroll.gross")}</dt><dd className="font-semibold"><Money cents={s.grossCents} /></dd>
        <dt className="text-slate-600">{t("payroll.paidGross")}</dt><dd><Money cents={s.paidGrossCents} /></dd>
        <dt className="text-slate-600">{t("payroll.withheld")}</dt><dd><Money cents={s.withheldCents} /></dd>
        <dt className="text-slate-600">{t("payroll.paidNet")}</dt><dd><Money cents={s.paidNetCents} /></dd>
        <dt className="text-slate-600">{t("payroll.outstanding")}</dt><dd className="font-semibold"><Money cents={s.outstandingCents} /></dd>
      </dl>
      {s.payments.length > 0 && (
        <>
          <h3 className="mb-1 mt-3 text-sm font-semibold">{t("payroll.payments")}</h3>
          <ul className="text-sm">
            {s.payments.map((p) => (
              <PaymentItem key={p.id} p={p} canReverse={!!onReverse && !p.reversesId && !reversed.has(p.id)} onDone={onReverse} />
            ))}
          </ul>
        </>
      )}
      <p className="mt-3 text-xs text-slate-600">{t("payroll.grossNote")}</p>
    </Card>
  );
}

function PaymentItem({ p, canReverse, onDone }: { p: Statement["payments"][number]; canReverse: boolean; onDone?: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  const reverse = async () => {
    setError(null);
    try { await api(`/v1/pay-disbursements/${p.id}/reverse`, { body: { reason } }); onDone?.(); }
    catch (e) { setError((e as Error).message); }
  };
  return (
    <li className="border-b border-slate-100 py-1">
      <div className="flex flex-wrap justify-between gap-2">
        <span>{fmt.date(p.paidOn)} · {t(`payroll.method.${p.method}` as MessageKey)}{p.reference ? ` · ${p.reference}` : ""}{p.reversesId && <> · <Badge tone="red">{t("payroll.reversal")}</Badge> {p.reason}</>}</span>
        <span className="tabular-nums"><Money cents={p.grossCents} /> ({t("payroll.withheld")}: <Money cents={p.withheldCents} />)</span>
      </div>
      {canReverse && (
        <div className="mt-1 flex flex-wrap gap-2">
          <Input aria-label={t("payroll.reverseReason")} placeholder={t("payroll.reverseReason")} value={reason} onChange={(e) => setReason(e.target.value)} />
          <Button variant="danger" onClick={() => void reverse()}>{t("payroll.reverse")}</Button>
        </div>
      )}
      {error && <ErrorBox message={error} />}
    </li>
  );
}
