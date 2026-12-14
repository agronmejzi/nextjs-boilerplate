"use client";

import { use, useState, type FormEvent } from "react";
import type { Group, InvoiceView, MessageKey, StudentDetail } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { EmergencyContacts, StudentCredentials, StudentDocuments } from "@/components/records";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, useFormat, DateInput } from "@/components/ui";

export default function StudentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = use(params);
  const { t, can } = useSession();
  const s = useApi<StudentDetail>(`/v1/students/${id}`);
  const fmt = useFormat();
  if (s.loading && !s.data) return <Loading />;
  if (s.error) return <ErrorBox message={s.error} onRetry={s.reload} />;
  if (!s.data) return null;
  const st = s.data;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={`${st.studentNumber} · ${fmt.date(st.dateOfBirth)}`}>{st.firstName} {st.lastName}</PageTitle>
      <div className="grid gap-4 lg:grid-cols-2">
        <Guardians student={st} reload={s.reload} canEdit={can("guardians.verify")} />
        <Enrollments student={st} reload={s.reload} canEdit={can("enrollments.write")} />
      </div>
      {can("students.read") && (
        <div className="grid gap-4 lg:grid-cols-2">
          <EmergencyContacts studentId={st.id} canEdit={can("students.write")} />
          <StudentDocuments studentId={st.id} canEdit={can("students.write")} />
        </div>
      )}
      {can("campus.devices") && <div className="lg:w-1/2"><StudentCredentials studentId={st.id} studentName={`${st.firstName} ${st.lastName}`} /></div>}
      {can("finance.read") && <StudentInvoices studentId={st.id} version={st.enrollments.length} />}
    </div>
  );
}

function Guardians({ student, reload, canEdit }: { student: StudentDetail; reload: () => void; canEdit: boolean }) {
  const { t } = useSession();
  const [form, setForm] = useState({ guardianName: "", guardianEmail: "", guardianPhone: "", relationship: "mother", isPayer: true });
  const [method, setMethod] = useState("id_document_checked");
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); reload(); } catch (e) { setError((e as Error).message); } };
  const add = (e: FormEvent) => { e.preventDefault(); void run(() => api(`/v1/students/${student.id}/guardians`, { body: { ...form, guardianPhone: form.guardianPhone || undefined } })); };
  const tone = { pending: "amber", verified: "green", revoked: "slate" } as const;
  return (
    <Card title={t("guardians.title")}>
      {student.guardians.length === 0 ? <Empty /> : (
        <ul className="mb-4 flex flex-col gap-2">
          {student.guardians.map((g) => (
            <li key={g.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line p-2 text-sm">
              <div>
                <div className="font-medium">{g.guardianName} <span className="text-slate-600">({t(`rel.${g.relationship}` as MessageKey)})</span></div>
                <div className="text-xs text-slate-600">{g.guardianEmail}{g.isPayer ? ` · ${t("guardians.isPayer")}` : ""}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Badge tone={tone[g.status]}>{t(`guardians.status.${g.status}` as MessageKey)}</Badge>
                {canEdit && g.status === "pending" && (
                  <>
                    <Select aria-label={t("guardians.verifyMethod")} value={method} onChange={(e) => setMethod(e.target.value)}>
                      {["id_document_checked", "in_person", "existing_contract"].map((m) => <option key={m} value={m}>{t(`verify.${m}` as MessageKey)}</option>)}
                    </Select>
                    <Button onClick={() => void run(() => api(`/v1/guardian-links/${g.id}/verify`, { body: { method } }))}>{t("guardians.verify")}</Button>
                  </>
                )}
                {canEdit && g.status !== "revoked" && <Button variant="secondary" onClick={() => void run(() => api(`/v1/guardian-links/${g.id}/revoke`, { body: {} }))}>{t("guardians.revoke")}</Button>}
              </div>
            </li>
          ))}
        </ul>
      )}
      {error && <ErrorBox message={error} />}
      {canEdit && (
        <form onSubmit={add} className="mt-2 grid gap-2 sm:grid-cols-2">
          <Field label={t("guardians.name")}><Input required value={form.guardianName} onChange={(e) => setForm({ ...form, guardianName: e.target.value })} /></Field>
          <Field label="Email"><Input type="email" required value={form.guardianEmail} onChange={(e) => setForm({ ...form, guardianEmail: e.target.value })} /></Field>
          <Field label={t("students.phone")}><Input value={form.guardianPhone} onChange={(e) => setForm({ ...form, guardianPhone: e.target.value })} /></Field>
          <Field label={t("guardians.relationship")}>
            <Select value={form.relationship} onChange={(e) => setForm({ ...form, relationship: e.target.value })}>
              {["mother", "father", "legal_guardian", "other"].map((r) => <option key={r} value={r}>{t(`rel.${r}` as MessageKey)}</option>)}
            </Select>
          </Field>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.isPayer} onChange={(e) => setForm({ ...form, isPayer: e.target.checked })} /> {t("guardians.isPayer")}</label>
          <div className="sm:col-span-2 flex items-center justify-between gap-2">
            <span className="text-xs text-slate-600">{t("guardians.pendingHint")}</span>
            <Button type="submit">{t("guardians.add")}</Button>
          </div>
        </form>
      )}
    </Card>
  );
}

function Enrollments({ student, reload, canEdit }: { student: StudentDetail; reload: () => void; canEdit: boolean }) {
  const { t } = useSession();
  const catalog = useApi<{ groups: Group[] }>(canEdit ? "/v1/catalog" : null);
  const today = new Date().toISOString().slice(0, 10);
  const [form, setForm] = useState({ groupId: "", startDate: today, installments: 3 });
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null);
    try { await api(`/v1/students/${student.id}/enrollments`, { body: form }); reload(); catalog.reload(); }
    catch (err) { setError((err as Error).message); }
  }
  return (
    <Card title={t("enroll.title")}>
      {student.enrollments.length === 0 ? <Empty /> : (
        <ul className="mb-4 flex flex-col gap-1 text-sm">
          {student.enrollments.map((e) => <li key={e.id}>{e.groupName} · {e.startDate} <Badge tone="green">{e.status}</Badge></li>)}
        </ul>
      )}
      {canEdit && catalog.data && (
        <form onSubmit={submit} className="grid gap-2 sm:grid-cols-3">
          <Field label={t("enroll.group")}>
            <Select required value={form.groupId} onChange={(e) => setForm({ ...form, groupId: e.target.value })}>
              <option value="">—</option>
              {catalog.data.groups.map((g) => (
                <option key={g.id} value={g.id} disabled={g.enrolledCount >= g.capacity}>
                  {g.name} ({g.enrolledCount}/{g.capacity}{g.enrolledCount >= g.capacity ? `, ${t("enroll.full")}` : ""}) · €{(g.feeCents / 100).toFixed(2)}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={t("enroll.start")}><DateInput required value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
          <Field label={t("enroll.installments")}><Input type="number" min={1} max={12} value={form.installments} onChange={(e) => setForm({ ...form, installments: Number(e.target.value) })} /></Field>
          {error && <div className="sm:col-span-3"><ErrorBox message={error} /></div>}
          <div className="sm:col-span-3"><Button type="submit">{t("enroll.action")}</Button></div>
        </form>
      )}
    </Card>
  );
}

function StudentInvoices({ studentId, version }: { studentId: string; version: number }) {
  const { t } = useSession();
  // version changes when an enrollment (and therefore an invoice) is added, which refetches.
  const inv = useApi<InvoiceView[]>(`/v1/invoices?studentId=${studentId}&v=${version}`);
  return (
    <Card title={t("finance.invoices")}>
      {inv.loading && <Loading />}
      {inv.error && <ErrorBox message={inv.error} onRetry={inv.reload} />}
      {inv.data && inv.data.length === 0 && <Empty />}
      {inv.data && inv.data.length > 0 && (
        <Table head={["#", t("finance.billed"), t("finance.paid"), t("finance.outstanding")]}>
          {inv.data.map((i) => (
            <tr key={i.id}>
              <td className="px-2 py-2">{i.number}<div className="text-xs text-slate-600">{i.description}</div></td>
              <td className="px-2 py-2"><Money cents={i.totalCents} /></td>
              <td className="px-2 py-2"><Money cents={i.paidCents} /></td>
              <td className="px-2 py-2 font-semibold"><Money cents={i.outstandingCents} /></td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
