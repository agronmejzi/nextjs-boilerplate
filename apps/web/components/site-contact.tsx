"use client";

import { useState, type FormEvent } from "react";
import { API_URL } from "@/lib/api";

const L = {
  sq: { name: "Emri", email: "Email", phone: "Telefoni", program: "Kursi që ju intereson", message: "Mesazhi", consent: "Pajtohem që shkolla të më kontaktojë për këtë kërkesë.", send: "Dërgo", sent: "Faleminderit! Do t'ju kontaktojmë së shpejti.", any: "Çdo kurs" },
  en: { name: "Name", email: "Email", phone: "Phone", program: "Course you are interested in", message: "Message", consent: "I agree that the school may contact me about this request.", send: "Send", sent: "Thank you! We will contact you soon.", any: "Any course" },
};

/** The site's contact form feeds the school's admissions inbox (requirement 34) through the public lead endpoint. */
export function ContactForm({ formKey, programs, locale, color }: { formKey: string; programs: { id: string; name: string }[]; locale: "sq" | "en"; color: string }) {
  const t = L[locale];
  const [f, setF] = useState({ firstName: "", email: "", phone: "", programId: "", message: "", consent: false, website: "" });
  const [state, setState] = useState<"idle" | "sent" | string>("idle");
  async function submit(ev: FormEvent) {
    ev.preventDefault();
    const res = await fetch(`${API_URL}/v1/public/leads`, { method: "POST", headers: { "content-type": "application/json" },
      body: JSON.stringify({ formKey, firstName: f.firstName, email: f.email || undefined, phone: f.phone || undefined, programId: f.programId || undefined, message: f.message || undefined, campaign: "website", consentContact: f.consent, website: f.website }) });
    setState(res.ok ? "sent" : ((await res.json().catch(() => null))?.error?.message ?? res.statusText));
  }
  if (state === "sent") return <p role="status" className="rounded bg-green-50 p-3 text-green-900">{t.sent}</p>;
  const field = "rounded-md border border-slate-300 px-3 py-2 text-sm";
  return (
    <form onSubmit={submit} className="grid max-w-2xl gap-3 sm:grid-cols-2">
      <label className="flex flex-col gap-1 text-sm">{t.name}<input className={field} required value={f.firstName} onChange={(e) => setF({ ...f, firstName: e.target.value })} /></label>
      <label className="flex flex-col gap-1 text-sm">{t.email}<input className={field} type="email" value={f.email} onChange={(e) => setF({ ...f, email: e.target.value })} /></label>
      <label className="flex flex-col gap-1 text-sm">{t.phone}<input className={field} value={f.phone} onChange={(e) => setF({ ...f, phone: e.target.value })} /></label>
      <label className="flex flex-col gap-1 text-sm">{t.program}<select className={field} value={f.programId} onChange={(e) => setF({ ...f, programId: e.target.value })}><option value="">{t.any}</option>{programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</select></label>
      <label className="flex flex-col gap-1 text-sm sm:col-span-2">{t.message}<textarea className={field} rows={3} value={f.message} onChange={(e) => setF({ ...f, message: e.target.value })} /></label>
      <input type="text" name="website" tabIndex={-1} autoComplete="off" aria-hidden="true" className="hidden" value={f.website} onChange={(e) => setF({ ...f, website: e.target.value })} />
      <label className="flex items-start gap-2 text-sm sm:col-span-2"><input type="checkbox" required checked={f.consent} onChange={(e) => setF({ ...f, consent: e.target.checked })} />{t.consent}</label>
      <div><button type="submit" className="rounded-md px-5 py-2 font-medium text-white" style={{ backgroundColor: color }}>{t.send}</button></div>
      {state !== "idle" && <p role="alert" className="text-sm text-red-800 sm:col-span-2">{state}</p>}
    </form>
  );
}
