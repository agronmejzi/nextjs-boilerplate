"use client";

/** School structure without SQL (DEF-03): campuses, rooms, programs, groups, staff invitations and sign-in security. */
import { useState, type FormEvent, type ReactNode } from "react";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Disclosure, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table } from "@/components/ui";

interface Structure {
  campuses: { id: string; name: string; timezone: string; rooms: number; groups: number }[];
  rooms: { id: string; campusId: string; name: string; capacity: number; equipment: string[] }[];
  programs: { id: string; code: string; name: string }[];
  groups: { id: string; name: string; programId: string; campusId: string; capacity: number; feeCents: number; enrolled: number }[];
  staff: { userId: string; fullName: string; email: string; roles: string[]; allCampuses: boolean; campusIds: string[]; invitationPending: boolean; mfaEnabled: boolean }[];
}
interface Security { requireMfaPrivileged: boolean; enforcedByEnvironment: boolean }

const ROLES = ["org_admin", "manager", "teacher", "finance"] as const;

export default function SetupPage() {
  const { t, can } = useSession();
  const allowed = can("organization.configure");
  const s = useApi<Structure>(allowed ? "/v1/setup/structure" : null);
  const sec = useApi<Security>(allowed ? "/v1/organization/security" : null);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (!allowed) return <ErrorBox message="403" />;
  if (s.loading && !s.data) return <Loading />;
  if (s.error) return <ErrorBox message={s.error} onRetry={s.reload} />;
  if (!s.data) return null;
  const d = s.data;
  const campusName = (id: string) => d.campuses.find((c) => c.id === id)?.name ?? "—";

  /** One submit per click: the button is disabled while the request runs (no duplicate submissions). */
  const send = async (path: string, body: unknown, ok: string, method = "POST", after?: (r: unknown) => void) => {
    if (busy) return false;
    setBusy(true); setError(null); setMsg(null);
    try { const r = await api(path, { method, body }); setMsg(ok); after?.(r); s.reload(); return true; }
    catch (e) { setError((e as Error).message); return false; }
    finally { setBusy(false); }
  };

  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("setup.sub")}>{t("setup.title")}</PageTitle>
      <div aria-live="polite">
        {msg && <p role="status" className="rounded-xl border border-green-200 bg-green-50 p-3 text-sm text-green-900">{msg}</p>}
        {error && <ErrorBox message={error} />}
      </div>

      <Card title={`${t("setup.campuses")} (${d.campuses.length})`}>
        {d.campuses.length ? (
          <Table head={[t("setup.name"), t("setup.timezone"), t("setup.rooms"), t("setup.groups")]}>
            {d.campuses.map((c) => <tr key={c.id}><td className="font-medium">{c.name}</td><td>{c.timezone}</td><td>{c.rooms}</td><td>{c.groups}</td></tr>)}
          </Table>
        ) : <Empty />}
      </Card>
      <Disclosure title={t("setup.addCampus")} icon="building">
        <CampusForm busy={busy} onSubmit={(b) => send("/v1/setup/campuses", b, t("setup.created"))} />
      </Disclosure>

      <Card title={`${t("setup.rooms")} (${d.rooms.length})`}>
        {d.rooms.length ? (
          <Table head={[t("setup.name"), t("setup.campus"), t("setup.capacity"), t("setup.equipment")]}>
            {d.rooms.map((r) => <tr key={r.id}><td className="font-medium">{r.name}</td><td>{campusName(r.campusId)}</td><td>{r.capacity}</td><td>{r.equipment.join(", ") || "—"}</td></tr>)}
          </Table>
        ) : <Empty />}
      </Card>
      <Disclosure title={t("setup.addRoom")} icon="building">
        <RoomForm busy={busy} campuses={d.campuses} onSubmit={(b) => send("/v1/setup/rooms", b, t("setup.created"))} />
      </Disclosure>

      <Card title={`${t("setup.programs")} (${d.programs.length})`}>
        {d.programs.length ? (
          <ul className="flex flex-wrap gap-2">{d.programs.map((p) => <li key={p.id}><Badge tone="blue">{p.code}</Badge> {p.name}</li>)}</ul>
        ) : <Empty />}
      </Card>
      <Disclosure title={t("setup.addProgram")} icon="book">
        <ProgramForm busy={busy} onSubmit={(b) => send("/v1/setup/programs", b, t("setup.created"))} />
      </Disclosure>

      <Card title={`${t("setup.groups")} (${d.groups.length})`}>
        {d.groups.length ? (
          <Table head={[t("setup.name"), t("setup.program"), t("setup.campus"), t("setup.capacity"), t("setup.fee")]}>
            {d.groups.map((g) => (
              <tr key={g.id}>
                <td className="font-medium">{g.name}</td><td>{d.programs.find((p) => p.id === g.programId)?.name ?? "—"}</td>
                <td>{campusName(g.campusId)}</td><td>{g.enrolled} / {g.capacity} {t("setup.enrolled")}</td><td><Money cents={g.feeCents} /></td>
              </tr>
            ))}
          </Table>
        ) : <Empty />}
      </Card>
      <Disclosure title={t("setup.addGroup")} icon="users">
        <GroupForm busy={busy} campuses={d.campuses} programs={d.programs}
          onSubmit={(b) => send("/v1/setup/groups", b, t("setup.created"), "POST", (r) => {
            const w = (r as { warnings?: { code: string; largestRoom: number }[] }).warnings?.[0];
            if (w) setMsg(`${t("setup.created")} ${t("setup.roomWarning")} ${w.largestRoom}).`);
          })} />
      </Disclosure>

      <Card title={`${t("setup.staff")} (${d.staff.length})`}>
        {d.staff.length ? (
          <Table head={[t("setup.fullName"), t("setup.roles"), t("setup.campuses"), ""]}>
            {d.staff.map((m) => (
              <StaffRow key={m.userId} m={m} campuses={d.campuses} busy={busy}
                onCampuses={(campusIds, allCampuses) => send(`/v1/setup/staff/${m.userId}/campuses`, { campusIds, allCampuses }, t("setup.created"), "PUT")}
                onReset={() => send(`/v1/setup/staff/${m.userId}/mfa-reset`, {}, t("setup.mfaResetDone"))} />
            ))}
          </Table>
        ) : <Empty />}
      </Card>
      <Disclosure title={t("setup.invite")} icon="user">
        <InviteForm busy={busy} campuses={d.campuses} onSubmit={(b) => send("/v1/setup/staff", b, t("setup.invited"))} />
      </Disclosure>

      {sec.data && (
        <Card title={t("setup.security")}>
          <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-0.5 size-4" checked={sec.data.requireMfaPrivileged} disabled={busy || sec.data.enforcedByEnvironment}
              onChange={(e) => void send("/v1/organization/security", { requireMfaPrivileged: e.target.checked }, t("setup.created"), "PUT", () => sec.reload())} />
            <span>{t("setup.requireMfa")}</span>
          </label>
          {sec.data.enforcedByEnvironment && <p className="mt-2 text-sm text-slate-600">{t("setup.mfaEnforced")}</p>}
        </Card>
      )}
    </div>
  );
}

function FormRow({ children, onSubmit }: { children: ReactNode; onSubmit: (e: FormEvent) => void }) {
  return <form onSubmit={onSubmit} className="grid items-end gap-3 sm:grid-cols-2 lg:grid-cols-4">{children}</form>;
}

function CampusForm({ busy, onSubmit }: { busy: boolean; onSubmit: (b: unknown) => Promise<boolean> }) {
  const { t } = useSession();
  const [name, setName] = useState("");
  const [timezone, setTz] = useState("Europe/Belgrade");
  return (
    <FormRow onSubmit={async (e) => { e.preventDefault(); if (await onSubmit({ name, timezone })) setName(""); }}>
      <Field label={t("setup.name")}><Input required maxLength={120} value={name} onChange={(e) => setName(e.target.value)} /></Field>
      <Field label={t("setup.timezone")}><Input required value={timezone} onChange={(e) => setTz(e.target.value)} /></Field>
      <Button type="submit" disabled={busy}>{t("setup.addCampus")}</Button>
    </FormRow>
  );
}

function RoomForm({ busy, campuses, onSubmit }: { busy: boolean; campuses: Structure["campuses"]; onSubmit: (b: unknown) => Promise<boolean> }) {
  const { t } = useSession();
  const [f, setF] = useState({ campusId: "", name: "", capacity: "16", equipment: "" });
  return (
    <FormRow onSubmit={async (e) => {
      e.preventDefault();
      const ok = await onSubmit({ campusId: f.campusId || campuses[0]?.id, name: f.name, capacity: Number(f.capacity), equipment: f.equipment.split(",").map((x) => x.trim()).filter(Boolean) });
      if (ok) setF({ ...f, name: "", equipment: "" });
    }}>
      <Field label={t("setup.campus")}><Select value={f.campusId} onChange={(e) => setF({ ...f, campusId: e.target.value })}>{campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <Field label={t("setup.name")}><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label={t("setup.capacity")}><Input required type="number" min={1} max={500} value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} /></Field>
      <Field label={t("setup.equipment")}><Input value={f.equipment} onChange={(e) => setF({ ...f, equipment: e.target.value })} /></Field>
      <Button type="submit" disabled={busy || !campuses.length}>{t("setup.addRoom")}</Button>
    </FormRow>
  );
}

function ProgramForm({ busy, onSubmit }: { busy: boolean; onSubmit: (b: unknown) => Promise<boolean> }) {
  const { t } = useSession();
  const [f, setF] = useState({ code: "", name: "" });
  return (
    <FormRow onSubmit={async (e) => { e.preventDefault(); if (await onSubmit(f)) setF({ code: "", name: "" }); }}>
      <Field label={t("setup.code")}><Input required maxLength={12} pattern="[A-Za-z0-9-]{1,12}" value={f.code} onChange={(e) => setF({ ...f, code: e.target.value })} /></Field>
      <Field label={t("setup.name")}><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Button type="submit" disabled={busy}>{t("setup.addProgram")}</Button>
    </FormRow>
  );
}

function GroupForm({ busy, campuses, programs, onSubmit }: { busy: boolean; campuses: Structure["campuses"]; programs: Structure["programs"]; onSubmit: (b: unknown) => Promise<boolean> }) {
  const { t } = useSession();
  const [f, setF] = useState({ programId: "", campusId: "", name: "", capacity: "14", fee: "300", sessionsPerWeek: "2", sessionMinutes: "90" });
  return (
    <FormRow onSubmit={async (e) => {
      e.preventDefault();
      const ok = await onSubmit({
        programId: f.programId || programs[0]?.id, campusId: f.campusId || campuses[0]?.id, name: f.name, capacity: Number(f.capacity),
        feeCents: Math.round(Number(f.fee.replace(",", ".")) * 100), sessionsPerWeek: Number(f.sessionsPerWeek), sessionMinutes: Number(f.sessionMinutes),
      });
      if (ok) setF({ ...f, name: "" });
    }}>
      <Field label={t("setup.program")}><Select value={f.programId} onChange={(e) => setF({ ...f, programId: e.target.value })}>{programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
      <Field label={t("setup.campus")}><Select value={f.campusId} onChange={(e) => setF({ ...f, campusId: e.target.value })}>{campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
      <Field label={t("setup.name")}><Input required value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} /></Field>
      <Field label={t("setup.capacity")}><Input required type="number" min={1} max={500} value={f.capacity} onChange={(e) => setF({ ...f, capacity: e.target.value })} /></Field>
      <Field label={t("setup.fee")}><Input required inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value })} /></Field>
      <Field label={t("setup.sessionsPerWeek")}><Input required type="number" min={1} max={6} value={f.sessionsPerWeek} onChange={(e) => setF({ ...f, sessionsPerWeek: e.target.value })} /></Field>
      <Field label={t("setup.sessionMinutes")}><Input required type="number" min={30} max={360} step={15} value={f.sessionMinutes} onChange={(e) => setF({ ...f, sessionMinutes: e.target.value })} /></Field>
      <Button type="submit" disabled={busy || !campuses.length || !programs.length}>{t("setup.addGroup")}</Button>
    </FormRow>
  );
}

function CampusPicker({ campuses, value, all, onChange }: { campuses: Structure["campuses"]; value: string[]; all: boolean; onChange: (ids: string[], all: boolean) => void }) {
  const { t } = useSession();
  return (
    <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
      <legend className="sr-only">{t("setup.campuses")}</legend>
      <label className="flex items-center gap-1.5"><input type="checkbox" className="size-4" checked={all} onChange={(e) => onChange(value, e.target.checked)} />{t("setup.allCampuses")}</label>
      {campuses.map((c) => (
        <label key={c.id} className="flex items-center gap-1.5">
          <input type="checkbox" className="size-4" disabled={all} checked={value.includes(c.id)}
            onChange={(e) => onChange(e.target.checked ? [...value, c.id] : value.filter((x) => x !== c.id), all)} />{c.name}
        </label>
      ))}
    </fieldset>
  );
}

function InviteForm({ busy, campuses, onSubmit }: { busy: boolean; campuses: Structure["campuses"]; onSubmit: (b: unknown) => Promise<boolean> }) {
  const { t } = useSession();
  const [f, setF] = useState({ email: "", fullName: "", roles: ["teacher"] as string[], campusIds: [] as string[], allCampuses: false });
  return (
    <form className="flex flex-col gap-3" onSubmit={async (e) => {
      e.preventDefault();
      if (await onSubmit(f)) setF({ email: "", fullName: "", roles: ["teacher"], campusIds: [], allCampuses: false });
    }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t("setup.fullName")}><Input required value={f.fullName} onChange={(e) => setF({ ...f, fullName: e.target.value })} /></Field>
        <Field label={t("setup.email")}><Input required type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></Field>
      </div>
      <fieldset className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <legend className="mb-1 text-[13px] font-medium text-slate-700">{t("setup.roles")}</legend>
        {ROLES.map((r) => (
          <label key={r} className="flex items-center gap-1.5">
            <input type="checkbox" className="size-4" checked={f.roles.includes(r)}
              onChange={(e) => setF({ ...f, roles: e.target.checked ? [...f.roles, r] : f.roles.filter((x) => x !== r) })} />{t(`role.${r}` as never)}
          </label>
        ))}
      </fieldset>
      <div>
        <p className="mb-1 text-[13px] font-medium text-slate-700">{t("setup.campuses")}</p>
        <CampusPicker campuses={campuses} value={f.campusIds} all={f.allCampuses} onChange={(campusIds, allCampuses) => setF({ ...f, campusIds, allCampuses })} />
        <p className="mt-1 text-xs text-slate-600">{t("setup.campusHint")}</p>
      </div>
      <div><Button type="submit" disabled={busy || !f.roles.length}>{t("setup.invite")}</Button></div>
    </form>
  );
}

function StaffRow({ m, campuses, busy, onCampuses, onReset }: {
  m: Structure["staff"][number]; campuses: Structure["campuses"]; busy: boolean;
  onCampuses: (ids: string[], all: boolean) => Promise<boolean>; onReset: () => Promise<boolean>;
}) {
  const { t } = useSession();
  const [ids, setIds] = useState(m.campusIds);
  const [all, setAll] = useState(m.allCampuses);
  const changed = all !== m.allCampuses || ids.slice().sort().join() !== m.campusIds.slice().sort().join();
  return (
    <tr>
      <td>
        <div className="font-medium">{m.fullName}</div>
        <div className="text-xs text-slate-600">{m.email}</div>
        <div className="mt-1 flex flex-wrap gap-1">
          {m.invitationPending && <Badge tone="amber">{t("setup.pending")}</Badge>}
          <Badge tone={m.mfaEnabled ? "green" : "slate"}>{t(m.mfaEnabled ? "setup.mfaOn" : "setup.mfaOff")}</Badge>
        </div>
      </td>
      <td>{m.roles.map((r) => t(`role.${r}` as never)).join(", ")}</td>
      <td>
        {m.roles.includes("org_admin") ? "—" : (
          <div className="flex flex-col gap-2">
            <CampusPicker campuses={campuses} value={ids} all={all} onChange={(i, a) => { setIds(i); setAll(a); }} />
            {changed && <div><Button variant="secondary" disabled={busy} onClick={() => void onCampuses(ids, all)}>{t("setup.saveCampuses")}</Button></div>}
          </div>
        )}
      </td>
      <td>{m.mfaEnabled && <Button variant="ghost" disabled={busy} onClick={() => void onReset()}>{t("setup.mfaReset")}</Button>}</td>
    </tr>
  );
}
