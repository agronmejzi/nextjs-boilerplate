"use client";

import { useState, type FormEvent, type ReactNode } from "react";
import type { MessageKey } from "@edu/shared";
import { api, API_URL } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Select, Table, useFormat } from "@/components/ui";

const KINDS = ["photo", "id_document", "contract", "medical", "other"] as const;
const MAX_BYTES = 5 * 1024 * 1024;

interface DocRow { id: string; kind: string; filename: string; contentType: string; sizeBytes: number; createdAt: string }
interface ContactRow { id: string; name: string; relationship: string; phone: string; priority: number }

export function toBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function StudentDocuments({ studentId, canEdit }: { studentId: string; canEdit: boolean }) {
  const { t, can } = useSession();
  const fmt = useFormat();
  const docs = useApi<DocRow[]>(`/v1/students/${studentId}/documents`);
  const [kind, setKind] = useState<string>("photo");
  const [file, setFile] = useState<File | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const upload = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    setError(null);
    if (file.size > MAX_BYTES) return setError(t("docs.tooLarge"));
    setBusy(true);
    try {
      await api(`/v1/students/${studentId}/documents`, {
        body: { kind, filename: file.name, contentType: file.type, dataBase64: await toBase64(file) },
      });
      setFile(null);
      (e.target as HTMLFormElement).reset();
      docs.reload();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  // Links last five minutes, so one is requested only when the person opens the file.
  const open = async (id: string) => {
    setError(null);
    try {
      const { url } = await api<{ url: string }>(`/v1/documents/${id}/link`, { body: {} });
      window.open(`${API_URL}${url}`, "_blank", "noopener");
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Card title={t("docs.title")}>
      {docs.error && <ErrorBox message={docs.error} onRetry={docs.reload} />}
      {docs.data && docs.data.length === 0 && <Empty />}
      {docs.data && docs.data.length > 0 && (
        <ul className="mb-4 flex flex-col gap-2">
          {docs.data.map((d) => (
            <li key={d.id} className="flex flex-wrap items-center justify-between gap-2 rounded-[10px] border border-line p-2 text-sm">
              <div>
                <div className="font-medium">{d.filename}</div>
                <div className="text-xs text-slate-600">{fmt.date(d.createdAt.slice(0, 10))} · {Math.max(1, Math.round(d.sizeBytes / 1024))} KB</div>
              </div>
              <div className="flex items-center gap-2">
                <Badge tone={d.kind === "medical" ? "red" : "slate"}>{t(`docs.kind.${d.kind}` as MessageKey)}</Badge>
                <Button variant="secondary" onClick={() => void open(d.id)}>{t("docs.open")}</Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form onSubmit={upload} className="flex flex-col gap-3">
          <Field label={t("docs.kind")}>
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>
              {KINDS.filter((k) => k !== "medical" || can("students.documents.sensitive")).map((k) => (
                <option key={k} value={k}>{t(`docs.kind.${k}` as MessageKey)}</option>
              ))}
            </Select>
          </Field>
          <Field label={t("docs.file")}>
            <Input type="file" required accept="image/jpeg,image/png,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          </Field>
          {error && <ErrorBox message={error} />}
          <Button type="submit" disabled={busy || !file}>{t("docs.upload")}</Button>
        </form>
      )}
      {!canEdit && error && <ErrorBox message={error} />}
    </Card>
  );
}

export function EmergencyContacts({ studentId, canEdit }: { studentId: string; canEdit: boolean }) {
  const { t } = useSession();
  const list = useApi<ContactRow[]>(`/v1/students/${studentId}/contacts`);
  const [form, setForm] = useState({ name: "", relationship: "", phone: "", priority: "1" });
  const [error, setError] = useState<string | null>(null);
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm({ ...form, [k]: e.target.value });

  const add = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      await api(`/v1/students/${studentId}/contacts`, { body: { ...form, priority: Number(form.priority), isEmergency: true } });
      setForm({ name: "", relationship: "", phone: "", priority: "1" });
      list.reload();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  return (
    <Card title={t("contacts.title")}>
      {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
      {list.data && list.data.length === 0 && <Empty />}
      {list.data && list.data.length > 0 && (
        <ul className="mb-4 flex flex-col gap-1 text-sm">
          {list.data.map((c) => (
            <li key={c.id} className="flex justify-between rounded-[10px] border border-line p-2">
              <span><span className="font-medium">{c.priority}. {c.name}</span> <span className="text-slate-600">({c.relationship})</span></span>
              <a className="text-blue-800 underline" href={`tel:${c.phone.replace(/\s/g, "")}`}>{c.phone}</a>
            </li>
          ))}
        </ul>
      )}
      {canEdit && (
        <form onSubmit={add} className="grid gap-3 sm:grid-cols-2">
          <Field label={t("contacts.name")}><Input required value={form.name} onChange={set("name")} /></Field>
          <Field label={t("contacts.relationship")}><Input required value={form.relationship} onChange={set("relationship")} /></Field>
          <Field label={t("contacts.phone")}><Input required type="tel" value={form.phone} onChange={set("phone")} /></Field>
          <Field label={t("contacts.priority")}>
            <Select value={form.priority} onChange={set("priority")}>{[1, 2, 3, 4, 5].map((n) => <option key={n}>{n}</option>)}</Select>
          </Field>
          {error && <div className="sm:col-span-2"><ErrorBox message={error} /></div>}
          <div className="sm:col-span-2"><Button type="submit">{t("contacts.add")}</Button></div>
        </form>
      )}
    </Card>
  );
}

interface ImportPreview {
  total: number; ok: number; duplicates: number; errors: number; errorCsv: string | null;
  rows: { line: number; status: "ok" | "error" | "duplicate"; errors: string[]; values: Record<string, string>; duplicateOf?: string[] }[];
}

export function StudentImport({ onImported, bare = false }: { onImported: () => void; bare?: boolean }) {
  const { t } = useSession();
  const [csv, setCsv] = useState<string | null>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [includeDuplicates, setIncludeDuplicates] = useState(false);
  const [done, setDone] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = async (file: File | undefined) => {
    setPreview(null); setDone(null); setError(null);
    if (!file) return setCsv(null);
    const text = await file.text();
    setCsv(text);
    try { setPreview(await api<ImportPreview>("/v1/students/import/preview", { body: { csv: text } })); }
    catch (err) { setError((err as Error).message); }
  };

  const commit = async () => {
    if (!csv) return;
    setError(null);
    try {
      const r = await api<{ created: number }>("/v1/students/import/commit", { body: { csv, includeDuplicates } });
      setDone(r.created);
      setPreview(null);
      onImported();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const downloadErrors = () => {
    if (!preview?.errorCsv) return;
    const url = URL.createObjectURL(new Blob(["﻿" + preview.errorCsv], { type: "text/csv;charset=utf-8" }));
    const a = document.createElement("a");
    a.href = url; a.download = "import-errors.csv"; a.click();
    URL.revokeObjectURL(url);
  };

  const tone = { ok: "green", duplicate: "amber", error: "red" } as const;
  const wrap = (children: ReactNode) => bare ? <div>{children}</div> : <Card title={t("import.title")}>{children}</Card>;
  return wrap(
    <>
      <p className="mb-3 text-sm text-slate-600">{t("import.hint")}</p>
      <Field label={t("import.file")}><Input type="file" accept=".csv,text/csv" onChange={(e) => void load(e.target.files?.[0])} /></Field>
      {error && <div className="mt-3"><ErrorBox message={error} /></div>}
      {done !== null && <p role="status" className="mt-3 text-sm text-green-800">✓ {t("import.done").replace("{created}", String(done))}</p>}
      {preview && (
        <div className="mt-4 flex flex-col gap-3">
          <p className="text-sm font-medium">
            {t("import.summary").replace("{ok}", String(preview.ok)).replace("{duplicates}", String(preview.duplicates)).replace("{errors}", String(preview.errors))}
          </p>
          <Table head={[t("import.line"), t("students.firstName"), t("students.lastName"), t("students.dob"), t("students.campus"), ""]}>
            {preview.rows.map((r) => (
              <tr key={r.line} className="border-t border-slate-100 align-top">
                <td className="py-2">{r.line}</td>
                <td>{r.values.first_name}</td>
                <td>{r.values.last_name}</td>
                <td>{r.values.date_of_birth}</td>
                <td>{r.values.campus}</td>
                <td>
                  <Badge tone={tone[r.status]}>{t(`import.status.${r.status}` as MessageKey)}</Badge>
                  {r.errors.length > 0 && <div className="mt-1 text-xs text-red-800">{r.errors.join("; ")}</div>}
                  {r.duplicateOf && <div className="mt-1 text-xs text-amber-900">{r.duplicateOf.join(", ")}</div>}
                </td>
              </tr>
            ))}
          </Table>
          {preview.duplicates > 0 && (
            <label className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={includeDuplicates} onChange={(e) => setIncludeDuplicates(e.target.checked)} />
              {t("import.includeDuplicates")}
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => void commit()} disabled={preview.ok + (includeDuplicates ? preview.duplicates : 0) === 0}>{t("import.commit")}</Button>
            {preview.errorCsv && <Button variant="secondary" onClick={downloadErrors}>{t("import.downloadErrors")}</Button>}
          </div>
        </div>
      )}
    </>,
  );
}

interface CredentialRow { id: string; kind: string; label: string; active: boolean; createdAt: string }

/** Campus card / QR code for scanners (requirement 13). The QR content is shown once, to print. */
export function StudentCredentials({ studentId, studentName }: { studentId: string; studentName: string }) {
  const { t } = useSession();
  const fmt = useFormat();
  const list = useApi<CredentialRow[]>(`/v1/students/${studentId}/credentials`);
  const [qr, setQr] = useState<{ value: string; image: string } | null>(null);
  const [card, setCard] = useState("");
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<void>) => { setError(null); try { await fn(); list.reload(); } catch (e) { setError((e as Error).message); } };
  const issueQr = () => run(async () => {
    const r = await api<{ qrValue: string }>(`/v1/students/${studentId}/credentials`, { body: { kind: "qr" } });
    const QRCode = (await import("qrcode")).default;
    setQr({ value: r.qrValue, image: await QRCode.toDataURL(r.qrValue, { margin: 1, width: 220 }) });
  });
  const addCard = (e: FormEvent) => { e.preventDefault(); void run(async () => { await api(`/v1/students/${studentId}/credentials`, { body: { kind: "rfid", value: card } }); setCard(""); }); };
  return (
    <Card title={t("cred.title")}>
      {list.data && list.data.length === 0 && <Empty />}
      <ul className="mb-3 flex flex-col gap-1 text-sm">
        {list.data?.map((c) => (
          <li key={c.id} className="flex flex-wrap items-center gap-2">
            <Badge tone={c.active ? "green" : "slate"}>{t(`kind.${c.kind}` as MessageKey)}</Badge>
            <span className="font-mono">{c.label}</span>
            <span className="text-xs text-slate-600">{fmt.date(c.createdAt.slice(0, 10))}</span>
            {c.active
              ? <Button variant="ghost" className="ml-auto" onClick={() => void run(async () => { await api(`/v1/credentials/${c.id}/revoke`, { body: {} }); })}>{t("cred.revoke")}</Button>
              : <span className="ml-auto text-xs text-slate-500">{t("cred.inactive")}</span>}
          </li>
        ))}
      </ul>
      <div className="flex flex-col gap-3">
        <Button onClick={() => void issueQr()}>{t("cred.issueQr")}</Button>
        {qr && (
          <figure className="flex flex-col items-center gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-center text-xs">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={qr.image} alt={`QR ${studentName}`} width={220} height={220} />
            <figcaption className="font-semibold">{studentName}</figcaption>
            <code className="break-all">{qr.value}</code>
            <p>{t("cred.qrOnce")}</p>
          </figure>
        )}
        <form onSubmit={addCard} className="flex items-end gap-2">
          <Field label={t("cred.rfid")}><Input required minLength={4} value={card} onChange={(e) => setCard(e.target.value)} /></Field>
          <Button type="submit" variant="secondary">{t("cred.addCard")}</Button>
        </form>
        {error && <ErrorBox message={error} />}
      </div>
    </Card>
  );
}
