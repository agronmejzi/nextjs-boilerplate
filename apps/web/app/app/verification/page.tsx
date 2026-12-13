"use client";

import { useEffect, useState } from "react";
import type { MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Loading, PageTitle, Select } from "@/components/ui";

type Method = "room_qr" | "location" | "network";
interface Settings {
  mode: "off" | "flag" | "require";
  methods: Method[];
  checkAt: ("start" | "end")[];
  campuses: { id: string; name: string; latitude: number | null; longitude: number | null; radiusM: number; networks: string[] }[];
  rooms: { id: string; name: string; campusId: string; qrCode: string | null }[];
}
const METHODS: Method[] = ["room_qr", "location", "network"];

/** Requirement 19: how the school confirms a teacher is in the room at start/end. */
export default function VerificationSettings() {
  const { t } = useSession();
  const s = useApi<Settings>("/v1/verification/settings");
  return (
    <div>
      <PageTitle>{t("nav.verification")}</PageTitle>
      <p className="mb-4 max-w-3xl text-sm text-slate-700">{t("vset.sub")}</p>
      {s.loading && !s.data && <Loading />}
      {s.error && <ErrorBox message={s.error} onRetry={s.reload} />}
      {s.data && (
        <div className="flex flex-col gap-4">
          <ThresholdsCard />
          <PolicyCard settings={s.data} onSaved={s.reload} />
          {s.data.campuses.map((c) => <CampusCard key={c.id} campus={c} onSaved={s.reload} />)}
          <RoomsCard settings={s.data} onSaved={s.reload} />
        </div>
      )}
    </div>
  );
}

function PolicyCard({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const { t } = useSession();
  const [mode, setMode] = useState(settings.mode);
  const [methods, setMethods] = useState<Method[]>(settings.methods);
  const [checkAt, setCheckAt] = useState(settings.checkAt);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const toggle = <T,>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  async function save() {
    setError(null); setMsg(null);
    try {
      await api("/v1/verification/settings", { method: "PUT", body: { mode, methods, checkAt } });
      setMsg(t("vset.saved")); onSaved();
    } catch (e) { setError((e as Error).message); }
  }
  return (
    <Card title={t("vset.policy")} actions={<Badge tone={settings.mode === "off" ? "slate" : "green"}>{t(`vset.mode.${settings.mode}` as MessageKey)}</Badge>}>
      <div className="grid gap-4 md:grid-cols-3">
        <Field label={t("vset.mode")}>
          <Select value={mode} onChange={(e) => setMode(e.target.value as Settings["mode"])}>
            {(["off", "flag", "require"] as const).map((m) => <option key={m} value={m}>{t(`vset.mode.${m}` as MessageKey)}</option>)}
          </Select>
        </Field>
        <fieldset className="text-sm">
          <legend className="mb-1 font-medium">{t("vset.methods")}</legend>
          {METHODS.map((m) => (
            <label key={m} className="flex items-center gap-2">
              <input type="checkbox" checked={methods.includes(m)} onChange={() => setMethods(toggle(methods, m))} /> {t(`vset.method.${m}` as MessageKey)}
            </label>
          ))}
        </fieldset>
        <fieldset className="text-sm">
          <legend className="mb-1 font-medium">{t("vset.checkAt")}</legend>
          {(["start", "end"] as const).map((a) => (
            <label key={a} className="flex items-center gap-2">
              <input type="checkbox" checked={checkAt.includes(a)} onChange={() => setCheckAt(toggle(checkAt, a))} /> {t(`vset.at.${a}` as MessageKey)}
            </label>
          ))}
        </fieldset>
      </div>
      <p className="mt-3 text-xs text-slate-600">{t(`vset.modeHint.${mode}` as MessageKey)}</p>
      {error && <div className="mt-2"><ErrorBox message={error} /></div>}
      <div className="mt-3 flex items-center gap-3"><Button onClick={() => void save()}>{t("common.save")}</Button>{msg && <span className="text-sm text-green-800">{msg}</span>}</div>
    </Card>
  );
}

function CampusCard({ campus, onSaved }: { campus: Settings["campuses"][number]; onSaved: () => void }) {
  const { t } = useSession();
  const [lat, setLat] = useState(campus.latitude?.toString() ?? "");
  const [lng, setLng] = useState(campus.longitude?.toString() ?? "");
  const [radius, setRadius] = useState(String(campus.radiusM));
  const [networks, setNetworks] = useState(campus.networks.join(", "));
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  function here() {
    navigator.geolocation?.getCurrentPosition((p) => { setLat(p.coords.latitude.toFixed(5)); setLng(p.coords.longitude.toFixed(5)); }, () => setError(t("verify.geoDenied")));
  }
  async function save() {
    setError(null); setMsg(null);
    try {
      await api(`/v1/campuses/${campus.id}/verification`, {
        method: "PUT",
        body: {
          latitude: lat.trim() ? Number(lat) : null, longitude: lng.trim() ? Number(lng) : null, radiusM: Number(radius),
          networks: networks.split(/[,\s]+/).map((x) => x.trim()).filter(Boolean),
        },
      });
      setMsg(t("vset.saved")); onSaved();
    } catch (e) { setError((e as Error).message); }
  }
  return (
    <Card title={`${t("vset.campus")}: ${campus.name}`}>
      <div className="grid gap-3 md:grid-cols-4">
        <Field label={t("vset.lat")}><Input inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} /></Field>
        <Field label={t("vset.lng")}><Input inputMode="decimal" value={lng} onChange={(e) => setLng(e.target.value)} /></Field>
        <Field label={t("vset.radius")}><Input type="number" min={20} max={5000} value={radius} onChange={(e) => setRadius(e.target.value)} /></Field>
        <Field label={t("vset.networks")} hint={t("vset.networksHint")}><Input value={networks} onChange={(e) => setNetworks(e.target.value)} placeholder="85.94.120.0/24" /></Field>
      </div>
      {error && <div className="mt-2"><ErrorBox message={error} /></div>}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button onClick={() => void save()}>{t("common.save")}</Button>
        <Button variant="secondary" onClick={here}>{t("vset.useHere")}</Button>
        {msg && <span className="text-sm text-green-800">{msg}</span>}
      </div>
    </Card>
  );
}

function RoomsCard({ settings, onSaved }: { settings: Settings; onSaved: () => void }) {
  const { t } = useSession();
  const [qr, setQr] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const campusName = (id: string) => settings.campuses.find((c) => c.id === id)?.name ?? "";
  // The sticker opens the teacher's screen with the code filled in; typing the code works too.
  const link = (code: string) => `${window.location.origin}/app/teacher?room=${code}`;
  useEffect(() => {
    let live = true;
    void (async () => {
      const QRCode = (await import("qrcode")).default;
      const out: Record<string, string> = {};
      for (const r of settings.rooms) if (r.qrCode) out[r.id] = await QRCode.toDataURL(link(r.qrCode), { margin: 1, width: 180 });
      if (live) setQr(out);
    })();
    return () => { live = false; };
  }, [settings.rooms]);
  async function rotate(id: string) {
    if (!window.confirm(t("vset.rotateWarn"))) return;
    setError(null);
    try { await api(`/v1/rooms/${id}/qr-code`, { body: {} }); onSaved(); } catch (e) { setError((e as Error).message); }
  }
  return (
    <Card title={t("vset.rooms")} actions={<Button variant="secondary" onClick={() => window.print()}>{t("vset.print")}</Button>}>
      {error && <div className="mb-2"><ErrorBox message={error} /></div>}
      <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {settings.rooms.map((r) => (
          <li key={r.id} className="flex flex-col items-center gap-2 rounded-md border border-slate-200 p-3 text-center text-sm break-inside-avoid">
            <span className="font-semibold">{r.name}</span>
            <span className="text-xs text-slate-600">{campusName(r.campusId)}</span>
            {r.qrCode ? (
              <>
                {qr[r.id] && <img src={qr[r.id]} alt={`QR ${r.name}`} width={180} height={180} />}
                <span className="font-mono text-base tracking-widest">{r.qrCode}</span>
              </>
            ) : <span className="text-slate-600">{t("vset.noCode")}</span>}
            <Button variant="ghost" className="print:hidden" onClick={() => void rotate(r.id)}>{r.qrCode ? t("vset.newCode") : t("vset.issueCode")}</Button>
          </li>
        ))}
      </ul>
    </Card>
  );
}

const THRESHOLDS = ["startWindowBeforeMin", "lateStartThresholdMin", "missedStartAfterMin", "earlyFinishThresholdMin", "overtimeThresholdMin", "forgottenStopAfterMin"] as const;
type Thresholds = Record<(typeof THRESHOLDS)[number], number>;

/** Requirement 23: when a class counts as late, missed, short, long or left open. */
function ThresholdsCard() {
  const { t } = useSession();
  const cur = useApi<Thresholds>("/v1/exceptions/settings");
  const [form, setForm] = useState<Thresholds | null>(null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => { if (cur.data) setForm(cur.data); }, [cur.data]);
  async function save() {
    if (!form) return;
    setError(null); setMsg(null);
    try { await api("/v1/exceptions/settings", { method: "PUT", body: form }); setMsg(t("vset.saved")); cur.reload(); }
    catch (e) { setError((e as Error).message); }
  }
  return (
    <Card title={t("thr.title")}>
      {!form && <Loading />}
      {form && (
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {THRESHOLDS.map((k) => (
            <Field key={k} label={t(`thr.${k}` as MessageKey)}>
              <Input type="number" min={0} value={form[k]} onChange={(e) => setForm({ ...form, [k]: Number(e.target.value) })} />
            </Field>
          ))}
        </div>
      )}
      <p className="mt-3 text-xs text-slate-600">{t("thr.hint")}</p>
      {error && <div className="mt-2"><ErrorBox message={error} /></div>}
      <div className="mt-3 flex items-center gap-3"><Button onClick={() => void save()}>{t("common.save")}</Button>{msg && <span className="text-sm text-green-800">{msg}</span>}</div>
    </Card>
  );
}
