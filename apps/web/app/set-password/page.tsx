"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Button, ErrorBox, Field, Input } from "@/components/ui";
import { LocaleSwitch } from "@/components/shell";

export default function SetPasswordPage() {
  const { t } = useSession();
  const [token, setToken] = useState("");
  const [pw, setPw] = useState("");
  const [pw2, setPw2] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    setToken(new URLSearchParams(window.location.search).get("token") ?? "");
    // Remove the token from the address bar and history once read.
    window.history.replaceState(null, "", "/set-password");
  }, []);
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (pw !== pw2) { setError(t("setpw.mismatch")); return; }
    setError(null);
    try { await api("/v1/auth/set-password", { body: { token, password: pw } }); setDone(true); } catch (err) { setError((err as Error).message); }
  }
  return (
    <div className="flex min-h-screen items-center justify-center p-4">
      <div className="w-full max-w-sm">
        <div className="mb-4 flex justify-end"><LocaleSwitch /></div>
        {done ? (
          <div role="status" className="rounded-lg border border-green-200 bg-green-50 p-6 text-sm">
            {t("setpw.done")} <Link className="font-semibold text-blue-800 underline" href="/login">{t("login.submit")}</Link>
          </div>
        ) : (
          <form onSubmit={submit} className="flex flex-col gap-4 rounded-lg border border-slate-200 bg-white p-6 shadow-sm">
            <h1 className="text-xl font-bold">{t("setpw.title")}</h1>
            <Field label={t("setpw.new")}><Input type="password" autoComplete="new-password" minLength={10} required value={pw} onChange={(e) => setPw(e.target.value)} /></Field>
            <Field label={t("setpw.repeat")}><Input type="password" autoComplete="new-password" minLength={10} required value={pw2} onChange={(e) => setPw2(e.target.value)} /></Field>
            {error && <ErrorBox message={error} />}
            <Button type="submit" disabled={!token}>{t("common.save")}</Button>
          </form>
        )}
      </div>
    </div>
  );
}
