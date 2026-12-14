"use client";

import { useEffect, useState, type FormEvent } from "react";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle } from "@/components/ui";
import { AppStatus, VacancyFacts, type Vacancy } from "@/components/careers";

interface Profile { headline: string; summary: string; skills: string[]; languages: string[]; experience: { title: string; organization: string; from: string; to: string }[]; contactEmail: string | null; updatedAt: string | null }
interface StudentVacancy extends Vacancy { myStatus: string | null; eligible: boolean; needsGuardian: boolean; match: { score: number; matched: string[]; missing: string[] } }
interface Credential { id: string; serial: string; title: string; issuedOn: string; verifyUrl: string }
interface MyApp { id: string; status: string; title: string; kind: string; employerName: string; matchScore: number; sharedCredentials: number; updatedAt: string }

/** Requirement 45, student side: career profile, vacancies with skills match, voluntary credential sharing, applications. */
export default function MyCareerPage() {
  const { t } = useSession();
  const vac = useApi<StudentVacancy[]>("/v1/careers/vacancies");
  const apps = useApi<MyApp[]>("/v1/careers/applications");
  const reload = () => { vac.reload(); apps.reload(); };
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("car.mySub")}>{t("car.myTitle")}</PageTitle>
      <p role="note" className="rounded-[10px] border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">{t("car.studentPrivacy")}</p>
      <ProfileCard onSaved={vac.reload} />
      <Card title={t("car.vacancies")}>
        {vac.loading && !vac.data && <Loading />}
        {vac.error && <ErrorBox message={vac.error} />}
        {vac.data && !vac.data.length && <Empty>{t("car.noVacancies")}</Empty>}
        <ul className="flex flex-col divide-y divide-line-soft">{vac.data?.map((v) => <VacancyRow key={v.id} v={v} onApplied={reload} />)}</ul>
      </Card>
      <Card title={t("car.myApplications")}>
        {apps.data && !apps.data.length && <Empty>{t("car.noApplications")}</Empty>}
        <ul className="flex flex-col gap-2 text-sm">
          {apps.data?.map((a) => (
            <li key={a.id} className="flex flex-wrap items-center gap-2">
              <AppStatus status={a.status} /> <span className="font-medium">{a.title}</span> · {a.employerName}
              {["awaiting_guardian", "submitted", "reviewing", "interview", "offered"].includes(a.status) &&
                <Button variant="ghost" onClick={async () => { await api(`/v1/careers/applications/${a.id}/withdraw`, { body: {} }); reload(); }}>{t("car.withdraw")}</Button>}
            </li>
          ))}
        </ul>
      </Card>
    </div>
  );
}

function ProfileCard({ onSaved }: { onSaved: () => void }) {
  const { t } = useSession();
  const d = useApi<Profile>("/v1/careers/profile");
  const [f, setF] = useState({ headline: "", summary: "", skills: "", languages: "", contactEmail: "" });
  const [exp, setExp] = useState<Profile["experience"]>([]);
  const [msg, setMsg] = useState<string | null>(null);
  useEffect(() => {
    if (d.data) {
      setF({ headline: d.data.headline, summary: d.data.summary, skills: d.data.skills.join(", "), languages: d.data.languages.join(", "), contactEmail: d.data.contactEmail ?? "" });
      setExp(d.data.experience);
    }
  }, [d.data]);
  const list = (s: string) => s.split(",").map((x) => x.trim()).filter(Boolean);
  async function save(ev: FormEvent) {
    ev.preventDefault();
    setMsg(null);
    try {
      await api("/v1/careers/profile", { method: "PUT", body: { headline: f.headline, summary: f.summary, skills: list(f.skills), languages: list(f.languages), experience: exp.filter((e) => e.title && e.organization), contactEmail: f.contactEmail || undefined } });
      setMsg(t("car.saved")); onSaved();
    } catch (e) { setMsg((e as Error).message); }
  }
  return (
    <Card title={t("car.profile")}>
      <form onSubmit={save} className="grid gap-3 sm:grid-cols-2">
        <Field label={t("car.headline")}><Input value={f.headline} onChange={(e) => setF({ ...f, headline: e.target.value })} maxLength={120} /></Field>
        <Field label={t("car.contactEmail")} hint={t("car.contactHint")}><Input type="email" value={f.contactEmail} onChange={(e) => setF({ ...f, contactEmail: e.target.value })} /></Field>
        <div className="sm:col-span-2"><Field label={t("car.summary")}><textarea className="rounded-md border border-slate-300 px-3 py-2 text-sm" rows={3} value={f.summary} onChange={(e) => setF({ ...f, summary: e.target.value })} /></Field></div>
        <Field label={t("car.skillsComma")}><Input value={f.skills} onChange={(e) => setF({ ...f, skills: e.target.value })} /></Field>
        <Field label={t("car.languagesComma")}><Input value={f.languages} onChange={(e) => setF({ ...f, languages: e.target.value })} /></Field>
        <fieldset className="flex flex-col gap-2 sm:col-span-2">
          <legend className="text-sm font-medium">{t("car.experience")}</legend>
          {exp.map((e, i) => (
            <div key={i} className="grid gap-2 sm:grid-cols-4">
              {(["title", "organization", "from", "to"] as const).map((k) => (
                <Input key={k} aria-label={t(`car.exp.${k}`)} placeholder={t(`car.exp.${k}`)} value={e[k]} onChange={(ev) => setExp(exp.map((x, j) => (j === i ? { ...x, [k]: ev.target.value } : x)))} />
              ))}
            </div>
          ))}
          <div><Button type="button" variant="secondary" onClick={() => setExp([...exp, { title: "", organization: "", from: "", to: "" }])}>{t("car.addExperience")}</Button></div>
        </fieldset>
        <div className="flex items-center gap-3 sm:col-span-2"><Button type="submit">{t("car.saveProfile")}</Button>{msg && <span role="status" className="text-sm">{msg}</span>}</div>
      </form>
    </Card>
  );
}

function VacancyRow({ v, onApplied }: { v: StudentVacancy; onApplied: () => void }) {
  const { t } = useSession();
  const [open, setOpen] = useState(false);
  const creds = useApi<Credential[]>(open ? "/v1/careers/credentials" : null);
  const [picked, setPicked] = useState<string[]>([]);
  const [note, setNote] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function apply(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    try { await api(`/v1/careers/vacancies/${v.id}/apply`, { body: { coverNote: note, credentialIds: picked } }); setOpen(false); onApplied(); }
    catch (e) { setError((e as Error).message); }
  }
  return (
    <li className="py-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="font-medium">{v.title} <Badge tone={v.match.score >= 50 ? "green" : "slate"}>{t("car.match")} {v.match.score}%</Badge></span>
        {v.myStatus ? <AppStatus status={v.myStatus} /> : v.eligible ? <Button onClick={() => setOpen(!open)}>{t("car.apply")}</Button> : <Badge tone="slate">{t("car.notEligible")} ({v.minAge}+)</Badge>}
      </div>
      <VacancyFacts v={v} />
      <p className="mt-1 text-sm">{v.description}</p>
      {v.match.missing.length > 0 && <p className="text-xs text-slate-600">{t("car.missingSkills")}: {v.match.missing.join(", ")}</p>}
      {open && (
        <form onSubmit={apply} className="mt-3 flex flex-col gap-3 rounded-[10px] border border-line p-3">
          {v.needsGuardian && <p className="rounded bg-amber-50 p-2 text-sm text-amber-900">{t("car.needsGuardian")}</p>}
          <Field label={t("car.coverNote")}><textarea className="rounded-md border border-slate-300 px-3 py-2 text-sm" rows={3} value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} /></Field>
          <fieldset className="text-sm">
            <legend className="font-medium">{t("car.shareCredentials")}</legend>
            {creds.data && !creds.data.length && <p className="text-slate-600">{t("car.noCredentials")}</p>}
            {creds.data?.map((c) => (
              <label key={c.id} className="flex items-center gap-2"><input type="checkbox" checked={picked.includes(c.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, c.id] : picked.filter((x) => x !== c.id))} />{c.title} · {c.serial}</label>
            ))}
          </fieldset>
          <p className="text-xs text-slate-600">{t("car.whatIsShared")}</p>
          <div><Button type="submit">{t("car.send")}</Button></div>
          {error && <ErrorBox message={error} />}
        </form>
      )}
    </li>
  );
}
