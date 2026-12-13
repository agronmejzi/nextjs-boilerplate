"use client";

import type { MessageKey } from "@edu/shared";
import { useApi, useSession } from "@/lib/session";
import { Badge, Card, Empty, ErrorBox, Loading, PageTitle, useFormat } from "@/components/ui";
import { TRIP_TONE } from "@/components/transport";

interface MyTrip {
  tripId: string; studentId: string; child: string; routeName: string; direction: string; status: string;
  stop: { name: string; plannedAt: string; estimatedAt: string; arrivedAt: string | null };
  boardedAt: string | null; alightedAt: string | null; location: { lat: number; lng: number; at: string } | null;
}

export default function MyTransportPage() {
  const { t } = useSession();
  const fmt = useFormat();
  const d = useApi<MyTrip[]>("/v1/transport/my-children");
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("tr.mySub")}>{t("tr.myTitle")}</PageTitle>
      {d.loading && !d.data && <Loading />}
      {d.error && <ErrorBox message={d.error} onRetry={d.reload} />}
      {d.data && !d.data.length && <Empty>{t("tr.noTrips")}</Empty>}
      {d.data?.map((m) => (
        <Card key={`${m.tripId}-${m.studentId}`} title={<span className="flex items-center gap-2">{m.child} · {m.routeName} <Badge tone={TRIP_TONE[m.status] ?? "slate"}>{t(`tr.status.${m.status}` as MessageKey)}</Badge></span>}>
          <dl className="grid gap-3 text-sm sm:grid-cols-4">
            <div><dt className="text-slate-600">{t("tr.stop")}</dt><dd className="font-medium">{m.stop.name}</dd></div>
            <div><dt className="text-slate-600">{m.stop.arrivedAt ? t("tr.arrived") : t("tr.estimated")}</dt><dd className="text-lg font-semibold">{fmt.time(m.stop.arrivedAt ?? m.stop.estimatedAt)}</dd><dd className="text-xs text-slate-600">{t("tr.planned")} {fmt.time(m.stop.plannedAt)}</dd></div>
            <div><dt className="text-slate-600">{t("tr.board")}</dt><dd>{m.boardedAt ? fmt.time(m.boardedAt) : "—"}</dd></div>
            <div><dt className="text-slate-600">{t("tr.alight")}</dt><dd>{m.alightedAt ? fmt.time(m.alightedAt) : "—"}</dd></div>
          </dl>
          <p className="mt-2 text-sm text-slate-700">{m.location ? `${t("tr.position")}: ${m.location.lat.toFixed(4)}, ${m.location.lng.toFixed(4)} · ${fmt.time(m.location.at)}` : t("tr.noPosition")}</p>
        </Card>
      ))}
    </div>
  );
}
