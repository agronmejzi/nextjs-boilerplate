"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import type { Campus, DuplicateCandidate, MessageKey, StudentSummary } from "@edu/shared";
import { api, ApiRequestError } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { StudentImport } from "@/components/records";
import { Badge, Button, Card, Disclosure, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat, DateInput } from "@/components/ui";
import { Icon } from "@/components/icons";

export default function StudentsPage() {
  const { t, can } = useSession();
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);
  // DEF-07: one server page at a time with the exact total; the search runs over every student the user may see.
  const PAGE_SIZE = 50;
  const paged = useApi<{ items: StudentSummary[]; total: number; page: number; pages: number }>(
    `/v1/students?page=${page}&pageSize=${PAGE_SIZE}${q ? `&q=${encodeURIComponent(q)}` : ""}`);
  // An API older than V2.1 ignores ?page and returns a plain array: show it as one page instead of an empty list.
  const pagedData = Array.isArray(paged.data) ? { items: paged.data as StudentSummary[], total: (paged.data as StudentSummary[]).length, page: 1, pages: 1 } : paged.data;
  const list = { ...paged, data: pagedData?.items ?? null };
  const catalog = useApi<{ campuses: Campus[] }>("/v1/catalog");
  const fmt = useFormat();
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={pagedData ? `${pagedData.total} ${t("students.totalLabel")}` : undefined}>{t("students.title")}</PageTitle>
      {can("students.write") && (
        <div className="grid items-start gap-4 xl:grid-cols-2">
          {/* Always rendered so the panels keep their order while the campus list loads. */}
          <Disclosure title={t("students.new")} icon="plus">
            {catalog.data ? <CreateStudent campuses={catalog.data.campuses} onCreated={list.reload} /> : <Loading />}
          </Disclosure>
          <Disclosure title={t("import.title")} icon="upload">
            <StudentImport onImported={list.reload} bare />
          </Disclosure>
        </div>
      )}
      <Card>
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <div className="relative w-full max-w-md">
            <Icon name="filter" size={16} className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-slate-500" />
            <Input aria-label={t("common.search")} placeholder={t("common.search")} value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} className="w-full pl-9" type="search" />
          </div>
        </div>
        {list.loading && <Loading />}
        {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
        {list.data && list.data.length === 0 && <Empty />}
        {list.data && list.data.length > 0 && (
          <Table head={[t("students.number"), t("students.lastName"), t("students.firstName"), t("students.dob"), t("common.status")]}>
            {list.data.map((s) => (
              <tr key={s.id}>
                <td className="px-2 py-2 font-mono text-xs"><Link className="font-semibold text-blue-800 hover:underline" href={`/app/students/${s.id}`}>{s.studentNumber}</Link></td>
                <td className="px-2 py-2">
                  <span className="flex items-center gap-2.5">
                    <span aria-hidden="true" className="grid size-8 flex-none place-items-center rounded-full bg-blue-50 text-[11px] font-bold text-blue-800">{s.firstName[0]}{s.lastName[0]}</span>
                    <span className="font-medium text-slate-900">{s.lastName}</span>
                  </span>
                </td>
                <td className="px-2 py-2">{s.firstName}</td>
                <td className="px-2 py-2 tabular-nums">{fmt.date(s.dateOfBirth)}</td>
                <td className="px-2 py-2"><span className="flex flex-wrap gap-1"><Badge tone={s.status === "active" ? "green" : "slate"}>{t(`students.status.${s.status}` as MessageKey)}</Badge>{s.guardianMissing && <Badge tone="amber">⚠ {t("tpl.guardianMissing")}</Badge>}</span></td>
              </tr>
            ))}
          </Table>
        )}
        {pagedData && pagedData.pages > 1 && (
          <nav aria-label={t("paging.page")} className="mt-4 flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="tabular-nums text-slate-600">
              {(pagedData.page - 1) * PAGE_SIZE + 1}–{Math.min(pagedData.page * PAGE_SIZE, pagedData.total)} {t("paging.of")} {pagedData.total}
            </span>
            <span className="flex items-center gap-2">
              <Button variant="secondary" disabled={page <= 1} onClick={() => setPage(page - 1)}>{t("paging.prev")}</Button>
              <span className="tabular-nums">{t("paging.page")} {pagedData.page} / {pagedData.pages}</span>
              <Button variant="secondary" disabled={page >= pagedData.pages} onClick={() => setPage(page + 1)}>{t("paging.next")}</Button>
            </span>
          </nav>
        )}
      </Card>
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
    <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2">
        <Field label={t("students.firstName")}><Input required value={form.firstName} onChange={set("firstName")} /></Field>
        <Field label={t("students.lastName")}><Input required value={form.lastName} onChange={set("lastName")} /></Field>
        <Field label={t("students.dob")}><DateInput required value={form.dateOfBirth} onChange={set("dateOfBirth")} /></Field>
        <Field label="Email"><Input type="email" value={form.email} onChange={set("email")} /></Field>
        <Field label={t("students.phone")}><Input value={form.phone} onChange={set("phone")} /></Field>
        <Field label={t("students.campus")}>
          <Select value={form.campusId} onChange={set("campusId")}>{campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select>
        </Field>
        <div className="flex flex-col gap-3 sm:col-span-2">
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
        <Button type="submit" className="self-start">{t("common.save")}</Button>
        </div>
      </form>
  );
}
