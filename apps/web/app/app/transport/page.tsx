"use client";

import { useState, type FormEvent } from "react";
import type { Campus, MessageKey, StudentSummary } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";
import { TripPanel, TRIP_TONE } from "@/components/transport";

interface Setup {
  vehicles: { id: string; plate: string; capacity: number }[];
  drivers: { id: string; name: string; phone: string | null; userId: string | null }[];
  routes: { id: string; name: string; campusName: string; direction: string; plate: string | null; driverName: string | null; departureTime: string; weekdays: number[]; monthlyFareCents: number; capacity: number | null; riders: number; stops: { id: string; name: string; offsetMinutes: number }[] }[];
  assignments: { id: string; studentName: string; routeId: string; stopName: string; validFrom: string; validTo: string | null; fareCents: number }[];
}
interface Trip { id: string; routeName: string; direction: string; status: string; departureAt: string; plate: string | null; driverName: string | null; riders: number; boarded: number; alighted: number }

const todayLocal = () => new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Belgrade" });

export default function TransportPage() {
  const { t, can } = useSession();
  const manage = can("transport.manage");
  const fmt = useFormat();
  const [date, setDate] = useState(todayLocal());
  const trips = useApi<Trip[]>(`/v1/transport/trips?date=${date}`);
  const setup = useApi<Setup>(manage ? "/v1/transport/setup" : null);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("tr.sub")}>{t("tr.title")}</PageTitle>
      <Card title={t("tr.today")} actions={<Field label={t("tr.date")}><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></Field>}>
        {trips.loading && !trips.data && <Loading />}
        {trips.error && <ErrorBox message={trips.error} onRetry={trips.reload} />}
        {trips.data && (trips.data.length ? (
          <Table head={[t("tr.route"), t("tr.departure"), t("tr.vehicle"), t("tr.driver"), t("tr.riders"), t("common.status"), ""]}>
            {trips.data.map((tr) => (
              <tr key={tr.id}>
                <td className="px-2 py-1.5"><strong>{tr.routeName}</strong><div className="text-xs text-slate-600">{t(`tr.${tr.direction}` as MessageKey)}</div></td>
                <td className="px-2 py-1.5">{fmt.time(tr.departureAt)}</td>
                <td className="px-2 py-1.5">{tr.plate ?? "—"}</td>
                <td className="px-2 py-1.5">{tr.driverName ?? "—"}</td>
                <td className="px-2 py-1.5 tabular-nums">{tr.boarded}/{tr.riders} · {tr.alighted}</td>
                <td className="px-2 py-1.5"><Badge tone={TRIP_TONE[tr.status] ?? "slate"}>{t(`tr.status.${tr.status}` as MessageKey)}</Badge></td>
                <td className="px-2 py-1.5"><Button variant="secondary" aria-expanded={open === tr.id} onClick={() => setOpen(open === tr.id ? null : tr.id)}>{t("tr.open")}</Button></td>
              </tr>
            ))}
          </Table>
        ) : <Empty>{t("tr.noTrips")}</Empty>)}
      </Card>
      {open && <TripPanel key={open} tripId={open} onChanged={trips.reload} />}
      {manage && setup.data && <SetupCards data={setup.data} reload={() => { setup.reload(); trips.reload(); }} />}
      {manage && setup.error && <ErrorBox message={setup.error} onRetry={setup.reload} />}
      <p className="text-xs text-slate-600">{t("tr.connector")}</p>
    </div>
  );
}

function SetupCards({ data, reload }: { data: Setup; reload: () => void }) {
  const { t, can } = useSession();
  const fmt = useFormat();
  const catalog = useApi<{ campuses: Campus[] }>("/v1/catalog");
  const campuses = { data: catalog.data?.campuses };
  const students = useApi<StudentSummary[]>("/v1/students");
  const [error, setError] = useState<string | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const post = async (path: string, body: unknown, done?: (r: any) => void) => {
    setError(null); setMsg(null);
    try { const r = await api(path, { body }); done?.(r); reload(); } catch (e) { setError((e as Error).message); }
  };
  const [veh, setVeh] = useState({ plate: "", capacity: "16" });
  const [drv, setDrv] = useState({ name: "", phone: "" });
  const [rt, setRt] = useState({ name: "", campusId: "", direction: "to_school", vehicleId: "", driverId: "", departureTime: "07:30", weekdays: "1,2,3,4,5", fare: "25", stops: "" });
  const [as, setAs] = useState({ studentId: "", routeId: "", stopId: "", validFrom: new Date().toISOString().slice(0, 10) });
  const [fare, setFare] = useState({ month: new Date().toISOString().slice(0, 7), dueDate: "" });
  const route = data.routes.find((r) => r.id === as.routeId);
  const submitRoute = (e: FormEvent) => {
    e.preventDefault();
    const stops = rt.stops.split("\n").map((l) => l.trim()).filter(Boolean).map((l) => { const [name, off] = l.split(";"); return { name: name!.trim(), offsetMinutes: Number(off ?? 0) }; });
    void post("/v1/transport/routes", {
      name: rt.name, campusId: rt.campusId || campuses.data?.[0]?.id, direction: rt.direction, vehicleId: rt.vehicleId || null, driverId: rt.driverId || null,
      departureTime: rt.departureTime, weekdays: rt.weekdays.split(",").map(Number).filter(Boolean), monthlyFareCents: Math.round(Number(rt.fare.replace(",", ".")) * 100), stops,
    }, () => setRt({ ...rt, name: "", stops: "" }));
  };
  return (
    <>
      {error && <ErrorBox message={error} />}
      {msg && <p role="status" className="text-sm text-green-800">{msg}</p>}
      <Card title={t("tr.routes")}>
        {data.routes.length ? (
          <Table head={[t("tr.route"), t("tr.departure"), t("tr.vehicle"), t("tr.driver"), t("tr.stops"), t("tr.riders"), t("tr.fare")]}>
            {data.routes.map((r) => (
              <tr key={r.id}>
                <td className="px-2 py-1.5"><strong>{r.name}</strong><div className="text-xs text-slate-600">{r.campusName} · {t(`tr.${r.direction}` as MessageKey)}</div></td>
                <td className="px-2 py-1.5">{r.departureTime}<div className="text-xs text-slate-600">{r.weekdays.join(",")}</div></td>
                <td className="px-2 py-1.5">{r.plate ?? "—"}</td>
                <td className="px-2 py-1.5">{r.driverName ?? "—"}</td>
                <td className="px-2 py-1.5 text-xs">{r.stops.map((s) => `${s.name} (+${s.offsetMinutes}′)`).join(" → ")}</td>
                <td className="px-2 py-1.5 tabular-nums">{r.riders}{r.capacity ? ` / ${r.capacity}` : ""}</td>
                <td className="px-2 py-1.5"><Money cents={r.monthlyFareCents} /></td>
              </tr>
            ))}
          </Table>
        ) : <Empty />}
        <form onSubmit={submitRoute} className="mt-4 grid gap-3 sm:grid-cols-4">
          <Field label={t("tr.route")}><Input required value={rt.name} onChange={(e) => setRt({ ...rt, name: e.target.value })} /></Field>
          <Field label={t("students.campus")}><Select value={rt.campusId} onChange={(e) => setRt({ ...rt, campusId: e.target.value })}>{campuses.data?.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label={t("tr.direction")}><Select value={rt.direction} onChange={(e) => setRt({ ...rt, direction: e.target.value })}><option value="to_school">{t("tr.to_school")}</option><option value="from_school">{t("tr.from_school")}</option></Select></Field>
          <Field label={t("tr.departure")}><Input type="time" value={rt.departureTime} onChange={(e) => setRt({ ...rt, departureTime: e.target.value })} /></Field>
          <Field label={t("tr.vehicle")}><Select value={rt.vehicleId} onChange={(e) => setRt({ ...rt, vehicleId: e.target.value })}><option value="">{t("tr.none")}</option>{data.vehicles.map((v) => <option key={v.id} value={v.id}>{v.plate}</option>)}</Select></Field>
          <Field label={t("tr.driver")}><Select value={rt.driverId} onChange={(e) => setRt({ ...rt, driverId: e.target.value })}><option value="">{t("tr.none")}</option>{data.drivers.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}</Select></Field>
          <Field label={t("tr.weekdays")}><Input value={rt.weekdays} onChange={(e) => setRt({ ...rt, weekdays: e.target.value })} /></Field>
          <Field label={t("tr.fare")}><Input value={rt.fare} onChange={(e) => setRt({ ...rt, fare: e.target.value })} /></Field>
          <div className="sm:col-span-4"><Field label={t("tr.stops")} hint={t("tr.stopsHint")}><textarea className="w-full rounded border border-slate-300 p-2 text-sm" rows={3} required value={rt.stops} onChange={(e) => setRt({ ...rt, stops: e.target.value })} placeholder={"Veternik; 0\nDardania; 10\nKampusi; 25"} /></Field></div>
          <div><Button type="submit">{t("tr.add")}</Button></div>
        </form>
      </Card>
      <div className="grid gap-4 lg:grid-cols-2">
        <Card title={t("tr.vehicles")}>
          <ul className="mb-3 text-sm">{data.vehicles.map((v) => <li key={v.id}>{v.plate} · {v.capacity} {t("tr.capacity").toLowerCase()}</li>)}</ul>
          <form onSubmit={(e) => { e.preventDefault(); void post("/v1/transport/vehicles", { plate: veh.plate, capacity: Number(veh.capacity) }, () => setVeh({ plate: "", capacity: "16" })); }} className="flex flex-wrap items-end gap-2">
            <Field label={t("tr.plate")}><Input required value={veh.plate} onChange={(e) => setVeh({ ...veh, plate: e.target.value })} /></Field>
            <Field label={t("tr.capacity")}><Input type="number" min={1} value={veh.capacity} onChange={(e) => setVeh({ ...veh, capacity: e.target.value })} /></Field>
            <Button type="submit">{t("tr.add")}</Button>
          </form>
        </Card>
        <Card title={t("tr.drivers")}>
          <ul className="mb-3 text-sm">{data.drivers.map((d) => <li key={d.id}>{d.name}{d.phone ? ` · ${d.phone}` : ""}</li>)}</ul>
          <form onSubmit={(e) => { e.preventDefault(); void post("/v1/transport/drivers", { name: drv.name, phone: drv.phone || undefined }, () => setDrv({ name: "", phone: "" })); }} className="flex flex-wrap items-end gap-2">
            <Field label={t("tr.driver")}><Input required value={drv.name} onChange={(e) => setDrv({ ...drv, name: e.target.value })} /></Field>
            <Field label={t("tr.phone")}><Input value={drv.phone} onChange={(e) => setDrv({ ...drv, phone: e.target.value })} /></Field>
            <Button type="submit">{t("tr.add")}</Button>
          </form>
        </Card>
      </div>
      <Card title={t("tr.assignments")}>
        {data.assignments.length ? (
          <Table head={[t("tr.student"), t("tr.route"), t("tr.stop"), t("tr.from"), t("tr.fare")]}>
            {data.assignments.map((a) => (
              <tr key={a.id}>
                <td className="px-2 py-1.5">{a.studentName}</td>
                <td className="px-2 py-1.5">{data.routes.find((r) => r.id === a.routeId)?.name}</td>
                <td className="px-2 py-1.5">{a.stopName}</td>
                <td className="px-2 py-1.5">{fmt.date(a.validFrom)}{a.validTo ? ` – ${fmt.date(a.validTo)}` : ""}</td>
                <td className="px-2 py-1.5"><Money cents={a.fareCents} /></td>
              </tr>
            ))}
          </Table>
        ) : <Empty />}
        <form onSubmit={(e) => { e.preventDefault(); void post("/v1/transport/assignments", as); }} className="mt-4 grid gap-3 sm:grid-cols-5">
          <Field label={t("tr.student")}><Select required value={as.studentId} onChange={(e) => setAs({ ...as, studentId: e.target.value })}><option value="" />{students.data?.map((s) => <option key={s.id} value={s.id}>{s.firstName} {s.lastName}</option>)}</Select></Field>
          <Field label={t("tr.route")}><Select required value={as.routeId} onChange={(e) => setAs({ ...as, routeId: e.target.value, stopId: "" })}><option value="" />{data.routes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
          <Field label={t("tr.stop")}><Select required value={as.stopId} onChange={(e) => setAs({ ...as, stopId: e.target.value })}><option value="" />{route?.stops.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <Field label={t("tr.from")}><Input type="date" value={as.validFrom} onChange={(e) => setAs({ ...as, validFrom: e.target.value })} /></Field>
          <div className="flex items-end"><Button type="submit">{t("tr.assign")}</Button></div>
        </form>
      </Card>
      {can("finance.write") && (
        <Card title={t("tr.fares")}>
          <form onSubmit={(e) => { e.preventDefault(); void post("/v1/transport/fares", fare, (r: { created: number }) => setMsg(`${t("tr.faresDone")} ${r.created}`)); }} className="flex flex-wrap items-end gap-2">
            <Field label={t("tr.month")}><Input type="month" value={fare.month} onChange={(e) => setFare({ ...fare, month: e.target.value })} /></Field>
            <Field label={t("tr.due")}><Input type="date" required value={fare.dueDate} onChange={(e) => setFare({ ...fare, dueDate: e.target.value })} /></Field>
            <Button type="submit">{t("tr.fares")}</Button>
          </form>
        </Card>
      )}
    </>
  );
}
