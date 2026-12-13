"use client";

import { useState, type FormEvent } from "react";
import type { CertificateRow } from "@edu/shared";
import { api, download } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { certStatus } from "@/components/certificates";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";

interface Template {
  id: string; name: string; kind: "certificate" | "diploma"; title: string; body: string; signatories: { name: string; role: string }[];
  validityMonths: number | null; programId: string | null; programName: string | null; active: boolean; issued: number;
}
interface Catalog { groups: { id: string; name: string; programName: string }[]; programs: { id: string; name: string }[] }

/** Requirement 39: issue, verify, revoke and renew certificates and diplomas. */
export default function CertificatesPage() {
  const { t } = useSession();
  const [tab, setTab] = useState<"issued" | "issue" | "templates" | "settings">("issued");
  const tabs = [["issued", "cert.tab.issued"], ["issue", "cert.tab.issue"], ["templates", "cert.tab.templates"], ["settings", "cert.tab.settings"]] as const;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("cert.sub")}>{t("cert.title")}</PageTitle>
      <div className="flex flex-wrap gap-2" role="tablist">
        {tabs.map(([k, label]) => <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{t(label)}</Button>)}
      </div>
      {tab === "issued" && <Issued />}
      {tab === "issue" && <Issue onDone={() => setTab("issued")} />}
      {tab === "templates" && <Templates />}
      {tab === "settings" && <SettingsTab />}
    </div>
  );
}

function Issued() {
  const { t } = useSession();
  const f = useFormat();
  const [q, setQ] = useState("");
  const list = useApi<CertificateRow[]>(`/v1/certificates${q ? `?q=${encodeURIComponent(q)}` : ""}`);
  const [action, setAction] = useState<{ id: string; kind: "revoke" | "renew" } | null>(null);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); if (!action) return; setError(null);
    try {
      if (action.kind === "revoke") await api(`/v1/certificates/${action.id}/revoke`, { body: { reason: value } });
      else await api(`/v1/certificates/${action.id}/renew`, { body: { issuedOn: value } });
      setAction(null); setValue(""); list.reload();
    } catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={t("cert.tab.issued")}>
      <div className="mb-3 max-w-sm"><Field label={t("cert.search")}><Input value={q} onChange={(e) => setQ(e.target.value)} /></Field></div>
      {error && <ErrorBox message={error} />}
      {list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty>{t("cert.none")}</Empty> : (
        <Table head={[t("cert.serial"), t("cert.holder"), t("cert.titleLabel"), t("cert.issued"), t("cert.expires"), t("cert.status"), ""]}>
          {list.data.map((c) => {
            const st = certStatus(c);
            return (
              <tr key={c.id}>
                <td className="px-2 py-1.5 font-mono text-xs">{c.serial}</td>
                <td className="px-2 py-1.5">{c.holderName}</td>
                <td className="px-2 py-1.5">{c.title}{c.groupName ? <div className="text-xs text-slate-600">{c.groupName}</div> : null}</td>
                <td className="px-2 py-1.5">{f.date(c.issuedOn)}</td>
                <td className="px-2 py-1.5">{c.expiresOn ? f.date(c.expiresOn) : "—"}</td>
                <td className="px-2 py-1.5"><Badge tone={st.tone}>{t(st.key)}</Badge>{c.revokedReason ? <div className="text-xs text-slate-600">{c.revokedReason}</div> : null}</td>
                <td className="px-2 py-1.5">
                  <div className="flex flex-wrap gap-1">
                    <Button variant="secondary" onClick={() => void download(`/v1/certificates/${c.id}/pdf`, `${c.serial}.pdf`).catch((e: Error) => setError(e.message))}>{t("cert.pdf")}</Button>
                    <Button variant="ghost" onClick={() => { void navigator.clipboard?.writeText(c.verifyUrl); setCopied(c.id); }}>{copied === c.id ? t("cert.copied") : t("cert.copyLink")}</Button>
                    <a className="self-center text-sm text-blue-800 underline" href={c.verifyUrl} target="_blank" rel="noreferrer">{t("cert.openVerify")}</a>
                    {c.status === "valid" && <Button variant="ghost" onClick={() => { setAction({ id: c.id, kind: "revoke" }); setValue(""); }}>{t("cert.revoke")}</Button>}
                    {c.status === "valid" && c.expiresOn && <Button variant="ghost" onClick={() => { setAction({ id: c.id, kind: "renew" }); setValue(new Date().toISOString().slice(0, 10)); }}>{t("cert.renew")}</Button>}
                  </div>
                  {action?.id === c.id && (
                    <form onSubmit={submit} aria-label={t(action.kind === "revoke" ? "cert.revoke" : "cert.renew")} className="mt-2 flex flex-wrap items-end gap-2">
                      {action.kind === "revoke"
                        ? <Field label={t("cert.revokeReason")}><Input required minLength={3} value={value} onChange={(e) => setValue(e.target.value)} /></Field>
                        : <Field label={t("cert.renewOn")}><Input required type="date" value={value} onChange={(e) => setValue(e.target.value)} /></Field>}
                      <Button type="submit">{t("cert.confirm")}</Button>
                      <Button type="button" variant="ghost" onClick={() => setAction(null)}>{t("cert.cancel")}</Button>
                    </form>
                  )}
                </td>
              </tr>
            );
          })}
        </Table>
      )}
    </Card>
  );
}

function Issue({ onDone }: { onDone: () => void }) {
  const { t } = useSession();
  const templates = useApi<Template[]>("/v1/certificate-templates");
  const catalog = useApi<Catalog>("/v1/catalog");
  const [v, setV] = useState({ templateId: "", groupId: "", issuedOn: new Date().toISOString().slice(0, 10), hours: "" });
  const [result, setResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const active = (templates.data ?? []).filter((x) => x.active);
  const tid = v.templateId || active[0]?.id || "";
  const gid = v.groupId || catalog.data?.groups[0]?.id || "";
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      const r = await api<{ issued: { serial: string }[]; skipped: unknown[] }>("/v1/certificates/issue", { body: { templateId: tid, groupId: gid, issuedOn: v.issuedOn, hours: v.hours || undefined } });
      setResult(`${r.issued.length} ${t("cert.issuedN")}${r.skipped.length ? `, ${r.skipped.length} ${t("cert.skippedN")}` : ""}`);
    } catch (err) { setError((err as Error).message); }
  };
  if (!templates.data || !catalog.data) return <Loading />;
  return (
    <Card title={t("cert.tab.issue")}>
      <form onSubmit={submit} aria-label={t("cert.tab.issue")} className="flex flex-col gap-3">
        <div className="grid gap-2 md:grid-cols-4">
          <Field label={t("cert.template")}><Select value={tid} onChange={(e) => setV({ ...v, templateId: e.target.value })}>{active.map((x) => <option key={x.id} value={x.id}>{x.name}</option>)}</Select></Field>
          <Field label={t("cert.group")}><Select value={gid} onChange={(e) => setV({ ...v, groupId: e.target.value })}>{catalog.data.groups.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.programName})</option>)}</Select></Field>
          <Field label={t("cert.issued")}><Input required type="date" value={v.issuedOn} onChange={(e) => setV({ ...v, issuedOn: e.target.value })} /></Field>
          <Field label={t("cert.hours")}><Input value={v.hours} onChange={(e) => setV({ ...v, hours: e.target.value })} /></Field>
        </div>
        <p className="text-sm text-slate-700">{t("cert.issueNote")}</p>
        {error && <ErrorBox message={error} />}
        {result && <p role="status" className="text-sm text-green-800">{result}. <button type="button" className="underline" onClick={onDone}>{t("cert.tab.issued")}</button></p>}
        <div><Button type="submit" disabled={!tid || !gid}>{t("cert.issueBtn")}</Button></div>
      </form>
    </Card>
  );
}

function Templates() {
  const { t } = useSession();
  const list = useApi<Template[]>("/v1/certificate-templates");
  const catalog = useApi<Catalog>("/v1/catalog");
  const [edit, setEdit] = useState<Template | "new" | null>(null);
  return (
    <Card title={t("cert.tab.templates")} actions={<Button variant="secondary" onClick={() => setEdit("new")}>{t("cert.newTemplate")}</Button>}>
      {!list.data ? <Loading /> : (
        <ul className="flex flex-col gap-2 text-sm">
          {list.data.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-200 p-2">
              <span><span className="font-medium">{x.name}</span> · {t(x.kind === "diploma" ? "cert.kind.diploma" : "cert.kind.certificate")} · {x.validityMonths ? `${x.validityMonths} ${t("cert.months")}` : t("cert.noExpiry")} · {x.issued} {t("cert.issuedN")}{!x.active && <Badge>{t("cert.inactive")}</Badge>}</span>
              <Button variant="ghost" onClick={() => setEdit(x)}>{t("cert.edit")}</Button>
            </li>
          ))}
        </ul>
      )}
      {edit && <TemplateForm key={edit === "new" ? "new" : edit.id} tpl={edit === "new" ? null : edit} programs={catalog.data?.programs ?? []} onDone={() => { setEdit(null); list.reload(); }} />}
    </Card>
  );
}

function TemplateForm({ tpl, programs, onDone }: { tpl: Template | null; programs: { id: string; name: string }[]; onDone: () => void }) {
  const { t } = useSession();
  const [v, setV] = useState({
    name: tpl?.name ?? "", kind: tpl?.kind ?? "certificate", title: tpl?.title ?? "", body: tpl?.body ?? "",
    validityMonths: tpl?.validityMonths ? String(tpl.validityMonths) : "", programId: tpl?.programId ?? "", active: tpl?.active ?? true,
    signatories: tpl?.signatories ?? [{ name: "", role: "" }],
  });
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    const body = { ...v, validityMonths: v.validityMonths ? Number(v.validityMonths) : null, programId: v.programId || null, signatories: v.signatories.filter((s) => s.name && s.role) };
    try { await api(tpl ? `/v1/certificate-templates/${tpl.id}` : "/v1/certificate-templates", { method: tpl ? "PUT" : "POST", body }); onDone(); }
    catch (err) { setError((err as Error).message); }
  };
  return (
    <form onSubmit={submit} aria-label={t("cert.templateForm")} className="mt-3 flex flex-col gap-2 rounded-md border border-blue-300 bg-blue-50 p-3">
      <div className="grid gap-2 md:grid-cols-4">
        <Field label={t("cert.name")}><Input required value={v.name} onChange={(e) => setV({ ...v, name: e.target.value })} /></Field>
        <Field label={t("cert.kindLabel")}><Select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value as "certificate" | "diploma" })}><option value="certificate">{t("cert.kind.certificate")}</option><option value="diploma">{t("cert.kind.diploma")}</option></Select></Field>
        <Field label={t("cert.validity")}><Input type="number" min={1} value={v.validityMonths} onChange={(e) => setV({ ...v, validityMonths: e.target.value })} /></Field>
        <Field label={t("cert.program")}><Select value={v.programId} onChange={(e) => setV({ ...v, programId: e.target.value })}><option value="">—</option>{programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
      </div>
      <Field label={t("cert.titleLabel")}><Input required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
      <Field label={t("cert.body")}><textarea required className="min-h-24 rounded-md border border-slate-300 p-2 text-sm" value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} /></Field>
      <p className="text-xs text-slate-600">{t("cert.placeholders")}: {"{{student}} {{program}} {{group}} {{issued}} {{expires}} {{school}} {{hours}}"}</p>
      {v.signatories.map((s, i) => (
        <div key={i} className="flex flex-wrap items-end gap-2">
          <Field label={`${t("cert.signatory")} ${i + 1}`}><Input value={s.name} onChange={(e) => setV({ ...v, signatories: v.signatories.map((x, j) => j === i ? { ...x, name: e.target.value } : x) })} /></Field>
          <Field label={t("cert.role")}><Input value={s.role} onChange={(e) => setV({ ...v, signatories: v.signatories.map((x, j) => j === i ? { ...x, role: e.target.value } : x) })} /></Field>
        </div>
      ))}
      {v.signatories.length < 3 && <div><Button type="button" variant="ghost" onClick={() => setV({ ...v, signatories: [...v.signatories, { name: "", role: "" }] })}>{t("cert.addSignatory")}</Button></div>}
      <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={v.active} onChange={(e) => setV({ ...v, active: e.target.checked })} />{t("cert.activeLabel")}</label>
      {error && <ErrorBox message={error} />}
      <div className="flex gap-2"><Button type="submit">{t("cert.save")}</Button><Button type="button" variant="ghost" onClick={onDone}>{t("cert.cancel")}</Button></div>
    </form>
  );
}

function SettingsTab() {
  const { t } = useSession();
  const s = useApi<{ prefix: string; brandColor: string; publicName: "masked" | "full" }>("/v1/certificates/settings");
  if (!s.data) return <Loading />;
  return <SettingsForm initial={s.data} onSaved={s.reload} t={t} />;
}
function SettingsForm({ initial, onSaved, t }: { initial: { prefix: string; brandColor: string; publicName: "masked" | "full" }; onSaved: () => void; t: ReturnType<typeof useSession>["t"] }) {
  const [v, setV] = useState(initial);
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <Card title={t("cert.tab.settings")}>
      <form className="flex flex-wrap items-end gap-2" onSubmit={async (e) => { e.preventDefault(); setError(null); try { await api("/v1/certificates/settings", { method: "PUT", body: v }); setMsg(t("cert.saved")); onSaved(); } catch (err) { setError((err as Error).message); } }}>
        <Field label={t("cert.prefix")}><Input value={v.prefix} onChange={(e) => setV({ ...v, prefix: e.target.value.toUpperCase() })} /></Field>
        <Field label={t("cert.color")}><Input type="color" value={v.brandColor} onChange={(e) => setV({ ...v, brandColor: e.target.value })} /></Field>
        <Field label={t("cert.publicName")}><Select value={v.publicName} onChange={(e) => setV({ ...v, publicName: e.target.value as "masked" | "full" })}><option value="masked">{t("cert.publicMasked")}</option><option value="full">{t("cert.publicFull")}</option></Select></Field>
        <Button type="submit">{t("cert.save")}</Button>
        {msg && <span role="status" className="text-sm text-green-800">{msg}</span>}
      </form>
      {error && <ErrorBox message={error} />}
    </Card>
  );
}
