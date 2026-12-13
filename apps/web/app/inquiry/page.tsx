"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Button, ErrorBox, Field, Input } from "@/components/ui";
import { LocaleSwitch } from "@/components/shell";

/** Public inquiry form for a school's website (requirement 34). The link's key picks the school. */
export default function InquiryPage() {
  const { t } = useSession();
  const [formKey, setFormKey] = useState<string | null>(null);
  const [v, setV] = useState({ firstName: "", lastName: "", email: "", phone: "", message: "", website: "" });
  const [consent, setConsent] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { setFormKey(new URLSearchParams(window.location.search).get("k")); }, []);
  const on = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const campaign = new URLSearchParams(window.location.search).get("utm_campaign") ?? undefined;
      await api("/v1/public/leads", { body: { ...v, formKey, campaign, consentContact: consent } });
      setSent(true);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <main className="mx-auto flex min-h-screen max-w-lg flex-col gap-4 p-6">
      <div className="flex justify-end"><LocaleSwitch /></div>
      <h1 className="text-2xl font-semibold">{t("inq.title")}</h1>
      <p className="text-sm text-slate-700">{t("inq.sub")}</p>
      {formKey === "" || (formKey === null && typeof window !== "undefined" && !window.location.search.includes("k=")) ? <ErrorBox message={t("inq.missingKey")} /> : null}
      {sent ? (
        <div role="status" className="rounded-md border border-green-300 bg-green-50 p-4">{t("inq.thanks")}</div>
      ) : (
        <form onSubmit={submit} className="flex flex-col gap-3" aria-label={t("inq.title")}>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t("adm.firstName")}><Input required value={v.firstName} onChange={on("firstName")} autoComplete="given-name" /></Field>
            <Field label={t("adm.lastName")}><Input value={v.lastName} onChange={on("lastName")} autoComplete="family-name" /></Field>
          </div>
          <Field label={t("adm.phone")}><Input value={v.phone} onChange={on("phone")} type="tel" autoComplete="tel" placeholder="044 123 456" /></Field>
          <Field label={t("adm.email")}><Input value={v.email} onChange={on("email")} type="email" autoComplete="email" /></Field>
          <Field label={t("adm.message")}><Input value={v.message} onChange={on("message")} /></Field>
          {/* Hidden from people; bots fill it. */}
          <div aria-hidden="true" className="absolute -left-[9999px]"><label>Website<input tabIndex={-1} autoComplete="off" value={v.website} onChange={on("website")} /></label></div>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" required checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1" /> {t("inq.consent")}</label>
          {error && <ErrorBox message={error} />}
          <Button type="submit" disabled={busy || !formKey}>{t("inq.send")}</Button>
        </form>
      )}
    </main>
  );
}
