"use client";

import type { MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Empty, ErrorBox, Loading, PageTitle, Table, useFormat } from "@/components/ui";

interface Req { id: string; schoolName: string; contactName: string; email: string; phone: string | null; country: string; students: number | null; institutionType: string | null; message: string; status: string; createdAt: string }
const TONE = { new: "amber", contacted: "blue", onboarded: "green", declined: "slate" } as const;

/** Platform owner: demo requests from the public site (requirement 47). Onboarding itself happens in the console. */
export default function DemoRequestsPage() {
  const { t, me } = useSession();
  const f = useFormat();
  const d = useApi<Req[]>(me?.isPlatformAdmin ? "/v1/platform/demo-requests" : null);
  if (!me?.isPlatformAdmin) return <ErrorBox message="403" />;
  const set = async (id: string, status: string) => { await api(`/v1/platform/demo-requests/${id}/status`, { body: { status } }); d.reload(); };
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("mk.requestsSub")}>{t("mk.requestsTitle")}</PageTitle>
      {d.loading && !d.data && <Loading />}
      {d.error && <ErrorBox message={d.error} />}
      {d.data && !d.data.length && <Empty>{t("mk.noRequests")}</Empty>}
      {d.data && d.data.length > 0 && (
        <Table head={[t("mk.schoolName"), t("mk.contactName"), t("mk.country"), t("mk.studentsCount"), t("mk.message"), t("car.statusLabel"), ""]}>
          {d.data.map((r) => (
            <tr key={r.id}>
              <td className="p-2">{r.schoolName}<div className="text-xs text-slate-600">{f.dateTime(r.createdAt)}</div></td>
              <td className="p-2">{r.contactName}<div className="text-xs">{r.email}{r.phone ? ` · ${r.phone}` : ""}</div></td>
              <td className="p-2">{r.country}</td><td className="p-2">{r.students ?? "—"}</td><td className="p-2 text-xs">{r.message}</td>
              <td className="p-2"><Badge tone={TONE[r.status as keyof typeof TONE] ?? "slate"}>{t(`mk.status.${r.status}` as MessageKey)}</Badge></td>
              <td className="p-2"><span className="flex gap-1">{(["contacted", "onboarded", "declined"] as const).filter((s) => s !== r.status).map((s) => <Button key={s} variant="ghost" onClick={() => set(r.id, s)}>{t(`mk.status.${s}` as MessageKey)}</Button>)}</span></td>
            </tr>
          ))}
        </Table>
      )}
    </div>
  );
}
