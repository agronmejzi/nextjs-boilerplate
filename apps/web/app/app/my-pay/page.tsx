"use client";

import type { MessageKey, TeacherCompensationSummary } from "@edu/shared";
import { useApi, useSession } from "@/lib/session";
import { Card, Empty, ErrorBox, Loading, Money, PageTitle, Table, useFormat } from "@/components/ui";

export default function MyPayPage() {
  const { t } = useSession();
  const fmt = useFormat();
  const today = useApi<{ teacherId: string }>("/v1/teacher/me");
  const teacherId = today.data?.teacherId ?? null;
  const comp = useApi<TeacherCompensationSummary>(teacherId ? `/v1/teachers/${teacherId}/compensation` : null);
  return (
    <div>
      <PageTitle sub={t("pay.grossNote")}>{t("pay.title")}</PageTitle>
      {(today.loading || comp.loading) && <Loading />}
      {today.error && <ErrorBox message={today.error} onRetry={today.reload} />}
      {comp.error && <ErrorBox message={comp.error} onRetry={comp.reload} />}
      {!teacherId && today.data && <Empty />}
      {comp.data && (
        <Card title={<>{comp.data.teacherName}: <Money cents={comp.data.approvedAmountCents} /> · {(comp.data.approvedMinutes / 60).toFixed(2)} h</>}>
          {comp.data.lines.length === 0 ? <Empty /> : (
            <Table head={[t("common.date"), t("approvals.group"), t("approvals.actual"), t("pay.rate"), t("common.amount")]}>
              {comp.data.lines.map((l) => (
                <tr key={l.teachingSessionId}>
                  <td className="px-2 py-2">{fmt.date(l.localDate)}</td>
                  <td className="px-2 py-2">{l.groupName}</td>
                  <td className="px-2 py-2 tabular-nums">{l.payableMinutes}</td>
                  <td className="px-2 py-2"><Money cents={l.rateCents} /> {t(`basis.${l.basis}` as MessageKey)}</td>
                  <td className="px-2 py-2 font-semibold"><Money cents={l.amountCents} /></td>
                </tr>
              ))}
            </Table>
          )}
          <p className="mt-2 text-xs text-slate-600">{t("finance.pendingSessions")}: {comp.data.pendingSessions}</p>
        </Card>
      )}
    </div>
  );
}
