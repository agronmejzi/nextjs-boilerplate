"use client";

import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  ageOn, fitsAvailability, ADULT_AGE,
  type ApplicationPatch, type ApplicationView, type AvailabilitySlot, type EnrollmentOptions, type MessageKey,
} from "@edu/shared";
import { API_URL, ApiRequestError } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Money, Select, useFormat } from "@/components/ui";
import { LocaleSwitch } from "@/components/shell";

type Step = "student" | "guardian" | "course" | "documents" | "contract" | "payment" | "done";
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date());
const WD_SQ = ["E hënë", "E martë", "E mërkurë", "E enjte", "E premte", "E shtunë", "E diel"];
const WD_EN = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

/** Calls the public enrollment API with the application token (never the staff session). */
async function call<T>(path: string, token: string | null, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const headers: Record<string, string> = {};
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (token) headers["x-application-token"] = token;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { method: init.method ?? (init.body !== undefined ? "POST" : "GET"), headers, body: init.body !== undefined ? JSON.stringify(init.body) : undefined });
  } catch {
    throw new ApiRequestError(0, "network", "Cannot reach the server. Check your connection and try again.");
  }
  const text = await res.text();
  const data = text ? JSON.parse(text) : null;
  if (!res.ok) throw new ApiRequestError(res.status, data?.error?.code ?? "http_error", data?.error?.message ?? res.statusText, data?.error?.details);
  return data as T;
}

const fileToBase64 = (f: File) => new Promise<string>((resolve, reject) => {
  const r = new FileReader();
  r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
  r.onerror = () => reject(r.error);
  r.readAsDataURL(f);
});

/** Requirement 35: public online enrollment wizard. */
export default function EnrollPage() {
  const { t } = useSession();
  const [formKey, setFormKey] = useState<string | null>(null);
  const [options, setOptions] = useState<EnrollmentOptions | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [app, setApp] = useState<ApplicationView | null>(null);
  const [code, setCode] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const storeKey = formKey ? `edu.application.${formKey}` : null;

  useEffect(() => {
    const k = new URLSearchParams(window.location.search).get("k");
    setFormKey(k ?? "");
    if (!k) return;
    call<EnrollmentOptions>(`/v1/public/enrollment/options?k=${encodeURIComponent(k)}`, null).then(setOptions).catch((e) => setError((e as Error).message));
    const saved = localStorage.getItem(`edu.application.${k}`);
    if (saved) {
      const { id, token: tk } = JSON.parse(saved) as { id: string; token: string };
      call<ApplicationView>(`/v1/public/enrollment/applications/${id}`, tk)
        .then((a) => { setToken(tk); setApp(a); })
        .catch(() => localStorage.removeItem(`edu.application.${k}`));
    }
  }, []);

  const keep = (a: ApplicationView, tk: string) => {
    setApp(a); setToken(tk);
    if (storeKey) localStorage.setItem(storeKey, JSON.stringify({ id: a.id, token: tk }));
  };
  const run = async (fn: () => Promise<void>) => { setError(null); try { await fn(); } catch (e) { setError((e as Error).message); } };

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-4 p-6">
      <div className="flex items-center justify-between">
        <div className="text-sm font-semibold text-slate-700">{options?.school}</div>
        <LocaleSwitch />
      </div>
      <h1 className="text-2xl font-semibold">{t("enr.title")}</h1>
      <p className="text-sm text-slate-700">{t("enr.sub")}</p>
      {formKey === "" && <ErrorBox message={t("enr.missingKey")} />}
      {error && <ErrorBox message={error} />}
      {code && (
        <div role="status" className="rounded-md border border-blue-300 bg-blue-50 p-3 text-sm">
          {t("enr.codeNote")} <span className="ml-1 font-mono text-lg font-semibold tracking-widest" data-testid="resume-code">{code}</span>
        </div>
      )}
      {formKey && options && !app && <StartOrResume formKey={formKey} onStarted={(a, tk, c) => { keep(a, tk); setCode(c); }} onError={setError} />}
      {app && token && options && <Wizard app={app} token={token} options={options} onChange={(a) => keep(a, token)} run={run} />}
    </main>
  );
}

function StartOrResume({ formKey, onStarted, onError }: { formKey: string; onStarted: (a: ApplicationView, token: string, code: string | null) => void; onError: (m: string | null) => void }) {
  const { t } = useSession();
  const [v, setV] = useState({ email: "", phone: "", website: "" });
  const [consent, setConsent] = useState(false);
  const [r, setR] = useState({ email: "", code: "" });
  const start = async (e: FormEvent) => {
    e.preventDefault(); onError(null);
    try {
      const res = await call<{ token: string; code: string; application: ApplicationView }>("/v1/public/enrollment/applications", null, { body: { ...v, formKey, consentContact: consent } });
      onStarted(res.application, res.token, res.code);
    } catch (err) { onError((err as Error).message); }
  };
  const resume = async (e: FormEvent) => {
    e.preventDefault(); onError(null);
    try {
      const res = await call<{ token: string; application: ApplicationView }>("/v1/public/enrollment/resume", null, { body: { ...r, formKey } });
      onStarted(res.application, res.token, null);
    } catch (err) { onError((err as Error).message); }
  };
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <Card title={t("enr.start")}>
        <form onSubmit={start} className="flex flex-col gap-2" aria-label={t("enr.start")}>
          <Field label={t("enr.email")}><Input type="email" required value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
          <Field label={t("enr.phone")}><Input type="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} placeholder="044 123 456" /></Field>
          <div aria-hidden="true" className="absolute -left-[9999px]"><input tabIndex={-1} autoComplete="off" value={v.website} onChange={(e) => setV({ ...v, website: e.target.value })} /></div>
          <label className="flex items-start gap-2 text-sm"><input type="checkbox" required checked={consent} onChange={(e) => setConsent(e.target.checked)} className="mt-1" /> {t("enr.consent")}</label>
          <Button type="submit">{t("enr.start")}</Button>
        </form>
      </Card>
      <Card title={t("enr.resumeTitle")}>
        <form onSubmit={resume} className="flex flex-col gap-2" aria-label={t("enr.resumeTitle")}>
          <Field label={t("enr.email")}><Input type="email" required value={r.email} onChange={(e) => setR({ ...r, email: e.target.value })} /></Field>
          <Field label={t("enr.code")}><Input required value={r.code} onChange={(e) => setR({ ...r, code: e.target.value })} className="font-mono uppercase" /></Field>
          <Button type="submit" variant="secondary">{t("enr.resume")}</Button>
        </form>
      </Card>
    </div>
  );
}

function Wizard({ app, token, options, onChange, run }: { app: ApplicationView; token: string; options: EnrollmentOptions; onChange: (a: ApplicationView) => void; run: (fn: () => Promise<void>) => Promise<void> }) {
  const { t } = useSession();
  const d = app.data;
  const minor = d.student ? ageOn(d.student.dateOfBirth, today()) < ADULT_AGE : null;
  const steps: Step[] = ["student", ...(minor === false ? [] : (["guardian"] as Step[])), "course", "documents", "contract", "payment", "done"];
  const initial = (app.status !== "draft" ? "done" : (steps.includes(app.step as Step) ? app.step : "student")) as Step;
  const [step, setStep] = useState<Step>(initial);
  const base = `/v1/public/enrollment/applications/${app.id}`;
  const save = (patch: ApplicationPatch, next?: Step) => run(async () => {
    const a = await call<ApplicationView>(base, token, { method: "PATCH", body: { ...patch, ...(next ? { step: next } : {}) } });
    onChange(a);
    if (next) setStep(next);
  });
  const go = (s: Step) => setStep(s);
  const idx = steps.indexOf(step);
  return (
    <div className="flex flex-col gap-4">
      <ol className="flex flex-wrap gap-2 text-xs" aria-label={t("enr.title")}>
        {steps.map((s, i) => (
          <li key={s}><Badge tone={i === idx ? "blue" : i < idx ? "green" : "slate"}>{i + 1}. {t(`enr.step.${s}` as MessageKey)}</Badge></li>
        ))}
        <li className="ml-auto text-slate-600">{t("enr.number")} {app.number}</li>
      </ol>
      {step === "student" && <StudentStep app={app} onSave={(student) => {
        const isMinor = ageOn(student.dateOfBirth, today()) < ADULT_AGE;
        return save({ student, ...(isMinor ? {} : { guardian: null }) }, isMinor ? "guardian" : "course");
      }} />}
      {step === "guardian" && <GuardianStep app={app} onBack={() => go("student")} onSave={(guardian) => save({ guardian }, "course")} />}
      {step === "course" && <CourseStep app={app} options={options} onBack={() => go(minor ? "guardian" : "student")} onSave={(preferences, installments) => save({ preferences, installments }, "documents")} />}
      {step === "documents" && <DocumentsStep app={app} token={token} run={run} onChange={onChange} onBack={() => go("course")} onNext={() => save({}, "contract")} />}
      {step === "contract" && <ContractStep app={app} token={token} run={run} onChange={onChange} onBack={() => go("documents")} onNext={() => setStep("payment")} />}
      {step === "payment" && <PaymentStep app={app} token={token} run={run} onChange={(a) => { onChange(a); setStep("done"); }} onBack={() => go("contract")} />}
      {step === "done" && <DoneStep app={app} token={token} run={run} onChange={onChange} />}
    </div>
  );
}

function Nav({ onBack, submit = true, label }: { onBack?: () => void; submit?: boolean; label?: string }) {
  const { t } = useSession();
  return (
    <div className="mt-3 flex justify-between">
      {onBack ? <Button type="button" variant="secondary" onClick={onBack}>{t("enr.back")}</Button> : <span />}
      {submit && <Button type="submit">{label ?? t("enr.next")}</Button>}
    </div>
  );
}

function StudentStep({ app, onSave }: { app: ApplicationView; onSave: (s: NonNullable<ApplicationPatch["student"]>) => void }) {
  const { t } = useSession();
  const [v, setV] = useState({ firstName: "", lastName: "", dateOfBirth: "", email: "", phone: "", ...app.data.student });
  const minor = v.dateOfBirth ? ageOn(v.dateOfBirth, today()) < ADULT_AGE : null;
  return (
    <Card title={t("enr.step.student")}>
      <form aria-label={t("enr.step.student")} onSubmit={(e) => { e.preventDefault(); onSave({ firstName: v.firstName, lastName: v.lastName, dateOfBirth: v.dateOfBirth, email: v.email || undefined, phone: v.phone || undefined }); }}>
        <div className="grid gap-2 md:grid-cols-2">
          <Field label={t("adm.firstName")}><Input required value={v.firstName} onChange={(e) => setV({ ...v, firstName: e.target.value })} /></Field>
          <Field label={t("adm.lastName")}><Input required value={v.lastName} onChange={(e) => setV({ ...v, lastName: e.target.value })} /></Field>
          <Field label={t("adm.dob")}><Input required type="date" value={v.dateOfBirth} onChange={(e) => setV({ ...v, dateOfBirth: e.target.value })} /></Field>
          <Field label={`${t("adm.email")} (${t("adm.none")})`}><Input type="email" value={v.email ?? ""} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
        </div>
        {minor !== null && <p className="mt-2 text-sm text-slate-700">{minor ? t("enr.minorNote") : t("enr.adultNote")}</p>}
        <Nav />
      </form>
    </Card>
  );
}

function GuardianStep({ app, onSave, onBack }: { app: ApplicationView; onSave: (g: NonNullable<ApplicationPatch["guardian"]>) => void; onBack: () => void }) {
  const { t } = useSession();
  const [v, setV] = useState<NonNullable<ApplicationPatch["guardian"]>>(app.data.guardian ?? { fullName: "", email: app.email, phone: app.phone ? `+${app.phone}` : "", relationship: "mother" });
  return (
    <Card title={t("enr.step.guardian")}>
      <p className="mb-2 text-sm text-slate-700">{t("enr.minorNote")}</p>
      <form aria-label={t("enr.step.guardian")} onSubmit={(e) => { e.preventDefault(); onSave(v); }}>
        <div className="grid gap-2 md:grid-cols-2">
          <Field label={t("enr.fullName")}><Input required value={v.fullName} onChange={(e) => setV({ ...v, fullName: e.target.value })} /></Field>
          <Field label={t("enr.relationship")}>
            <Select value={v.relationship} onChange={(e) => setV({ ...v, relationship: e.target.value as typeof v.relationship })}>
              {(["mother", "father", "legal_guardian", "other"] as const).map((r) => <option key={r} value={r}>{t(`enr.rel.${r}` as MessageKey)}</option>)}
            </Select>
          </Field>
          <Field label={t("adm.email")}><Input required type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
          <Field label={t("adm.phone")}><Input required type="tel" value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
        </div>
        <Nav onBack={onBack} />
      </form>
    </Card>
  );
}

function CourseStep({ app, options, onSave, onBack }: { app: ApplicationView; options: EnrollmentOptions; onSave: (p: NonNullable<ApplicationPatch["preferences"]>, installments: number) => void; onBack: () => void }) {
  const { t, locale } = useSession();
  const f = useFormat();
  const pref = app.data.preferences;
  const [programId, setProgramId] = useState(pref?.programId ?? "");
  const [campusId, setCampusId] = useState(pref?.campusId ?? "");
  const [groupId, setGroupId] = useState<string | null>(app.groupId);
  const [slots, setSlots] = useState<AvailabilitySlot[]>(pref?.availability ?? []);
  const [notes, setNotes] = useState(pref?.notes ?? "");
  const [installments, setInstallments] = useState(app.installments);
  const wd = locale === "en" ? WD_EN : WD_SQ;
  const groups = useMemo(() => options.groups.filter((g) => (!programId || g.programId === programId) && (!campusId || g.campusId === campusId)), [options, programId, campusId]);
  const chosen = options.groups.find((g) => g.id === groupId);
  return (
    <Card title={t("enr.step.course")}>
      <form aria-label={t("enr.step.course")} onSubmit={(e) => { e.preventDefault(); onSave({ programId: programId || undefined, campusId: campusId || undefined, groupId, availability: slots, notes: notes || undefined }, installments); }}>
        <div className="grid gap-2 md:grid-cols-2">
          <Field label={t("adm.program")}><Select value={programId} onChange={(e) => setProgramId(e.target.value)}><option value="">{t("adm.none")}</option>{options.programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
          <Field label={t("adm.campus")}><Select value={campusId} onChange={(e) => setCampusId(e.target.value)}><option value="">{t("adm.none")}</option>{options.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        </div>
        <fieldset className="mt-3">
          <legend className="text-sm font-semibold">{t("enr.availability")}</legend>
          {slots.map((s, i) => (
            <div key={i} className="mt-1 flex items-center gap-2">
              <Select aria-label={`${t("enr.availability")} ${i + 1}`} value={s.weekday} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, weekday: Number(e.target.value) } : x)))}>{wd.map((n, k) => <option key={k} value={k + 1}>{n}</option>)}</Select>
              <Input type="time" aria-label="from" value={s.from} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, from: e.target.value } : x)))} />
              <Input type="time" aria-label="to" value={s.to} onChange={(e) => setSlots(slots.map((x, j) => (j === i ? { ...x, to: e.target.value } : x)))} />
              <Button type="button" variant="ghost" onClick={() => setSlots(slots.filter((_, j) => j !== i))}>{t("enr.remove")}</Button>
            </div>
          ))}
          <Button type="button" variant="secondary" className="mt-1" onClick={() => setSlots([...slots, { weekday: 1, from: "16:00", to: "20:00" }])}>{t("enr.addSlot")}</Button>
        </fieldset>
        <div className="mt-3 flex flex-col gap-2" role="list" aria-label={t("enr.step.course")}>
          {groups.length === 0 && <p className="text-sm text-slate-700">{t("enr.noGroups")}</p>}
          {groups.map((g) => {
            const fits = fitsAvailability(g.slots, slots);
            return (
              <div role="listitem" key={g.id} className={`flex flex-wrap items-center justify-between gap-2 rounded-md border p-3 text-sm ${groupId === g.id ? "border-blue-500 bg-blue-50" : "border-slate-200"}`}>
                <div>
                  <div className="font-medium">{g.programName}: {g.name}</div>
                  <div className="text-slate-700">{g.campusName} · {g.slots.map((s) => `${wd[s.weekday - 1]} ${s.start}–${s.end}`).join(", ")}</div>
                  <div className="text-slate-600">{t("enr.startsOn")} {g.startsOn ? f.date(g.startsOn) : "—"} · <Money cents={g.feeCents} /> · {g.seatsLeft > 0 ? `${g.seatsLeft} ${t("enr.seats")}` : t("enr.full")}</div>
                  {fits && <Badge tone="green">{t("enr.fits")}</Badge>}
                </div>
                <Button type="button" variant={groupId === g.id ? "primary" : "secondary"} onClick={() => setGroupId(g.id)}>{groupId === g.id ? t("enr.chosen") : t("enr.choose")}</Button>
              </div>
            );
          })}
        </div>
        <div className="mt-3 grid gap-2 md:grid-cols-2">
          <Field label={t("enr.installments")}>
            <Select value={installments} onChange={(e) => setInstallments(Number(e.target.value))}>
              {Array.from({ length: options.maxInstallments }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}{chosen ? ` × ${(Math.floor(chosen.feeCents / n) / 100).toFixed(2).replace(".", locale === "en" ? "." : ",")} € ${t("enr.perInstallment")}` : ""}</option>)}
            </Select>
          </Field>
          <Field label={t("enr.notes")}><Input value={notes} onChange={(e) => setNotes(e.target.value)} /></Field>
        </div>
        <Nav onBack={onBack} />
      </form>
    </Card>
  );
}

function DocumentsStep({ app, token, run, onChange, onBack, onNext }: { app: ApplicationView; token: string; run: (fn: () => Promise<void>) => Promise<void>; onChange: (a: ApplicationView) => void; onBack: () => void; onNext: () => void }) {
  const { t } = useSession();
  const [kind, setKind] = useState("id_document");
  const [file, setFile] = useState<File | null>(null);
  const base = `/v1/public/enrollment/applications/${app.id}`;
  return (
    <Card title={t("enr.step.documents")}>
      <p className="mb-2 text-sm text-slate-700">{t("enr.docsNote")}</p>
      <ul className="mb-2 flex flex-col gap-1 text-sm">
        {app.documents.map((d) => (
          <li key={d.id} className="flex items-center gap-2">
            <Badge tone="green">{t(`enr.doc.${d.kind}` as MessageKey)}</Badge> {d.filename} ({Math.ceil(d.sizeBytes / 1024)} KB)
            <Button variant="ghost" onClick={() => void run(async () => onChange(await call(`${base}/documents/${d.id}`, token, { method: "DELETE" })))}>{t("enr.remove")}</Button>
          </li>
        ))}
      </ul>
      <form aria-label={t("enr.upload")} className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); if (!file) return; void run(async () => {
        const a = await call<ApplicationView>(`${base}/documents`, token, { body: { kind, filename: file.name, contentType: file.type, dataBase64: await fileToBase64(file) } });
        onChange(a); setFile(null); (e.target as HTMLFormElement).reset();
      }); }}>
        <Field label={t("adm.kind.note")}><Select value={kind} onChange={(e) => setKind(e.target.value)}>{["id_document", "photo", "other"].map((k) => <option key={k} value={k}>{t(`enr.doc.${k}` as MessageKey)}</option>)}</Select></Field>
        <Field label={t("enr.upload")}><input type="file" accept="image/jpeg,image/png,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm" /></Field>
        <Button type="submit" variant="secondary" disabled={!file}>{t("enr.upload")}</Button>
      </form>
      <form onSubmit={(e) => { e.preventDefault(); onNext(); }}><Nav onBack={onBack} /></form>
    </Card>
  );
}

function ContractStep({ app, token, run, onChange, onBack, onNext }: { app: ApplicationView; token: string; run: (fn: () => Promise<void>) => Promise<void>; onChange: (a: ApplicationView) => void; onBack: () => void; onNext: () => void }) {
  const { t } = useSession();
  const f = useFormat();
  const [c, setC] = useState<{ version: number; title: string; text: string; sha256: string; minor: boolean } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [agree, setAgree] = useState(false);
  const base = `/v1/public/enrollment/applications/${app.id}`;
  useEffect(() => { call<typeof c>(`${base}/contract`, token).then(setC).catch((e) => setErr((e as Error).message)); }, [base, token, app.signedAt]);
  const relationship = c?.minor ? app.data.guardian?.relationship ?? "mother" : "self";
  return (
    <Card title={t("enr.step.contract")}>
      {err && <ErrorBox message={err} />}
      {c && <>
        <h2 className="font-semibold">{c.title} <span className="text-xs font-normal text-slate-600">· {t("enr.version")} {c.version}</span></h2>
        <pre className="my-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-3 font-sans text-sm" aria-label={c.title}>{c.text}</pre>
        {app.signedAt ? (
          <div className="flex flex-col gap-2">
            <p role="status" className="text-sm text-green-800">{t("enr.signed")} {app.signerName} · {f.dateTime(app.signedAt)}</p>
            <form onSubmit={(e) => { e.preventDefault(); onNext(); }}><Nav onBack={onBack} /></form>
          </div>
        ) : (
          <form aria-label={t("enr.sign")} onSubmit={(e) => { e.preventDefault(); void run(async () => {
            onChange(await call<ApplicationView>(`${base}/sign`, token, { body: { signerName: name, relationship, agree, contractSha256: c.sha256 } }));
          }); }}>
            <p className="text-sm text-slate-700">{c.minor ? t("enr.minorNote") : t("enr.adultNote")}</p>
            <Field label={t("enr.signAs")}><Input required value={name} onChange={(e) => setName(e.target.value)} placeholder={c.minor ? app.data.guardian?.fullName : `${app.data.student?.firstName} ${app.data.student?.lastName}`} /></Field>
            <label className="mt-2 flex items-start gap-2 text-sm"><input type="checkbox" required checked={agree} onChange={(e) => setAgree(e.target.checked)} className="mt-1" /> {t("enr.agree")}</label>
            <Nav onBack={onBack} label={t("enr.sign")} />
          </form>
        )}
      </>}
    </Card>
  );
}

function PaymentStep({ app, token, run, onChange, onBack }: { app: ApplicationView; token: string; run: (fn: () => Promise<void>) => Promise<void>; onChange: (a: ApplicationView) => void; onBack: () => void }) {
  const { t } = useSession();
  const [choice, setChoice] = useState<"card_sandbox" | "at_school">("card_sandbox");
  return (
    <Card title={t("enr.step.payment")}>
      <form aria-label={t("enr.payChoice")} onSubmit={(e) => { e.preventDefault(); void run(async () => {
        onChange(await call<ApplicationView>(`/v1/public/enrollment/applications/${app.id}/submit`, token, { body: { paymentChoice: choice } }));
      }); }}>
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1 font-semibold">{t("enr.payChoice")}</legend>
          {(["card_sandbox", "at_school"] as const).map((c) => (
            <label key={c} className="flex items-center gap-2"><input type="radio" name="pay" checked={choice === c} onChange={() => setChoice(c)} /> {t(`enr.pay.${c}` as MessageKey)}</label>
          ))}
        </fieldset>
        <Nav onBack={onBack} label={t("enr.submit")} />
      </form>
    </Card>
  );
}

function DoneStep({ app, token, run, onChange }: { app: ApplicationView; token: string; run: (fn: () => Promise<void>) => Promise<void>; onChange: (a: ApplicationView) => void }) {
  const { t } = useSession();
  const f = useFormat();
  if (app.status === "review") return <div role="status" className="rounded-md border border-amber-300 bg-amber-50 p-4">{t("enr.review")}</div>;
  if (app.status === "rejected") return <ErrorBox message={`${t("enr.rejected")}: ${app.reviewReason ?? ""}`} />;
  const r = app.result;
  if (!r) return null;
  return (
    <Card title={t("enr.completed")}>
      <dl className="grid grid-cols-[auto,1fr] gap-x-4 gap-y-1 text-sm">
        <dt className="text-slate-600">{t("enr.studentNumber")}</dt><dd className="font-semibold">{r.studentNumber}</dd>
        <dt className="text-slate-600">{t("enr.step.course")}</dt><dd>{r.groupName}</dd>
        <dt className="text-slate-600">{t("enr.schedule")}</dt><dd>{r.schedule}</dd>
        <dt className="text-slate-600">{t("enr.invoice")}</dt><dd>{r.invoiceNumber} · <Money cents={r.totalCents} /></dd>
        <dt className="text-slate-600">{t("enr.outstanding")}</dt><dd className="font-semibold" data-testid="outstanding"><Money cents={r.outstandingCents} /></dd>
      </dl>
      <table className="mt-2 text-sm"><tbody>
        {r.installments.map((i) => <tr key={i.seq}><td className="pr-4">{i.seq}.</td><td className="pr-4">{t("enr.due")} {f.date(i.dueDate)}</td><td><Money cents={i.amountCents} /></td></tr>)}
      </tbody></table>
      {app.paymentChoice === "card_sandbox" && r.outstandingCents > 0 && (
        <Button className="mt-3" onClick={() => void run(async () => onChange(await call<ApplicationView>(`/v1/public/enrollment/applications/${app.id}/pay-sandbox`, token, { body: {} })))}>{t("enr.paySandbox")}</Button>
      )}
      {r.accountEmail && <p className="mt-3 text-sm text-slate-700">{t("enr.activation")} {r.accountEmail} {t("enr.simulated")}</p>}
    </Card>
  );
}
