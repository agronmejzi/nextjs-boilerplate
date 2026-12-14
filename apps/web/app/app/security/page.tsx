"use client";

import { useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Loading, PageTitle, useFormat } from "@/components/ui";

interface SessionRow { id: string; createdAt: string; userAgent: string | null; current: boolean }

export default function SecurityPage() {
  const { t, me, refresh } = useSession();
  const fmt = useFormat();
  const sessions = useApi<SessionRow[]>("/v1/auth/sessions");
  const [enroll, setEnroll] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const required = typeof window !== "undefined" && window.location.search.includes("required=1");
  const start = async () => { setError(null); try { setEnroll(await api("/v1/auth/mfa/enroll", { body: {} })); } catch (e) { setError((e as Error).message); } };
  const activate = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    try { await api("/v1/auth/mfa/activate", { body: { code } }); setEnroll(null); await refresh(); sessions.reload(); } catch (err) { setError((err as Error).message); }
  };
  const revoke = async (id: string) => { setError(null); try { await api(`/v1/auth/sessions/${id}/revoke`, { body: {} }); sessions.reload(); } catch (e) { setError((e as Error).message); } };
  return (
    <div className="flex flex-col gap-4">
      <PageTitle>{t("nav.security")}</PageTitle>
      {required && !me?.mfaEnabled && <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">{t("mfa.required")}</div>}
      {error && <ErrorBox message={error} />}
      <Card title={<>{t("mfa.title")} <Badge tone={me?.mfaEnabled ? "green" : "slate"}>{me?.mfaEnabled ? t("mfa.enabled") : t("mfa.disabled")}</Badge></>}>
        {!me?.mfaEnabled && !enroll && <Button onClick={() => void start()}>{t("mfa.start")}</Button>}
        {enroll && (
          <form onSubmit={activate} className="flex flex-col gap-3">
            <p className="text-sm text-slate-700">{t("mfa.secretHint")}</p>
            <code className="break-all rounded bg-slate-100 p-2 font-mono text-sm">{enroll.secret.match(/.{1,4}/g)?.join(" ")}</code>
            <a className="text-sm text-blue-800 underline" href={enroll.otpauthUrl}>otpauth://</a>
            <Field label={t("mfa.code")}><Input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required value={code} onChange={(e) => setCode(e.target.value)} /></Field>
            <Button type="submit">{t("mfa.activate")}</Button>
          </form>
        )}
      </Card>
      <Card title={t("sessions.title")}>
        {sessions.loading && !sessions.data && <Loading />}
        {sessions.error && <ErrorBox message={sessions.error} onRetry={sessions.reload} />}
        <ul className="flex flex-col gap-2 text-sm">
          {sessions.data?.map((s) => (
            <li key={s.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line p-2">
              <span>{fmt.dateTime(s.createdAt)} · <span className="text-slate-600">{s.userAgent?.slice(0, 60) ?? "—"}</span></span>
              {s.current ? <Badge tone="blue">{t("sessions.current")}</Badge> : <Button variant="secondary" onClick={() => void revoke(s.id)}>{t("sessions.revoke")}</Button>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}
