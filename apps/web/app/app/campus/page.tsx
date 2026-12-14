"use client";

import { useState, type FormEvent } from "react";
import type { Campus, MessageKey, StudentSummary } from "@edu/shared";
import { api, API_URL } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, useFormat, DateInput, TimeInput } from "@/components/ui";

interface PresenceEvent {
  id: string; direction: "entry" | "exit"; source: string; occurredAt: string; receivedAt: string; deviceName: string | null;
  actorName: string | null; duplicateOf: string | null; note: string | null; voided: boolean; voidReason: string | null; delayed: boolean;
}
interface PresenceRow { studentId: string; studentName: string; studentNumber: string; state: string; since: string | null; events: PresenceEvent[] }
interface Presence { date: string; closingTime: string; counts: { onCampus: number; left: number; exitMissing: number }; students: PresenceRow[] }
interface Device { id: string; name: string; kind: string; directionMode: string; active: boolean; lastSeenAt: string | null; campusName: string; campusId: string }

function localToday() {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date());
}

const STATE_TONE = { on_campus: "green", left: "slate", exit_missing: "red" } as const;

export default function CampusPage() {
  const { t, can } = useSession();
  const catalog = useApi<{ campuses: Campus[] }>("/v1/catalog");
  const [campusId, setCampusId] = useState<string>("");
  const [date, setDate] = useState(localToday());
  const campus = campusId || catalog.data?.campuses[0]?.id || "";
  const presence = useApi<Presence>(campus ? `/v1/campus/presence?campusId=${campus}&date=${date}` : null);
  const [deviceKey, setDeviceKey] = useState<string | null>(null);

  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("campus.explain")}>{t("campus.title")}</PageTitle>
      <div className="flex flex-wrap gap-3">
        <Field label={t("students.campus")}>
          <Select value={campus} onChange={(e) => setCampusId(e.target.value)}>
            {catalog.data?.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label={t("campus.date")}><DateInput value={date} onChange={(e) => setDate(e.target.value)} /></Field>
      </div>
      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        <PresenceList presence={presence.data} loading={presence.loading} error={presence.error} reload={presence.reload} />
        <div className="flex flex-col gap-4">
          {campus && <ManualEntry campusId={campus} onDone={presence.reload} />}
          {can("campus.devices") && campus && <Devices campusId={campus} onKey={setDeviceKey} />}
          {can("campus.devices") && <Simulator deviceKey={deviceKey} onDone={presence.reload} />}
        </div>
      </div>
    </div>
  );
}

function PresenceList({ presence, loading, error, reload }: { presence: Presence | null; loading: boolean; error: string | null; reload: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const [voiding, setVoiding] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const doVoid = async (id: string) => {
    setErr(null);
    try { await api(`/v1/campus/presence/${id}/void`, { body: { reason } }); setVoiding(null); setReason(""); reload(); }
    catch (e) { setErr((e as Error).message); }
  };
  if (loading && !presence) return <Loading />;
  if (error) return <ErrorBox message={error} onRetry={reload} />;
  if (!presence) return null;
  return (
    <Card title={`${t("campus.onCampus")}: ${presence.counts.onCampus} · ${t("campus.left")}: ${presence.counts.left} · ${t("campus.exitMissing")}: ${presence.counts.exitMissing}`}
      actions={<Button variant="secondary" onClick={reload}>{t("common.retry")}</Button>}>
      {err && <div className="mb-3"><ErrorBox message={err} /></div>}
      {presence.students.length === 0 && <Empty />}
      <ul className="flex flex-col gap-3">
        {presence.students.map((s) => (
          <li key={s.studentId} className="rounded-md border border-line p-3 text-sm">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-semibold">{s.studentName}</span>
              <span className="font-mono text-xs text-slate-600">{s.studentNumber}</span>
              {s.since && <Badge tone={STATE_TONE[s.state as keyof typeof STATE_TONE] ?? "slate"}>{t(s.state === "on_campus" ? "campus.onCampus" : s.state === "exit_missing" ? "campus.exitMissing" : "campus.left")}</Badge>}
            </div>
            <ul className="mt-2 flex flex-col gap-1">
              {s.events.map((e) => (
                <li key={e.id} className={`flex flex-wrap items-center gap-2 ${e.voided || e.duplicateOf ? "text-slate-500 line-through decoration-slate-400" : ""}`}>
                  <span className="tabular-nums">{fmt.time(e.occurredAt)}</span>
                  <span className="font-medium">{t(e.direction === "entry" ? "campus.entry" : "campus.exit")}</span>
                  <Badge>{t(`kind.${e.source}` as MessageKey)}</Badge>
                  <span className="text-xs text-slate-600">{e.deviceName ?? e.actorName ?? ""}{e.note ? ` · ${e.note}` : ""}</span>
                  {e.delayed && <Badge tone="amber">{t("campus.delayed")} ({t("campus.received")} {fmt.time(e.receivedAt)})</Badge>}
                  {e.duplicateOf && <Badge>{t("campus.duplicate")}</Badge>}
                  {e.voided && <Badge tone="red">{t("campus.voided")}: {e.voidReason}</Badge>}
                  {!e.voided && !e.duplicateOf && (
                    <Button variant="ghost" className="ml-auto" onClick={() => { setVoiding(voiding === e.id ? null : e.id); setReason(""); }}>{t("campus.void")}</Button>
                  )}
                  {voiding === e.id && (
                    <span className="flex w-full flex-wrap items-end gap-2 no-underline">
                      <Input aria-label={t("campus.voidReason")} placeholder={t("campus.voidReason")} value={reason} onChange={(ev) => setReason(ev.target.value)} />
                      <Button variant="danger" disabled={reason.trim().length < 3} onClick={() => void doVoid(e.id)}>{t("campus.void")}</Button>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function ManualEntry({ campusId, onDone }: { campusId: string; onDone: () => void }) {
  const { t } = useSession();
  const students = useApi<StudentSummary[]>("/v1/students");
  const [form, setForm] = useState({ studentId: "", direction: "entry", time: "", note: "" });
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    let occurredAt: string | undefined;
    if (form.time) {
      // Time typed in campus local time today.
      const [h, m] = form.time.split(":").map(Number);
      const d = new Date();
      d.setHours(h!, m!, 0, 0);
      occurredAt = d.toISOString();
    }
    try {
      await api("/v1/campus/presence/manual", { body: { studentId: form.studentId, campusId, direction: form.direction, occurredAt, note: form.note || undefined } });
      setForm({ ...form, time: "", note: "" });
      onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  return (
    <Card title={t("campus.manual")}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t("students.title")}>
          <Select required value={form.studentId} onChange={(e) => setForm({ ...form, studentId: e.target.value })}>
            <option value="">–</option>
            {students.data?.map((s) => <option key={s.id} value={s.id}>{s.lastName} {s.firstName} ({s.studentNumber})</option>)}
          </Select>
        </Field>
        <Field label={t("campus.direction")}>
          <Select value={form.direction} onChange={(e) => setForm({ ...form, direction: e.target.value })}>
            <option value="entry">{t("campus.entry")}</option>
            <option value="exit">{t("campus.exit")}</option>
          </Select>
        </Field>
        <Field label={t("campus.time")}><TimeInput value={form.time} onChange={(e) => setForm({ ...form, time: e.target.value })} /></Field>
        <Field label={t("campus.note")}><Input value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} /></Field>
        {error && <ErrorBox message={error} />}
        <Button type="submit">{t("campus.record")}</Button>
      </form>
    </Card>
  );
}

function Devices({ campusId, onKey }: { campusId: string; onKey: (k: string) => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const list = useApi<Device[]>("/v1/campus/devices");
  const [form, setForm] = useState({ name: "", kind: "qr", directionMode: "entry" });
  const [key, setKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ deviceKey: string }>("/v1/campus/devices", { body: { ...form, campusId } });
      setKey(r.deviceKey);
      onKey(r.deviceKey);
      setForm({ ...form, name: "" });
      list.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const deactivate = async (id: string) => { await api(`/v1/campus/devices/${id}/deactivate`, { body: {} }).catch((e: Error) => setError(e.message)); list.reload(); };
  return (
    <Card title={t("campus.devices")}>
      <ul className="mb-3 flex flex-col gap-2 text-sm">
        {list.data?.filter((d) => d.campusId === campusId).map((d) => (
          <li key={d.id} className="flex flex-wrap items-center gap-2 rounded-[10px] border border-line p-2">
            <span className="font-medium">{d.name}</span>
            <Badge>{t(`kind.${d.kind}` as MessageKey)}</Badge>
            <Badge tone={d.active ? "green" : "slate"}>{d.directionMode === "both" ? t("campus.both") : t(d.directionMode === "entry" ? "campus.entry" : "campus.exit")}</Badge>
            {d.lastSeenAt && <span className="text-xs text-slate-600">{t("campus.lastSeen")}: {fmt.dateTime(d.lastSeenAt)}</span>}
            {d.active && <Button variant="ghost" className="ml-auto" onClick={() => void deactivate(d.id)}>{t("campus.deactivate")}</Button>}
          </li>
        ))}
      </ul>
      <form onSubmit={add} className="flex flex-col gap-3">
        <Field label={t("campus.deviceName")}><Input required value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></Field>
        <Field label={t("campus.deviceKind")}>
          <Select value={form.kind} onChange={(e) => setForm({ ...form, kind: e.target.value })}>
            {["qr", "rfid", "nfc", "access_system"].map((k) => <option key={k} value={k}>{t(`kind.${k}` as MessageKey)}</option>)}
          </Select>
        </Field>
        <Field label={t("campus.directionMode")}>
          <Select value={form.directionMode} onChange={(e) => setForm({ ...form, directionMode: e.target.value })}>
            <option value="entry">{t("campus.entry")}</option>
            <option value="exit">{t("campus.exit")}</option>
            <option value="both">{t("campus.both")}</option>
          </Select>
        </Field>
        {error && <ErrorBox message={error} />}
        <Button type="submit">{t("campus.addDevice")}</Button>
      </form>
      {key && (
        <div role="status" className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-xs">
          <p className="font-semibold">{t("campus.deviceKey")}</p>
          <code className="break-all">{key}</code>
        </div>
      )}
    </Card>
  );
}

/** Sandbox only: posts to the device endpoint the way a scanner would. */
function Simulator({ deviceKey, onDone }: { deviceKey: string | null; onDone: () => void }) {
  const { t } = useSession();
  const [key, setKey] = useState("");
  const [credential, setCredential] = useState("");
  const [result, setResult] = useState<string | null>(null);
  const k = key || deviceKey || "";
  const send = async (e: FormEvent) => {
    e.preventDefault();
    const res = await fetch(`${API_URL}/v1/devices/scans`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-device-key": k },
      body: JSON.stringify({ events: [{ deviceEventId: crypto.randomUUID(), credential, occurredAt: new Date().toISOString() }] }),
    });
    const body = await res.json().catch(() => null);
    setResult(res.ok ? body.results.map((r: { status: string; direction?: string }) => `${r.status}${r.direction ? ` (${r.direction})` : ""}`).join(", ") : body?.error?.message ?? String(res.status));
    onDone();
  };
  return (
    <Card title={t("campus.simulator")}>
      <p className="mb-3 text-xs text-slate-600">{t("campus.simulatorHint")}</p>
      <form onSubmit={send} className="flex flex-col gap-3">
        <Field label={t("campus.keyLabel")}><Input value={k} onChange={(e) => setKey(e.target.value)} /></Field>
        <Field label={t("campus.credential")}><Input required value={credential} onChange={(e) => setCredential(e.target.value)} /></Field>
        <Button type="submit" disabled={!k}>{t("campus.send")}</Button>
        {result && <p role="status" className="text-sm">{t("campus.result")}: <span className="font-mono">{result}</span></p>}
      </form>
    </Card>
  );
}
