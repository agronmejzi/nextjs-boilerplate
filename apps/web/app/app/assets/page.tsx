"use client";

import { useEffect, useState, type FormEvent } from "react";
import { ASSET_CATEGORIES, parseMoneyToCents, type AssetRow, type InventoryAlert, type MessageKey } from "@edu/shared";
import { api, download } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";

interface Catalog { campuses: { id: string; name: string }[]; rooms: { id: string; name: string; campusId: string }[] }
interface Staff { id: string; name: string }
interface Detail extends AssetRow {
  history: { id: string; kind: string; on: string; note: string; costCents: number | null; vendor: string | null; by: string | null }[];
  loans: { id: string; borrower: string; outAt: string; dueOn: string; returnedAt: string | null; conditionOut: string; conditionIn: string | null; damaged: boolean | null }[];
  qrUrl: string;
}
interface StockRow { id: string; name: string; sku: string | null; unit: string; campusName: string; campusId: string; reorderLevel: number; quantity: number }
const STATUS_TONE: Record<string, "green" | "blue" | "amber" | "slate" | "red"> = { in_service: "green", on_loan: "blue", in_repair: "amber", retired: "slate", lost: "red" };

/** Requirement 42: assets with QR tags, loans, maintenance, consumables and alerts. */
export default function AssetsPage() {
  const { t } = useSession();
  const [tab, setTab] = useState<"assets" | "stock" | "alerts">("assets");
  const alerts = useApi<InventoryAlert[]>("/v1/assets/alerts");
  const tabs = [["assets", "inv.tab.assets"], ["stock", "inv.tab.stock"], ["alerts", "inv.tab.alerts"]] as const;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("inv.sub")}>{t("inv.title")}</PageTitle>
      <div className="flex flex-wrap gap-2" role="tablist">
        {tabs.map(([k, label]) => (
          <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>
            {t(label)}{k === "alerts" && alerts.data?.length ? ` (${alerts.data.length})` : ""}
          </Button>
        ))}
      </div>
      {tab === "assets" && <Assets onChanged={alerts.reload} />}
      {tab === "stock" && <Stock onChanged={alerts.reload} />}
      {tab === "alerts" && <Alerts list={alerts.data} />}
    </div>
  );
}

function Assets({ onChanged }: { onChanged: () => void }) {
  const { t } = useSession();
  const f = useFormat();
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const list = useApi<AssetRow[]>(`/v1/assets${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  const catalog = useApi<Catalog>("/v1/catalog");
  const staff = useApi<Staff[]>("/v1/assets/staff");
  const [error, setError] = useState<string | null>(null);
  // A scanned QR label opens /app/assets?tag=A-000001.
  useEffect(() => {
    const tag = new URLSearchParams(window.location.search).get("tag");
    if (tag) api<AssetRow[]>(`/v1/assets?tag=${encodeURIComponent(tag)}`).then((r) => r[0] && setOpenId(r[0].id)).catch(() => undefined);
  }, []);
  const reload = () => { list.reload(); onChanged(); };
  return (
    <>
      <Card title={t("inv.tab.assets")} actions={<div className="flex gap-2">
        <Button variant="secondary" disabled={!picked.length} onClick={() => void download(`/v1/assets/labels.pdf?ids=${picked.join(",")}`, "asset-labels.pdf").catch((e: Error) => setError(e.message))}>{t("inv.labels")} ({picked.length})</Button>
        <Button onClick={() => setAdding(true)}>{t("inv.add")}</Button>
      </div>}>
        <div className="mb-3 max-w-sm"><Field label={t("inv.search")}><Input value={q} onChange={(e) => setQ(e.target.value)} /></Field></div>
        {error && <ErrorBox message={error} />}
        {list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty>{t("inv.none")}</Empty> : (
          <Table head={["", t("inv.tag"), t("inv.name"), t("inv.category"), t("inv.location"), t("inv.custodian"), t("inv.status"), t("inv.nextService")]}>
            {list.data.map((a) => (
              <tr key={a.id} className="hover:bg-slate-50">
                <td className="px-2 py-1.5"><input type="checkbox" aria-label={`${t("inv.select")} ${a.tag}`} checked={picked.includes(a.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, a.id] : picked.filter((x) => x !== a.id))} /></td>
                <td className="px-2 py-1.5 font-mono text-xs"><button className="hover:underline" onClick={() => setOpenId(a.id)}>{a.tag}</button></td>
                <td className="px-2 py-1.5"><button className="text-left font-medium hover:underline" onClick={() => setOpenId(a.id)}>{a.name}</button>{a.serialNumber && <div className="text-xs text-slate-600">{a.serialNumber}</div>}</td>
                <td className="px-2 py-1.5">{t(`inv.cat.${a.category}` as MessageKey)}</td>
                <td className="px-2 py-1.5">{a.campusName}{a.roomName ? ` · ${a.roomName}` : ""}</td>
                <td className="px-2 py-1.5">{a.custodianName ?? "—"}</td>
                <td className="px-2 py-1.5"><Badge tone={STATUS_TONE[a.status]}>{t(`inv.st.${a.status}` as MessageKey)}</Badge>{a.openLoan?.overdue && <Badge tone="red">{t("inv.overdue")}</Badge>}</td>
                <td className="px-2 py-1.5">{a.nextMaintenance ? f.date(a.nextMaintenance) : "—"}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {adding && catalog.data && <AssetForm catalog={catalog.data} staff={staff.data ?? []} onDone={(id) => { setAdding(false); reload(); if (id) setOpenId(id); }} />}
      {openId && catalog.data && <AssetDetail key={openId} id={openId} catalog={catalog.data} staff={staff.data ?? []} onChanged={reload} />}
    </>
  );
}

type FormState = { name: string; category: string; serialNumber: string; campusId: string; roomId: string; location: string; custodianUserId: string; purchaseDate: string; price: string; warrantyUntil: string; every: string; notes: string };
function toForm(a: AssetRow | null, catalog: Catalog): FormState {
  return {
    name: a?.name ?? "", category: a?.category ?? "computer", serialNumber: a?.serialNumber ?? "", campusId: a?.campusId ?? catalog.campuses[0]?.id ?? "",
    roomId: a?.roomId ?? "", location: a?.location ?? "", custodianUserId: a?.custodianUserId ?? "", purchaseDate: a?.purchaseDate ?? "",
    price: a?.purchasePriceCents != null ? (a.purchasePriceCents / 100).toFixed(2).replace(".", ",") : "", warrantyUntil: a?.warrantyUntil ?? "",
    every: a?.maintenanceEveryMonths ? String(a.maintenanceEveryMonths) : "", notes: a?.notes ?? "",
  };
}
function fromForm(v: FormState) {
  return {
    name: v.name, category: v.category, serialNumber: v.serialNumber || null, campusId: v.campusId, roomId: v.roomId || null, location: v.location || null,
    custodianUserId: v.custodianUserId || null, purchaseDate: v.purchaseDate || null, purchasePriceCents: v.price ? parseMoneyToCents(v.price) : null,
    warrantyUntil: v.warrantyUntil || null, maintenanceEveryMonths: v.every ? Number(v.every) : null, notes: v.notes || null,
  };
}

function AssetFields({ v, setV, catalog, staff }: { v: FormState; setV: (x: FormState) => void; catalog: Catalog; staff: Staff[] }) {
  const { t } = useSession();
  return (
    <div className="grid gap-2 md:grid-cols-4">
      <Field label={t("inv.name")}><Input required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
      <Field label={t("inv.category")}><Select value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{ASSET_CATEGORIES.map((c) => <option key={c} value={c}>{t(`inv.cat.${c}` as MessageKey)}</option>)}</Select></Field>
      <Field label={t("inv.serial")}><Input value={v.serialNumber} onChange={(e) => setV({ ...v, serialNumber: e.target.value })} /></Field>
      <Field label={t("inv.custodian")}><Select value={v.custodianUserId} onChange={(e) => setV({ ...v, custodianUserId: e.target.value })}><option value="">—</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      <Field label={t("inv.campus")}><Select value={v.campusId} onChange={(e) => setV({ ...v, campusId: e.target.value, roomId: "" })}>{catalog.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <Field label={t("inv.room")}><Select value={v.roomId} onChange={(e) => setV({ ...v, roomId: e.target.value })}><option value="">—</option>{catalog.rooms.filter((r) => r.campusId === v.campusId).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}</Select></Field>
      <Field label={t("inv.location")}><Input value={v.location} onChange={(e) => setV({ ...v, location: e.target.value })} /></Field>
      <Field label={t("inv.price")}><Input value={v.price} onChange={(e) => setV({ ...v, price: e.target.value })} /></Field>
      <Field label={t("inv.purchased")}><Input type="date" value={v.purchaseDate} onChange={(e) => setV({ ...v, purchaseDate: e.target.value })} /></Field>
      <Field label={t("inv.warranty")}><Input type="date" value={v.warrantyUntil} onChange={(e) => setV({ ...v, warrantyUntil: e.target.value })} /></Field>
      <Field label={t("inv.every")}><Input type="number" min={1} value={v.every} onChange={(e) => setV({ ...v, every: e.target.value })} /></Field>
      <Field label={t("inv.notes")}><Input value={v.notes} onChange={(e) => setV({ ...v, notes: e.target.value })} /></Field>
    </div>
  );
}

function AssetForm({ catalog, staff, onDone }: { catalog: Catalog; staff: Staff[]; onDone: (id?: string) => void }) {
  const { t } = useSession();
  const [v, setV] = useState(toForm(null, catalog));
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    try { const r = await api<{ id: string }>("/v1/assets", { body: fromForm(v) }); onDone(r.id); } catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={t("inv.add")}>
      <form onSubmit={submit} aria-label={t("inv.add")} className="flex flex-col gap-2">
        <AssetFields v={v} setV={setV} catalog={catalog} staff={staff} />
        {error && <ErrorBox message={error} />}
        <div className="flex gap-2"><Button type="submit">{t("inv.save")}</Button><Button type="button" variant="ghost" onClick={() => onDone()}>{t("inv.cancel")}</Button></div>
      </form>
    </Card>
  );
}

function AssetDetail({ id, catalog, staff, onChanged }: { id: string; catalog: Catalog; staff: Staff[]; onChanged: () => void }) {
  const { t } = useSession();
  const f = useFormat();
  const d = useApi<Detail>(`/v1/assets/${id}`);
  const [mode, setMode] = useState<"view" | "edit" | "loan" | "return" | "event" | "status">("view");
  const [error, setError] = useState<string | null>(null);
  const [v, setV] = useState<Record<string, string>>({});
  const [form, setForm] = useState<FormState | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); setMode("view"); setV({}); d.reload(); onChanged(); } catch (e) { setError((e as Error).message); } };
  const a = d.data;
  if (!a) return d.error ? <ErrorBox message={d.error} /> : <Loading />;
  const today = new Date().toISOString().slice(0, 10);
  const set = (k: string) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <Card title={`${a.tag} · ${a.name}`} actions={<Badge tone={STATUS_TONE[a.status]}>{t(`inv.st.${a.status}` as MessageKey)}</Badge>}>
      {error && <div className="mb-2"><ErrorBox message={error} /></div>}
      <dl className="mb-3 grid gap-x-6 gap-y-1 text-sm md:grid-cols-3">
        <div><dt className="inline text-slate-600">{t("inv.serial")}: </dt><dd className="inline">{a.serialNumber ?? "—"}</dd></div>
        <div><dt className="inline text-slate-600">{t("inv.location")}: </dt><dd className="inline">{a.campusName}{a.roomName ? ` · ${a.roomName}` : ""}{a.location ? ` · ${a.location}` : ""}</dd></div>
        <div><dt className="inline text-slate-600">{t("inv.custodian")}: </dt><dd className="inline">{a.custodianName ?? "—"}</dd></div>
        <div><dt className="inline text-slate-600">{t("inv.price")}: </dt><dd className="inline">{a.purchasePriceCents != null ? <Money cents={a.purchasePriceCents} /> : "—"}{a.purchaseDate ? ` · ${f.date(a.purchaseDate)}` : ""}</dd></div>
        <div><dt className="inline text-slate-600">{t("inv.warranty")}: </dt><dd className="inline">{a.warrantyUntil ? f.date(a.warrantyUntil) : "—"}</dd></div>
        <div><dt className="inline text-slate-600">{t("inv.nextService")}: </dt><dd className="inline">{a.nextMaintenance ? f.date(a.nextMaintenance) : "—"}</dd></div>
      </dl>
      {a.openLoan && <p className={`mb-3 rounded-md border p-2 text-sm ${a.openLoan.overdue ? "border-red-300 bg-red-50" : "border-blue-200 bg-blue-50"}`}>{t("inv.onLoanTo")} {a.openLoan.borrower} · {t("inv.dueOn")} {f.date(a.openLoan.dueOn)}{a.openLoan.overdue ? ` · ${t("inv.overdue")}` : ""}</p>}
      <div className="mb-3 flex flex-wrap gap-2">
        <Button variant="secondary" onClick={() => { setForm(toForm(a, catalog)); setMode("edit"); }}>{t("inv.edit")}</Button>
        {a.status === "in_service" && <Button variant="secondary" onClick={() => { setV({ dueOn: today }); setMode("loan"); }}>{t("inv.lend")}</Button>}
        {a.status === "on_loan" && <Button variant="secondary" onClick={() => setMode("return")}>{t("inv.return")}</Button>}
        <Button variant="secondary" onClick={() => { setV({ kind: "maintenance", on: today }); setMode("event"); }}>{t("inv.logEvent")}</Button>
        {a.status !== "on_loan" && <Button variant="ghost" onClick={() => { setV({ status: a.status === "in_service" ? "in_repair" : "in_service" }); setMode("status"); }}>{t("inv.changeStatus")}</Button>}
        <Button variant="ghost" onClick={() => void download(`/v1/assets/labels.pdf?ids=${a.id}`, `${a.tag}.pdf`).catch((e: Error) => setError(e.message))}>{t("inv.label")}</Button>
      </div>
      {mode === "edit" && form && (
        <form aria-label={t("inv.edit")} className="mb-3 flex flex-col gap-2 rounded-md border border-blue-300 bg-blue-50 p-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/v1/assets/${id}`, { method: "PUT", body: fromForm(form) })); }}>
          <AssetFields v={form} setV={setForm} catalog={catalog} staff={staff} />
          <div><Button type="submit">{t("inv.save")}</Button></div>
        </form>
      )}
      {mode === "loan" && (
        <form aria-label={t("inv.lend")} className="mb-3 flex flex-wrap items-end gap-2 rounded-md border border-blue-300 bg-blue-50 p-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/v1/assets/${id}/loan`, { body: { borrowerUserId: v.userId || null, borrowerName: v.name || null, dueOn: v.dueOn, conditionOut: v.condition ?? "" } })); }}>
          <Field label={t("inv.borrowerStaff")}><Select value={v.userId ?? ""} onChange={set("userId")}><option value="">—</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <Field label={t("inv.borrowerName")}><Input value={v.name ?? ""} onChange={set("name")} /></Field>
          <Field label={t("inv.dueOn")}><Input required type="date" value={v.dueOn ?? ""} onChange={set("dueOn")} /></Field>
          <Field label={t("inv.condition")}><Input value={v.condition ?? ""} onChange={set("condition")} /></Field>
          <Button type="submit">{t("inv.lend")}</Button>
        </form>
      )}
      {mode === "return" && (
        <form aria-label={t("inv.return")} className="mb-3 flex flex-wrap items-end gap-2 rounded-md border border-blue-300 bg-blue-50 p-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/v1/assets/${id}/return`, { body: { conditionIn: v.condition ?? "", damaged: v.damaged === "yes" } })); }}>
          <Field label={t("inv.condition")}><Input value={v.condition ?? ""} onChange={set("condition")} /></Field>
          <label className="flex items-center gap-2 pb-2 text-sm"><input type="checkbox" checked={v.damaged === "yes"} onChange={(e) => setV({ ...v, damaged: e.target.checked ? "yes" : "" })} />{t("inv.damaged")}</label>
          <Button type="submit">{t("inv.return")}</Button>
        </form>
      )}
      {mode === "event" && (
        <form aria-label={t("inv.logEvent")} className="mb-3 flex flex-wrap items-end gap-2 rounded-md border border-blue-300 bg-blue-50 p-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/v1/assets/${id}/events`, { body: { kind: v.kind, on: v.on, note: v.note ?? "", costCents: v.cost ? parseMoneyToCents(v.cost) : null, vendor: v.vendor || null } })); }}>
          <Field label={t("inv.eventKind")}><Select value={v.kind} onChange={set("kind")}>{["maintenance", "repair", "inspection", "note"].map((k) => <option key={k} value={k}>{t(`inv.ev.${k}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("inv.date")}><Input required type="date" value={v.on ?? ""} onChange={set("on")} /></Field>
          <Field label={t("inv.note")}><Input required minLength={3} value={v.note ?? ""} onChange={set("note")} /></Field>
          <Field label={t("inv.cost")}><Input value={v.cost ?? ""} onChange={set("cost")} /></Field>
          <Field label={t("inv.vendor")}><Input value={v.vendor ?? ""} onChange={set("vendor")} /></Field>
          <Button type="submit">{t("inv.save")}</Button>
        </form>
      )}
      {mode === "status" && (
        <form aria-label={t("inv.changeStatus")} className="mb-3 flex flex-wrap items-end gap-2 rounded-md border border-blue-300 bg-blue-50 p-3" onSubmit={(e) => { e.preventDefault(); void run(() => api(`/v1/assets/${id}/status`, { body: { status: v.status, note: v.note ?? "" } })); }}>
          <Field label={t("inv.status")}><Select value={v.status} onChange={set("status")}>{["in_service", "in_repair", "retired", "lost"].map((k) => <option key={k} value={k}>{t(`inv.st.${k}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("inv.note")}><Input required minLength={3} value={v.note ?? ""} onChange={set("note")} /></Field>
          <Button type="submit">{t("inv.save")}</Button>
        </form>
      )}
      <h3 className="mb-1 font-semibold">{t("inv.history")}</h3>
      <ol className="flex flex-col gap-1 text-sm">
        {a.history.map((h) => (
          <li key={h.id} className="border-l-2 border-slate-300 pl-2">
            <span className="text-slate-600">{f.date(h.on)}</span> · <span className="font-medium">{t(`inv.ev.${h.kind}` as MessageKey)}</span>
            {h.note ? ` · ${h.note}` : ""}{h.costCents != null ? <> · <Money cents={h.costCents} /></> : null}{h.vendor ? ` · ${h.vendor}` : ""}{h.by ? <span className="text-xs text-slate-500"> · {h.by}</span> : null}
          </li>
        ))}
      </ol>
    </Card>
  );
}

function Stock({ onChanged }: { onChanged: () => void }) {
  const { t } = useSession();
  const list = useApi<StockRow[]>("/v1/stock-items");
  const catalog = useApi<Catalog>("/v1/catalog");
  const [move, setMove] = useState<{ id: string; kind: string; quantity: string; reason: string } | null>(null);
  const [nv, setNv] = useState({ name: "", unit: "copë", campusId: "", reorderLevel: "5" });
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); list.reload(); onChanged(); } catch (e) { setError((e as Error).message); } };
  return (
    <Card title={t("inv.tab.stock")}>
      {error && <ErrorBox message={error} />}
      {!list.data ? <Loading /> : !list.data.length ? <Empty>{t("inv.none")}</Empty> : (
        <Table head={[t("inv.name"), t("inv.campus"), t("inv.onHand"), t("inv.reorder"), ""]}>
          {list.data.map((s) => (
            <tr key={s.id}>
              <td className="px-2 py-1.5 font-medium">{s.name}</td>
              <td className="px-2 py-1.5">{s.campusName}</td>
              <td className="px-2 py-1.5">{s.quantity} {s.unit} {s.quantity <= s.reorderLevel && <Badge tone="amber">{t("inv.low")}</Badge>}</td>
              <td className="px-2 py-1.5">{s.reorderLevel}</td>
              <td className="px-2 py-1.5">
                {move?.id === s.id ? (
                  <form aria-label={`${t("inv.movement")} ${s.name}`} className="flex flex-wrap items-end gap-1" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`/v1/stock-items/${s.id}/movements`, { body: { kind: move.kind, quantity: Number(move.quantity), reason: move.reason } }); setMove(null); }); }}>
                    <Select aria-label={t("inv.movementKind")} value={move.kind} onChange={(e) => setMove({ ...move, kind: e.target.value })}>{["in", "out", "adjust"].map((k) => <option key={k} value={k}>{t(`inv.mv.${k}` as MessageKey)}</option>)}</Select>
                    <Input aria-label={t("inv.quantity")} className="w-20" type="number" min={0} value={move.quantity} onChange={(e) => setMove({ ...move, quantity: e.target.value })} />
                    <Input aria-label={t("inv.reason")} placeholder={t("inv.reason")} value={move.reason} onChange={(e) => setMove({ ...move, reason: e.target.value })} />
                    <Button type="submit">{t("inv.save")}</Button>
                  </form>
                ) : <Button variant="ghost" onClick={() => setMove({ id: s.id, kind: "out", quantity: "1", reason: "" })}>{t("inv.movement")}</Button>}
              </td>
            </tr>
          ))}
        </Table>
      )}
      {catalog.data && (
        <form aria-label={t("inv.newItem")} className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api("/v1/stock-items", { body: { name: nv.name, unit: nv.unit, campusId: nv.campusId || catalog.data!.campuses[0]!.id, reorderLevel: Number(nv.reorderLevel) } }); setNv({ ...nv, name: "" }); }); }}>
          <Field label={t("inv.newItem")}><Input required value={nv.name} onChange={(e) => setNv({ ...nv, name: e.target.value })} /></Field>
          <Field label={t("inv.unit")}><Input required value={nv.unit} onChange={(e) => setNv({ ...nv, unit: e.target.value })} /></Field>
          <Field label={t("inv.campus")}><Select value={nv.campusId} onChange={(e) => setNv({ ...nv, campusId: e.target.value })}>{catalog.data.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label={t("inv.reorder")}><Input type="number" min={0} value={nv.reorderLevel} onChange={(e) => setNv({ ...nv, reorderLevel: e.target.value })} /></Field>
          <Button type="submit" variant="secondary">{t("inv.addItem")}</Button>
        </form>
      )}
    </Card>
  );
}

function Alerts({ list }: { list: InventoryAlert[] | null }) {
  const { t } = useSession();
  const f = useFormat();
  if (!list) return <Loading />;
  return (
    <Card title={t("inv.tab.alerts")}>
      {!list.length ? <Empty>{t("inv.noAlerts")}</Empty> : (
        <ul className="flex flex-col gap-1 text-sm">
          {list.map((a) => (
            <li key={`${a.kind}-${a.refId}`} className="flex flex-wrap gap-2">
              <Badge tone={a.kind === "loan_overdue" ? "red" : "amber"}>{t(`inv.alert.${a.kind}` as MessageKey)}</Badge>
              <span className="font-medium">{a.label}</span>{a.date && <span>{f.date(a.date)}</span>}{a.detail && <span className="text-slate-700">{a.detail}</span>}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
