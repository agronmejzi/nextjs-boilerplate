"use client";

import { useState, type FormEvent } from "react";
import type { MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Table, useFormat } from "@/components/ui";
import { AppStatus, VacancyFacts, type Vacancy } from "@/components/careers";

interface Employer { id: string; name: string; registrationNo: string; sector: string; website: string | null; status: "pending" | "verified" | "suspended"; verificationNote: string | null; verifiedAt: string | null; contacts: string | null; openVacancies: number; placements: number }
interface StaffVacancy extends Vacancy { employerStatus: string; awaitingGuardian: number }
interface Match { studentId: string; name: string; headline: string; score: number; matched: string[]; missing: string[]; applied: boolean; eligible: boolean }
interface StaffApp { id: string; status: string; minor: boolean; student: string; title: string; employerName: string; matchScore: number; updatedAt: string }
interface Report { from: string; to: string; totals: { verifiedEmployers: number; openVacancies: number; applications: number; placements: number }; programs: { programId: string; program: string; students: number; applied: number; jobs: number; internships: number; placed: number; rate: number; medianDaysToStart: number | null }[] }
const EMP_TONE = { pending: "amber", verified: "green", suspended: "red" } as const;

/** Requirement 45, school side: employer verification, vacancies, applications oversight and placement reporting. */
export default function CareersPage() {
  const { t, can } = useSession();
  const [tab, setTab] = useState<"employers" | "vacancies" | "applications" | "report">("employers");
  if (!can("careers.manage")) return <ErrorBox message="403" />;
  const tabs = ["employers", "vacancies", "applications", "report"] as const;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("car.sub")}>{t("car.title")}</PageTitle>
      <div className="flex flex-wrap gap-2" role="tablist">
        {tabs.map((k) => <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{t(`car.tab.${k}` as MessageKey)}</Button>)}
      </div>
      {tab === "employers" && <Employers />}
      {tab === "vacancies" && <Vacancies />}
      {tab === "applications" && <Applications />}
      {tab === "report" && <PlacementReport />}
    </div>
  );
}

function Employers() {
  const { t } = useSession();
  const f = useFormat();
  const d = useApi<Employer[]>("/v1/careers/employers");
  const [form, setForm] = useState({ name: "", registrationNo: "", sector: "", website: "", description: "", contactName: "", contactEmail: "" });
  const [note, setNote] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); d.reload(); } catch (e) { setError((e as Error).message); } };
  async function add(ev: FormEvent) {
    ev.preventDefault();
    await act(async () => { await api("/v1/careers/employers", { body: { ...form, website: form.website || undefined } }); setForm({ name: "", registrationNo: "", sector: "", website: "", description: "", contactName: "", contactEmail: "" }); });
  }
  return (
    <>
      {error && <ErrorBox message={error} />}
      <Card title={t("car.addEmployer")}>
        <form onSubmit={add} className="grid gap-3 sm:grid-cols-3">
          <Field label={t("car.employerName")}><Input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required /></Field>
          <Field label={t("car.registrationNo")}><Input value={form.registrationNo} onChange={(e) => setForm({ ...form, registrationNo: e.target.value })} required /></Field>
          <Field label={t("car.sector")}><Input value={form.sector} onChange={(e) => setForm({ ...form, sector: e.target.value })} required /></Field>
          <Field label={t("car.website")}><Input type="url" value={form.website} onChange={(e) => setForm({ ...form, website: e.target.value })} /></Field>
          <Field label={t("car.contactName")}><Input value={form.contactName} onChange={(e) => setForm({ ...form, contactName: e.target.value })} required /></Field>
          <Field label={t("car.contactEmail")}><Input type="email" value={form.contactEmail} onChange={(e) => setForm({ ...form, contactEmail: e.target.value })} required /></Field>
          <div className="flex items-end gap-3 sm:col-span-3"><Button type="submit">{t("car.register")}</Button><span className="text-xs text-slate-600">{t("car.registerHint")}</span></div>
        </form>
      </Card>
      <Card title={t("car.employers")}>
        {d.loading && !d.data && <Loading />}
        {d.data && !d.data.length && <Empty>{t("car.noEmployers")}</Empty>}
        <ul className="flex flex-col divide-y divide-slate-100">
          {d.data?.map((e) => (
            <li key={e.id} className="flex flex-col gap-2 py-3 text-sm">
              <div className="flex flex-wrap items-center gap-2"><span className="font-medium">{e.name}</span><Badge tone={EMP_TONE[e.status]}>{t(`car.emp.${e.status}` as MessageKey)}</Badge><span className="text-slate-600">{e.sector} · {t("car.registrationNo")} {e.registrationNo} · {e.openVacancies} {t("car.openVacancies")} · {e.placements} {t("car.placements")}</span></div>
              <p className="text-slate-600">{e.contacts}</p>
              {e.verifiedAt && <p className="text-slate-600">{t("car.verifiedOn")} {f.date(e.verifiedAt)}: {e.verificationNote}</p>}
              {e.status !== "verified" ? (
                <div className="flex flex-wrap items-end gap-2">
                  <Field label={t("car.verificationNote")}><Input value={note[e.id] ?? ""} onChange={(ev) => setNote({ ...note, [e.id]: ev.target.value })} placeholder={t("car.verificationPlaceholder")} /></Field>
                  <Button disabled={(note[e.id] ?? "").trim().length < 5} onClick={() => act(() => api(`/v1/careers/employers/${e.id}/verify`, { body: { note: note[e.id] } }))}>{t("car.verifyEmployer")}</Button>
                </div>
              ) : (
                <div className="flex flex-wrap items-end gap-2">
                  <Field label={t("car.suspendReason")}><Input value={note[e.id] ?? ""} onChange={(ev) => setNote({ ...note, [e.id]: ev.target.value })} /></Field>
                  <Button variant="danger" disabled={(note[e.id] ?? "").trim().length < 5} onClick={() => act(() => api(`/v1/careers/employers/${e.id}/suspend`, { body: { reason: note[e.id] } }))}>{t("car.suspend")}</Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}

function Vacancies() {
  const { t } = useSession();
  const d = useApi<StaffVacancy[]>("/v1/careers/admin/vacancies");
  const [open, setOpen] = useState<string | null>(null);
  return (
    <Card title={t("car.vacancies")}>
      {d.loading && !d.data && <Loading />}
      {d.data && !d.data.length && <Empty>{t("car.noVacancies")}</Empty>}
      <ul className="flex flex-col divide-y divide-slate-100">
        {d.data?.map((v) => (
          <li key={v.id} className="py-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="font-medium">{v.title} {v.status === "closed" && <Badge>{t("car.closed")}</Badge>} {v.awaitingGuardian > 0 && <Badge tone="amber">{v.awaitingGuardian} {t("car.awaitingGuardian")}</Badge>}</span>
              <span className="flex gap-2">
                <Button variant="secondary" onClick={() => setOpen(open === v.id ? null : v.id)}>{t("car.matches")}</Button>
                {v.status === "open" && <Button variant="ghost" onClick={async () => { await api(`/v1/careers/admin/vacancies/${v.id}/close`, { body: { reason: "closed_by_school" } }); d.reload(); }}>{t("car.close")}</Button>}
              </span>
            </div>
            <VacancyFacts v={v} />
            {open === v.id && <Matches id={v.id} />}
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Matches({ id }: { id: string }) {
  const { t } = useSession();
  const d = useApi<Match[]>(`/v1/careers/admin/vacancies/${id}/matches`);
  if (!d.data) return <Loading />;
  if (!d.data.length) return <Empty>{t("car.noMatches")}</Empty>;
  return (
    <div className="mt-2">
      <p className="mb-2 text-xs text-slate-600">{t("car.matchesNote")}</p>
      <Table head={[t("car.student"), t("car.match"), t("car.missingSkills"), ""]}>
        {d.data.map((m) => (
          <tr key={m.studentId}><td className="p-2">{m.name}</td><td className="p-2">{m.score}%</td><td className="p-2">{m.missing.join(", ") || "—"}</td>
            <td className="p-2">{m.applied ? <Badge tone="blue">{t("car.applied")}</Badge> : !m.eligible ? <Badge>{t("car.notEligible")}</Badge> : null}</td></tr>
        ))}
      </Table>
    </div>
  );
}

function Applications() {
  const { t } = useSession();
  const f = useFormat();
  const d = useApi<StaffApp[]>("/v1/careers/admin/applications");
  if (!d.data) return d.error ? <ErrorBox message={d.error} /> : <Loading />;
  return (
    <Card title={t("car.tab.applications")}>
      {!d.data.length ? <Empty>{t("car.noApplications")}</Empty> : (
        <Table head={[t("car.student"), t("car.vacancy"), t("car.employer"), t("car.statusLabel"), t("car.updated")]}>
          {d.data.map((a) => (
            <tr key={a.id}><td className="p-2">{a.student} {a.minor && <Badge tone="amber">{t("car.minor")}</Badge>}</td><td className="p-2">{a.title}</td><td className="p-2">{a.employerName}</td><td className="p-2"><AppStatus status={a.status} /></td><td className="p-2">{f.dateTime(a.updatedAt)}</td></tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function PlacementReport() {
  const { t } = useSession();
  const d = useApi<Report>("/v1/careers/admin/placements");
  if (!d.data) return d.error ? <ErrorBox message={d.error} /> : <Loading />;
  const r = d.data;
  return (
    <Card title={`${t("car.tab.report")} (${r.from} – ${r.to})`}>
      <dl className="mb-4 grid gap-3 text-sm sm:grid-cols-4">
        {(["verifiedEmployers", "openVacancies", "applications", "placements"] as const).map((k) => <div key={k}><dt className="text-slate-600">{t(`car.total.${k}` as MessageKey)}</dt><dd className="text-lg font-semibold">{r.totals[k]}</dd></div>)}
      </dl>
      <Table head={[t("car.program"), t("car.students"), t("car.appliedCol"), t("car.kind.job"), t("car.kind.internship"), t("car.rate"), t("car.medianDays")]}>
        {r.programs.map((p) => (
          <tr key={p.programId}><td className="p-2">{p.program}</td><td className="p-2 text-right">{p.students}</td><td className="p-2 text-right">{p.applied}</td><td className="p-2 text-right">{p.jobs}</td><td className="p-2 text-right">{p.internships}</td><td className="p-2 text-right">{p.rate}%</td><td className="p-2 text-right">{p.medianDaysToStart ?? "—"}</td></tr>
        ))}
      </Table>
    </Card>
  );
}
