"use client";

import { useState, type FormEvent } from "react";
import type { Campus, MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Select, useFormat } from "@/components/ui";

export interface Announcement {
  id: string; kind: string; audience: string; title: string; body: string; startsAt: string | null; endsAt: string | null;
  important: boolean; requiresAck: boolean; rsvp: boolean; createdAt: string; campusName: string | null;
  acknowledgedAt: string | null; myRsvp: "yes" | "no" | "maybe" | null; ackCount?: number; rsvpYes?: number;
}

const KINDS = ["announcement", "event", "meeting", "training", "policy", "decision", "emergency", "trip", "contest", "sports", "cultural", "test"] as const;

export function AnnouncementList({ all = false, title }: { all?: boolean; title?: string }) {
  const { t } = useSession();
  const fmt = useFormat();
  const list = useApi<Announcement[]>(`/v1/announcements${all ? "?all=1" : ""}`);
  const [open, setOpen] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const respond = async (id: string, body: object) => {
    setError(null);
    try { await api(`/v1/announcements/${id}/respond`, { body }); list.reload(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <Card title={title ?? t("ann.title")}>
      {error && <div className="mb-3"><ErrorBox message={error} /></div>}
      {list.data && list.data.length === 0 && <Empty />}
      <ul className="flex flex-col gap-2">
        {list.data?.map((a) => (
          <li key={a.id} className={`rounded-md border p-3 text-sm ${a.kind === "emergency" ? "border-red-300 bg-red-50" : a.important ? "border-amber-300 bg-amber-50" : "border-slate-200"}`}>
            <div className="flex flex-wrap items-center gap-2">
              <Badge tone={a.kind === "emergency" ? "red" : "blue"}>{t(`ann.kind.${a.kind}` as MessageKey)}</Badge>
              {all && <Badge>{t(`ann.aud.${a.audience}` as MessageKey)}</Badge>}
              <span className="font-semibold">{a.title}</span>
              <span className="ml-auto text-xs text-slate-600">{a.startsAt ? fmt.dateTime(a.startsAt) : fmt.dateTime(a.createdAt)}{a.campusName ? ` · ${a.campusName}` : ""}</span>
            </div>
            <p className="mt-1 whitespace-pre-line text-slate-800">{a.body}</p>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {a.requiresAck && (a.acknowledgedAt
                ? <Badge tone="green">✓ {t("ann.acked")}</Badge>
                : <Button onClick={() => void respond(a.id, { acknowledge: true })}>{t("ann.ack")}</Button>)}
              {a.rsvp && (["yes", "no", "maybe"] as const).map((r) => (
                <Button key={r} variant={a.myRsvp === r ? "primary" : "secondary"} aria-pressed={a.myRsvp === r} onClick={() => void respond(a.id, { rsvp: r })}>
                  {t(r === "yes" ? "ann.rsvpYes" : r === "no" ? "ann.rsvpNo" : "ann.rsvpMaybe")}
                </Button>
              ))}
              {a.ackCount !== undefined && (a.requiresAck || a.rsvp) && (
                <Button variant="ghost" onClick={() => setOpen(open === a.id ? null : a.id)}>
                  {t("ann.responses")}: {a.ackCount} ✓{a.rsvp ? ` · ${a.rsvpYes} ${t("ann.rsvpYes")}` : ""}
                </Button>
              )}
            </div>
            {open === a.id && <Responses id={a.id} />}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Responses({ id }: { id: string }) {
  const { t } = useSession();
  const fmt = useFormat();
  const r = useApi<{ name: string; acknowledgedAt: string | null; rsvp: string | null }[]>(`/v1/announcements/${id}/responses`);
  if (!r.data) return null;
  if (!r.data.length) return <Empty />;
  return (
    <ul className="mt-2 text-xs text-slate-700">
      {r.data.map((x) => (
        <li key={x.name}>{x.name}: {x.acknowledgedAt ? `✓ ${fmt.dateTime(x.acknowledgedAt)}` : "–"}{x.rsvp ? ` · RSVP ${t(x.rsvp === "yes" ? "ann.rsvpYes" : x.rsvp === "no" ? "ann.rsvpNo" : "ann.rsvpMaybe")}` : ""}</li>
      ))}
    </ul>
  );
}

export function AnnouncementForm({ onDone }: { onDone: () => void }) {
  const { t } = useSession();
  const catalog = useApi<{ campuses: Campus[] }>("/v1/catalog");
  const empty = { kind: "announcement", audience: "everyone", title: "", body: "", campusId: "", startsAt: "", important: false, requiresAck: false, rsvp: false };
  const [f, setF] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null); setDone(false);
    try {
      await api("/v1/announcements", { body: {
        kind: f.kind, audience: f.audience, title: f.title, body: f.body, campusId: f.campusId || undefined,
        startsAt: f.startsAt ? new Date(f.startsAt).toISOString() : undefined, important: f.important, requiresAck: f.requiresAck, rsvp: f.rsvp,
      } });
      setF(empty); setDone(true); onDone();
    } catch (err) {
      setError((err as Error).message);
    }
  };
  const check = (k: "important" | "requiresAck" | "rsvp") => (
    <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.checked })} /> {t(`ann.${k}` as MessageKey)}</label>
  );
  return (
    <Card title={t("ann.new")}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t("ann.kind")}>
          <Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}>
            {KINDS.map((k) => <option key={k} value={k}>{t(`ann.kind.${k}` as MessageKey)}</option>)}
          </Select>
        </Field>
        {f.kind === "emergency" && <p role="note" className="rounded-md bg-red-50 p-2 text-xs text-red-900">{t("ann.emergencyHint")}</p>}
        <Field label={t("ann.audience")}>
          <Select value={f.audience} onChange={(e) => setF({ ...f, audience: e.target.value })}>
            {["everyone", "guardians", "teachers", "staff"].map((a) => <option key={a} value={a}>{t(`ann.aud.${a}` as MessageKey)}</option>)}
          </Select>
        </Field>
        <Field label={t("students.campus")}>
          <Select value={f.campusId} onChange={(e) => setF({ ...f, campusId: e.target.value })}>
            <option value="">{t("dash.allCampuses")}</option>
            {catalog.data?.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
        </Field>
        <Field label={t("ann.titleField")}><Input required minLength={2} value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
        <Field label={t("ann.body")}>
          <textarea required className="min-h-24 rounded-md border border-slate-300 px-3 py-2 text-sm" value={f.body} onChange={(e) => setF({ ...f, body: e.target.value })} />
        </Field>
        <Field label={t("ann.startsAt")}><Input type="datetime-local" value={f.startsAt} onChange={(e) => setF({ ...f, startsAt: e.target.value })} /></Field>
        {check("important")}{check("requiresAck")}{check("rsvp")}
        {error && <ErrorBox message={error} />}
        {done && <p role="status" className="text-sm text-green-800">✓ {t("nc.saved")}</p>}
        <Button type="submit" variant={f.kind === "emergency" ? "danger" : "primary"}>{t("ann.publish")}</Button>
      </form>
    </Card>
  );
}
