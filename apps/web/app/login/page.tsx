"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { LoginResponse, Me } from "@edu/shared";
import { api, storage } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Button, ErrorBox, Field, Input } from "@/components/ui";
import { LocaleSwitch } from "@/components/shell";

const DEMO = [
  ["admin@scantech.test", "role.org_admin"],
  ["manager@scantech.test", "role.manager"],
  ["teacher@scantech.test", "role.teacher"],
  ["finance@scantech.test", "role.finance"],
  ["guardian@scantech.test", "role.guardian"],
] as const;

export default function LoginPage() {
  const { t, refresh } = useSession();
  const router = useRouter();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [mfaToken, setMfaToken] = useState<string | null>(null);
  const [code, setCode] = useState("");

  async function finish(token: string, me: Me) {
    storage.token = token;
    storage.orgId = me.memberships[0]?.orgId ?? null;
    await refresh();
    router.push("/app");
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    if (!mfaToken) return;
    setBusy(true); setError(null);
    storage.token = mfaToken;
    try {
      const r = await api<{ me: Me }>("/v1/auth/mfa/verify", { body: { code } });
      await finish(mfaToken, r.me);
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  }

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<LoginResponse>("/v1/auth/login", { body: { email, password } });
      if (r.mfaRequired || !r.me) { setMfaToken(r.token); return; }
      await finish(r.token, r.me);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-4 flex justify-end"><LocaleSwitch /></div>
        {mfaToken ? (
          <form onSubmit={verify} className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
            <h1 className="text-xl font-bold">{t("mfa.title")}</h1>
            <Field label={t("mfa.code")}><Input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" required autoFocus value={code} onChange={(e) => setCode(e.target.value)} /></Field>
            {error && <ErrorBox message={error} />}
            <Button type="submit" disabled={busy}>{t("mfa.verify")}</Button>
          </form>
        ) : (
        <form onSubmit={submit} className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
          <h1 className="text-xl font-bold">{t("login.title")}</h1>
          <Field label={t("login.email")}><Input type="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} /></Field>
          <Field label={t("login.password")}><Input type="password" autoComplete="current-password" required value={password} onChange={(e) => setPassword(e.target.value)} /></Field>
          {error && <ErrorBox message={error} />}
          <Button type="submit" disabled={busy}>{t("login.submit")}</Button>
        </form>
        )}
        <div className="mt-4 rounded-lg border border-dashed border-slate-300 p-4 text-sm">
          <p className="mb-2 text-slate-700">{t("login.demo")}</p>
          <ul className="flex flex-col gap-1">
            {DEMO.map(([e, r]) => (
              <li key={e}>
                <button type="button" className="text-blue-800 hover:underline" onClick={() => { setEmail(e); setPassword("Demo1234!"); }}>
                  {t(r)}: {e}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </div>
  );
}
