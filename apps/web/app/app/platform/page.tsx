"use client";

import { useState, type FormEvent } from "react";
import { TEMPLATE_CODES, type MessageKey, type PlatformOrganization } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";

export default function PlatformPage() {
  const { t, me } = useSession();
  const orgs = useApi<PlatformOrganization[]>(me?.isPlatformAdmin ? "/v1/platform/organizations" : null);
  const [error, setError] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const fmt = useFormat();
  if (!me?.isPlatformAdmin) return <ErrorBox message="403" />;
  const act = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); orgs.reload(); } catch (e) { setError((e as Error).message); } };
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("platform.aggregateNote")}>{t("platform.title")}</PageTitle>
      <Field label={t("platform.reason")}><Input value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
      {error && <ErrorBox message={error} />}
      <Card>
        {orgs.loading && !orgs.data && <Loading />}
        {orgs.error && <ErrorBox message={orgs.error} onRetry={orgs.reload} />}
        {orgs.data && (
          <Table head={[t("platform.name"), t("common.status"), t("platform.students"), t("platform.staff"), t("common.date"), t("common.actions")]}>
            {orgs.data.map((o) => (
              <tr key={o.id}>
                <td className="px-2 py-2"><strong>{o.name}</strong><div className="text-xs text-slate-600">{o.slug} · {o.code} · {o.campuses} campus · {o.currency}</div></td>
                <td className="px-2 py-2"><Badge tone={o.status === "active" ? "green" : "red"}>{o.status}</Badge></td>
                <td className="px-2 py-2 tabular-nums">{o.activeStudents}</td>
                <td className="px-2 py-2 tabular-nums">{o.staff}</td>
                <td className="px-2 py-2">{fmt.dateTime(o.createdAt)}</td>
                <td className="px-2 py-2">
                  <div className="flex flex-wrap gap-1">
                    {o.status === "active"
                      ? <Button variant="danger" disabled={reason.length < 3} onClick={() => void act(() => api(`/v1/platform/organizations/${o.id}/suspend`, { body: { reason } }))}>{t("platform.suspend")}</Button>
                      : <Button disabled={reason.length < 3} onClick={() => void act(() => api(`/v1/platform/organizations/${o.id}/reactivate`, { body: { reason } }))}>{t("platform.reactivate")}</Button>}
                    <Button variant="secondary" disabled={reason.length < 5} onClick={() => void act(() => api("/v1/platform/support-requests", { body: { orgId: o.id, reason, minutes: 60 } }))}>{t("platform.requestSupport")}</Button>
                  </div>
                </td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      <Onboard onDone={orgs.reload} />
    </div>
  );
}

function Onboard({ onDone }: { onDone: () => void }) {
  const { t } = useSession();
  const empty = { slug: "", name: "", code: "", campusName: "", timezone: "Europe/Belgrade", adminEmail: "", adminName: "", planCode: "professional", template: "professional_academy" };
  const [f, setF] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    try { await api("/v1/platform/organizations", { body: f }); setF(empty); onDone(); } catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={t("platform.onboard")}>
      <form onSubmit={submit} className="grid gap-3 sm:grid-cols-3">
        <Field label={t("platform.name")}><Input required value={f.name} onChange={set("name")} /></Field>
        <Field label={t("platform.slug")}><Input required pattern="[a-z0-9-]{2,40}" value={f.slug} onChange={set("slug")} /></Field>
        <Field label={t("platform.code")}><Input required pattern="[A-Z]{2,6}" value={f.code} onChange={set("code")} /></Field>
        <Field label={t("platform.campus")}><Input required value={f.campusName} onChange={set("campusName")} /></Field>
        <Field label={t("platform.adminName")}><Input required value={f.adminName} onChange={set("adminName")} /></Field>
        <Field label={t("platform.adminEmail")}><Input type="email" required value={f.adminEmail} onChange={set("adminEmail")} /></Field>
        <Field label={t("tpl.type")}>
          <Select value={f.template} onChange={set("template")}>
            {TEMPLATE_CODES.map((c) => <option key={c} value={c}>{t(`tpl.${c}` as MessageKey)}</option>)}
          </Select>
        </Field>
        <Field label={t("platform.plan")}>
          <Select value={f.planCode} onChange={set("planCode")}>
            {["starter", "professional", "business", "enterprise", "university"].map((p) => <option key={p} value={p}>{p}</option>)}
          </Select>
        </Field>
        {error && <div className="sm:col-span-3"><ErrorBox message={error} /></div>}
        <div className="sm:col-span-3"><Button type="submit">{t("platform.onboard")}</Button></div>
      </form>
    </Card>
  );
}
