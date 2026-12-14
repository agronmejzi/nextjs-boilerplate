"use client";

import { useState } from "react";
import type { MessageKey, StopEta } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Loading, Table, useFormat } from "@/components/ui";

export const TRIP_TONE: Record<string, "slate" | "blue" | "green" | "red"> = { planned: "slate", in_progress: "blue", completed: "green", cancelled: "red" };

interface Detail {
  id: string; routeName: string; direction: string; status: string; departureAt: string; location: { lat: number; lng: number; at: string } | null;
  stops: StopEta[]; roster: { studentId: string; studentName: string; stopId: string; boardedAt: string | null; alightedAt: string | null }[];
}
const k = () => `web-${crypto.randomUUID()}`;

/** Trip run sheet: the driver's next actions (start, arrive at each stop, mark boarding and drop-off, end). */
export function TripPanel({ tripId, onChanged }: { tripId: string; onChanged: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const d = useApi<Detail>(`/v1/transport/trips/${tripId}`);
  const [error, setError] = useState<string | null>(null);
  const [left, setLeft] = useState<string[] | null>(null);
  const act = async (path: string, body: object) => {
    setError(null);
    try { const r = await api<{ notAlighted?: string[] }>(`/v1/transport/trips/${tripId}/${path}`, { body: { ...body, idempotencyKey: k() } }); if (r?.notAlighted) setLeft(r.notAlighted); d.reload(); onChanged(); } catch (e) { setError((e as Error).message); }
  };
  if (d.loading && !d.data) return <Card><Loading /></Card>;
  if (d.error) return <Card><ErrorBox message={d.error} onRetry={d.reload} /></Card>;
  if (!d.data) return null;
  const x = d.data;
  const running = x.status === "in_progress";
  return (
    <section aria-label={x.routeName}>
      <Card title={<span className="flex items-center gap-2">{x.routeName} <Badge tone={TRIP_TONE[x.status] ?? "slate"}>{t(`tr.status.${x.status}` as MessageKey)}</Badge></span>}
        actions={<div className="flex gap-2">
          {x.status === "planned" && <Button onClick={() => void act("actions", { action: "start" })}>{t("tr.start")}</Button>}
          {running && <Button variant="danger" onClick={() => void act("actions", { action: "end" })}>{t("tr.end")}</Button>}
        </div>}>
        {error && <ErrorBox message={error} />}
        {left && left.length > 0 && <p role="alert" className="mb-2 rounded-[10px] border border-red-200 bg-red-50 p-2 text-sm text-red-900">{t("tr.notAlighted")} {x.roster.filter((r) => left.includes(r.studentId)).map((r) => r.studentName).join(", ")}</p>}
        {x.location && <p className="mb-2 text-sm text-slate-700">{t("tr.position")}: {x.location.lat.toFixed(4)}, {x.location.lng.toFixed(4)} · {fmt.time(x.location.at)}</p>}
        <Table head={[t("tr.stop"), t("tr.planned"), t("tr.estimated"), t("tr.arrived"), t("tr.roster")]}>
          {x.stops.map((s) => (
            <tr key={s.stopId}>
              <td className="px-2 py-1.5 font-medium">{s.name}</td>
              <td className="px-2 py-1.5">{fmt.time(s.plannedAt)}</td>
              <td className="px-2 py-1.5">{fmt.time(s.estimatedAt)}</td>
              <td className="px-2 py-1.5">{s.arrivedAt ? fmt.time(s.arrivedAt) : running ? <Button variant="secondary" onClick={() => void act("actions", { action: "arrive_stop", stopId: s.stopId })}>{t("tr.arrive")}</Button> : "—"}</td>
              <td className="px-2 py-1.5">
                <ul className="flex flex-col gap-1">
                  {/* Riders are listed at their own stop: where they board (to school) or leave the bus (from school). */}
                  {x.roster.filter((r) => r.stopId === s.stopId).map((r) => (
                    <li key={r.studentId} className="flex flex-wrap items-center gap-2 text-sm">
                      <span>{r.studentName}</span>
                      {r.boardedAt ? <Badge tone="green">{t("tr.board")} {fmt.time(r.boardedAt)}</Badge> : running && <Button variant="secondary" aria-label={`${t("tr.board")}: ${r.studentName}`} onClick={() => void act("scans", { studentId: r.studentId, kind: "board", source: "manual" })}>{t("tr.board")}</Button>}
                      {r.alightedAt ? <Badge tone="blue">{t("tr.alight")} {fmt.time(r.alightedAt)}</Badge> : running && r.boardedAt && <Button variant="secondary" aria-label={`${t("tr.alight")}: ${r.studentName}`} onClick={() => void act("scans", { studentId: r.studentId, kind: "alight", source: "manual", stopId: x.direction === "from_school" ? r.stopId : x.stops[x.stops.length - 1]!.stopId })}>{t("tr.alight")}</Button>}
                    </li>
                  ))}
                </ul>
              </td>
            </tr>
          ))}
        </Table>
      </Card>
    </section>
  );
}

/** For staff who also drive a school route: today's trips with the run sheet (hidden for everyone else). */
export function DriverTrips() {
  const { t, hasModule } = useSession();
  const fmt = useFormat();
  const trips = useApi<{ id: string; routeName: string; departureAt: string; status: string }[]>(hasModule("transport") ? "/v1/transport/trips" : null);
  const [open, setOpen] = useState<string | null>(null);
  if (!trips.data?.length) return null;
  return (
    <Card title={t("tr.today")}>
      <ul className="flex flex-col gap-2">
        {trips.data.map((x) => (
          <li key={x.id} className="flex flex-wrap items-center gap-2 text-sm">
            <strong>{x.routeName}</strong> {fmt.time(x.departureAt)} <Badge tone={TRIP_TONE[x.status] ?? "slate"}>{t(`tr.status.${x.status}` as MessageKey)}</Badge>
            <Button variant="secondary" onClick={() => setOpen(open === x.id ? null : x.id)}>{t("tr.open")}</Button>
          </li>
        ))}
      </ul>
      {open && <div className="mt-3"><TripPanel tripId={open} onChanged={trips.reload} /></div>}
    </Card>
  );
}
