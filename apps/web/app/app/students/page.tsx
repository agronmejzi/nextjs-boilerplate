"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { Campus, DuplicateCandidate, MessageKey, StudentSummary } from "@edu/shared";
import { api, ApiRequestError } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { StudentImport } from "@/components/records";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";

export default function StudentsPage() {
  const { t, can } = useSession();
  const [q, setQ] = useState("");
  const list = useApi<StudentSummary[]>(`/v1/students${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  const catalog = useApi<{ campuses: Campus[] }>("/v1/catalog");
  const fmt = useFormat();
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
      <div>
        <PageTitle>{t("students.title")}</PageTitle>
        <div className="mb-3"><Input aria-label={t("common.search")} placeholder={t("common.search")} value={q} onChange={(e) => setQ(e.target.value)} /></div>
        <Card>
          {list.loading && <Loading />}
          {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
          {list.data && list.data.length === 0 && <Empty />}
          {list.data && list.data.length > 0 && (
            <Table head={[t("students.number"), t("students.lastName"), t("students.firstName"), t("students.dob"), t("common.status")]}>
              {list.data.map((s) => (
                <tr key={s.id}>
                  <td className="px-2 py-2 font-mono text-xs"><Link className="text-blue-800 hover:underline" href={`/app/students/${s.id}`}>{s.studentNumber}</Link></td>
                  <td className="px-2 py-2">{s.lastName}</td>
                  <td className="px-2 py-2">{s.firstName}</td>
                  <td className="px-2 py-2">{fmt.date(s.dateOfBirth)}</td>
                  <td className="px-2 py-2"><Badge tone={s.status === "active" ? "green" : "slate"}>{t(`students.status.${s.status}` as MessageKey)}</Badge>{s.guardianMissing && <> <Badge tone="amber">{t("tpl.guardianMissing")}</Badge></>}</td>
                </tr>
              ))}
            </Table>
          )}
        </Card>
        {can("students.write") && <div className="mt-4"><StudentImport onImported={list.reload} /></div>}
      </div>
      {can("students.write") && catalog.data && <CreateStudent campuses={catalog.data.campuses} onCreated={list.reload} />}
    </div>
  );
}

function CreateStudent({ campuses, onCreated }: { campuses: Campus[]; onCreated: () => void }) {
  const { t } = useSession();
  const empty = { firstName: "", lastName: "", dateOfBirth: "", email: "", phone: "", campusId: campuses[0]?.id ?? "" };
  const [form, setForm] = useState(empty);
  const [dups, setDups] = useState<DuplicateCandidate[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<StudentSummary | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  async function submit(e: FormEvent | null, confirmDuplicate = false) {
    e?.preventDefault();
    setError(null);
    try {
      const s = await api<StudentSummary>("/v1/students", { body: { ...form, phone: form.phone || undefined, confirmDuplicate } });
      setCreated(s); setDups(null); setForm(empty); onCreated();
    } catch (err) {
      if (err instanceof ApiRequestError && err.code === "possible_duplicate") setDups(err.details as DuplicateCandidate[]);
      else setError((err as Error).message);
    }
  }

  return (
    <Card title={t("students.new")}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t("students.firstName")}><Input required value={form.firstName} onChange={set("firstName")} /></Field>
        <Field label={t("students.lastName")}><Input required value={form.lastName} onChange={set("lastName")} /></Field>
        <Field label={t("students.dob")}><Input type="date" required value={form.dateOfBirth} onChange={set("dateOfBirth")} /></Field>
        <Field label="Email"><Input type="email" value={form.email} onChange={set("email")} /></Field>
        <Field label={t("students.phone")}><Input value={form.phone} onChange={set("phone")} /></Field>
        <Field label={t("students.campus")}>
          <Select value={form.campusId} onChange={set("campusId")}>{campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        </Field>
        {error && <ErrorBox message={error} />}
        {dups && (
          <div role="alert" className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
            <p className="font-semibold">{t("students.duplicateTitle")}</p>
            <ul className="my-2 list-disc pl-5">
              {dups.map((d) => <li key={d.id}><Link className="text-blue-800 underline" href={`/app/students/${d.id}`}>{d.studentNumber} {d.firstName} {d.lastName} ({d.dateOfBirth})</Link></li>)}
            </ul>
            <Button type="button" variant="secondary" onClick={() => void submit(null, true)}>{t("students.duplicateConfirm")}</Button>
          </div>
        )}
        {created && <p role="status" className="text-sm text-green-800">✓ <Link className="underline" href={`/app/students/${created.id}`}>{created.studentNumber} {created.firstName} {created.lastName}</Link></p>}
        <Button type="submit">{t("common.save")}</Button>
      </form>
    </Card>
  );
}
