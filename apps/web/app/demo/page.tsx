"use client";

import { useState, type FormEvent } from "react";
import { API_URL } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Button, Field, Input } from "@/components/ui";
import { MarketingFrame } from "@/components/marketing";

/** Demo request (requirement 47): stored for the platform owner, who onboards the school from the console. */
export default function DemoPage() {
  const { t } = useSession();
  const [f, setF] = useState({ schoolName: "", contactName: "", email: "", phone: "", country: "Kosovë", students: "", institutionType: "", message: "", consent: false, website: "" });
  const [state, setState] = useState<"idle" | "sent" | string>("idle");
  async function submit(ev: FormEvent) {
    ev.preventDefault();
    const plan = new URLSearchParams(window.location.search).get("plan");
    const res = await fetch(`${API_URL}/v1/public/demo-requests`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({
      schoolName: f.schoolName, contactName: f.contactName, email: f.email, phone: f.phone || undefined, country: f.country, students: f.students ? Number(f.students) : undefined,
      institutionType: f.institutionType || undefined, message: `${plan ? `[${plan}] ` : ""}${f.message}`, consentContact: f.consent, website: f.website }) });
    setState(res.ok ? "sent" : ((await res.json().catch(() => null))?.error?.message ?? res.statusText));
  }
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  return (
    <MarketingFrame>
      <h1 className="py-8 text-3xl font-bold">{t("mk.demoTitle")}</h1>
      {state === "sent" ? <p role="status" className="rounded bg-green-50 p-4 text-green-900">{t("mk.demoSent")}</p> : (
        <form onSubmit={submit} className="grid max-w-2xl gap-3 sm:grid-cols-2">
          <Field label={t("mk.schoolName")}><Input required value={f.schoolName} onChange={set("schoolName")} /></Field>
          <Field label={t("mk.contactName")}><Input required value={f.contactName} onChange={set("contactName")} /></Field>
          <Field label="Email"><Input type="email" required value={f.email} onChange={set("email")} /></Field>
          <Field label={t("mk.phone")}><Input value={f.phone} onChange={set("phone")} /></Field>
          <Field label={t("mk.country")}><Input required value={f.country} onChange={set("country")} /></Field>
          <Field label={t("mk.studentsCount")}><Input type="number" min={1} value={f.students} onChange={set("students")} /></Field>
          <Field label={t("mk.institutionType")}><Input value={f.institutionType} onChange={set("institutionType")} /></Field>
          <div className="sm:col-span-2"><Field label={t("mk.message")}><textarea className="rounded-md border border-slate-300 px-3 py-2 text-sm" rows={3} value={f.message} onChange={set("message")} /></Field></div>
          <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={f.website} onChange={set("website")} />
          <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" required checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} />{t("mk.consent")}</label>
          <div><Button type="submit">{t("mk.send")}</Button></div>
          {state !== "idle" && <p role="alert" className="text-sm text-red-800 sm:col-span-2">{state}</p>}
        </form>
      )}
    </MarketingFrame>
  );
}
