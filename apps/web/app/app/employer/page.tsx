"use client";

import { useState, type FormEvent } from "react";
import type { CareerSnapshot, MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select } from "@/components/ui";
import { AppStatus, SnapshotView, VacancyFacts, type Vacancy } from "@/components/careers";

interface Home { employer: { id: string; name: string; sector: string; website: string | null; description: string; status: string }; vacancies: Vacancy[] }
interface Application { id: string; status: string; matchScore: number; submittedAt: string; snapshot: CareerSnapshot }
const NEXT: Record<string, string[]> = { submitted: ["reviewing", "interview", "rejected"], reviewing: ["interview", "offered", "rejected"], interview: ["offered", "rejected"], offered: ["hired", "rejected"] };

/** Requirement 45, employer side: own vacancies and the applications students chose to send. */
export default function EmployerPage() {
  const { t } = useSession();
  const d = useApi<Home>("/v1/careers/employer");
  const [adding, setAdding] = useState(false);
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("car.employerSub")}>{d.data?.employer.name ?? t("car.employerTitle")}</PageTitle>
      <p role="note" className="rounded-[10px] border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">{t("car.employerPrivacy")}</p>
      {d.loading && !d.data && <Loading />}
      {d.error && <ErrorBox message={d.error} onRetry={d.reload} />}
      {d.data && (
        <>
          <Card title={t("car.vacancies")} actions={d.data.employer.status === "verified" && <Button onClick={() => setAdding(!adding)}>{t("car.newVacancy")}</Button>}>
            {adding && <VacancyForm onDone={() => { setAdding(false); d.reload(); }} />}
            {!d.data.vacancies.length && <Empty>{t("car.noVacancies")}</Empty>}
            <ul className="flex flex-col divide-y divide-line-soft">
              {d.data.vacancies.map((v) => (
                <li key={v.id} className="py-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-medium">{v.title} {v.status === "closed" && <Badge>{t("car.closed")}</Badge>}</span>
                    <span className="flex gap-2">
                      <Button variant="secondary" onClick={() => setOpen(open === v.id ? null : v.id)}>{t("car.applications")} ({v.applications ?? 0})</Button>
                      {v.status === "open" && <Button variant="ghost" onClick={async () => { await api(`/v1/careers/employer/vacancies/${v.id}/close`, { body: {} }); d.reload(); }}>{t("car.close")}</Button>}
                    </span>
                  </div>
                  <VacancyFacts v={v} />
                  {open === v.id && <Applications vacancyId={v.id} onChanged={d.reload} />}
                </li>
              ))}
            </ul>
          </Card>
        </>
      )}
    </div>
  );
}

function Applications({ vacancyId, onChanged }: { vacancyId: string; onChanged: () => void }) {
  const { t } = useSession();
  const list = useApi<Application[]>(`/v1/careers/employer/vacancies/${vacancyId}/applications`);
  const [start, setStart] = useState("");
  const [error, setError] = useState<string | null>(null);
  async function move(id: string, status: string) {
    setError(null);
    try {
      await api(`/v1/careers/employer/applications/${id}/status`, { body: { status, ...(status === "hired" ? { startDate: start } : {}) } });
      list.reload(); onChanged();
    } catch (e) { setError((e as Error).message); }
  }
  if (!list.data) return list.error ? <ErrorBox message={list.error} /> : <Loading />;
  if (!list.data.length) return <Empty>{t("car.noApplications")}</Empty>;
  return (
    <div className="mt-3 flex flex-col gap-3">
      {error && <ErrorBox message={error} />}
      {list.data.map((a) => (
        <section key={a.id} aria-label={a.snapshot.name} className="rounded-[10px] border border-line p-3">
          <div className="mb-2 flex flex-wrap items-center gap-2"><AppStatus status={a.status} /><Badge tone="slate">{t("car.match")} {a.matchScore}%</Badge></div>
          <SnapshotView s={a.snapshot} />
          {NEXT[a.status] && (
            <div className="mt-3 flex flex-wrap items-end gap-2">
              {NEXT[a.status]!.includes("hired") && <Field label={t("car.startDate")}><Input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></Field>}
              {NEXT[a.status]!.map((s) => <Button key={s} variant={s === "rejected" ? "secondary" : "primary"} disabled={s === "hired" && !start} onClick={() => move(a.id, s)}>{t(`car.move.${s}` as MessageKey)}</Button>)}
            </div>
          )}
        </section>
      ))}
    </div>
  );
}

function VacancyForm({ onDone }: { onDone: () => void }) {
  const { t } = useSession();
  const [f, setF] = useState({ kind: "internship", title: "", description: "", location: "Prishtinë", skills: "", minAge: "16", closesOn: "", hoursPerWeek: "", paid: true });
  const [error, setError] = useState<string | null>(null);
  async function submit(ev: FormEvent) {
    ev.preventDefault();
    setError(null);
    try {
      await api("/v1/careers/employer/vacancies", { body: { ...f, minAge: Number(f.minAge), hoursPerWeek: f.hoursPerWeek ? Number(f.hoursPerWeek) : undefined, skills: f.skills.split(",").map((s) => s.trim()).filter(Boolean) } });
      onDone();
    } catch (e) { setError((e as Error).message); }
  }
  return (
    <form onSubmit={submit} className="mb-4 grid gap-3 rounded-[10px] border border-line p-3 sm:grid-cols-3">
      <Field label={t("car.kind")}><Select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })}><option value="internship">{t("car.kind.internship")}</option><option value="job">{t("car.kind.job")}</option></Select></Field>
      <Field label={t("car.titleField")}><Input value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} required minLength={3} /></Field>
      <Field label={t("car.location")}><Input value={f.location} onChange={(e) => setF({ ...f, location: e.target.value })} required /></Field>
      <div className="sm:col-span-3"><Field label={t("car.description")}><textarea className="rounded-md border border-slate-300 px-3 py-2 text-sm" rows={3} value={f.description} onChange={(e) => setF({ ...f, description: e.target.value })} required minLength={10} /></Field></div>
      <Field label={t("car.skillsComma")}><Input value={f.skills} onChange={(e) => setF({ ...f, skills: e.target.value })} /></Field>
      <Field label={t("car.minAge")} hint={t("car.minAgeHint")}><Input type="number" min={15} max={21} value={f.minAge} onChange={(e) => setF({ ...f, minAge: e.target.value })} /></Field>
      <Field label={t("car.closesOn")}><Input type="date" value={f.closesOn} onChange={(e) => setF({ ...f, closesOn: e.target.value })} required /></Field>
      <Field label={t("car.hoursWeek")}><Input type="number" min={1} max={48} value={f.hoursPerWeek} onChange={(e) => setF({ ...f, hoursPerWeek: e.target.value })} /></Field>
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={f.paid} onChange={(e) => setF({ ...f, paid: e.target.checked })} />{t("car.paid")}</label>
      <div className="flex items-end gap-2"><Button type="submit">{t("car.publish")}</Button></div>
      {error && <div className="sm:col-span-3"><ErrorBox message={error} /></div>}
    </form>
  );
}
