"use client";

import { useState, type FormEvent } from "react";
import type { MessageKey } from "@edu/shared";
import { api, API_URL } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, useFormat } from "@/components/ui";
import { toBase64 } from "@/components/records";

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

export interface LearningFile { id: string; filename: string; contentType: string; sizeBytes: number }

export interface LearnerAssessment {
  id: string; groupId: string; kind: string; title: string; instructions: string; weight: number;
  scheduledAt: string | null; dueAt: string | null; acceptsSubmissions: boolean; submittedAt: string | null; late: boolean;
  status: "open" | "submitted" | "graded" | "missing" | "not_required";
  grade: null | { score: number | null; excused: boolean; feedback: string; version: number; corrected: boolean; publishedAt: string | null; label: string | null; passed: boolean | null };
  scale: { name: string; kind: string; minValue: number; maxValue: number; passValue: number };
  files: LearningFile[];
}
export interface Subject {
  groupId: string; groupName: string; programName: string;
  average: null | { percent: number; onDefaultScale: number | null; defaultScaleName: string | null; gradedCount: number };
  progress: { assessmentId: string; title: string; at: string; percent: number }[];
  attendanceRate: number | null; missing: number;
  certificate: { attendanceOk: boolean | null; gradesOk: boolean | null; eligible: boolean | null; rule: { minAttendancePercent: number } };
}
export interface LearningRecordData {
  studentId: string; subjects: Subject[]; assessments: LearnerAssessment[]; upcoming: LearnerAssessment[];
  lessons: { id: string; groupId: string; title: string; body: string; publishedAt: string; classDate: string | null; files: LearningFile[] }[];
}

export function useNum() {
  const { locale } = useSession();
  return (n: number | null | undefined, digits = 2) => {
    if (n === null || n === undefined) return "–";
    const s = String(Math.round(n * 10 ** digits) / 10 ** digits);
    return locale === "en" ? s : s.replace(".", ",");
  };
}

/** Links last five minutes: one is requested only when the person opens the file. */
export function FileLinks({ files, onError }: { files: LearningFile[]; onError: (m: string) => void }) {
  const { t } = useSession();
  if (!files.length) return null;
  const open = async (id: string) => {
    try {
      const { url } = await api<{ url: string }>(`/v1/learning-files/${id}/link`, { body: {} });
      window.open(`${API_URL}${url}`, "_blank", "noopener");
    } catch (e) { onError((e as Error).message); }
  };
  return (
    <ul className="mt-1 flex flex-wrap gap-2">
      {files.map((f) => (
        <li key={f.id}>
          <button type="button" onClick={() => void open(f.id)} className="rounded border border-slate-300 px-2 py-1 text-xs text-blue-800 hover:bg-slate-50">
            📎 {f.filename} · {t("learn.open")}
          </button>
        </li>
      ))}
    </ul>
  );
}

/** Uploads one file to a lesson or assessment. */
export function AttachFile({ path, onDone }: { path: string; onDone: () => void }) {
  const { t } = useSession();
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!file) return;
    if (file.size > MAX_FILE_BYTES) return setError(t("docs.tooLarge"));
    setBusy(true); setError(null);
    try {
      await api(path, { body: { filename: file.name, contentType: file.type, dataBase64: await toBase64(file) } });
      setFile(null); (e.target as HTMLFormElement).reset(); onDone();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="mt-2 flex flex-wrap items-center gap-2 text-sm">
      <label className="sr-only" htmlFor={`f-${path}`}>{t("learn.attach")}</label>
      <input id={`f-${path}`} type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-xs" />
      <Button type="submit" variant="secondary" disabled={!file || busy}>{t("learn.upload")}</Button>
      {error && <span role="alert" className="text-xs text-red-800">{error}</span>}
    </form>
  );
}

/** Tiny progress chart: one point per published grade, as a share of its scale. */
function Spark({ points, label }: { points: { percent: number; title: string }[]; label: string }) {
  if (points.length < 2) return null;
  const w = 160, h = 40;
  const xy = points.map((p, i) => [(i / (points.length - 1)) * (w - 8) + 4, h - 4 - (p.percent / 100) * (h - 8)] as const);
  return (
    <svg width={w} height={h} role="img" aria-label={`${label}: ${points.map((p) => `${p.title} ${Math.round(p.percent)}%`).join(", ")}`} className="text-blue-700">
      <polyline fill="none" stroke="currentColor" strokeWidth="2" points={xy.map(([x, y]) => `${x},${y}`).join(" ")} />
      {xy.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="3" fill="currentColor" />)}
    </svg>
  );
}

const STATUS_TONE: Record<string, "green" | "amber" | "red" | "slate" | "blue"> = { open: "blue", submitted: "green", graded: "green", missing: "red", not_required: "slate" };

/**
 * Grades, assignments and materials of one student. The student can hand in
 * work and take quizzes; guardians and staff see the same record read-only.
 */
export function LearningRecord({ studentId, canSubmit }: { studentId: string; canSubmit: boolean }) {
  const { t } = useSession();
  const fmt = useFormat();
  const num = useNum();
  const rec = useApi<LearningRecordData>(`/v1/students/${studentId}/learning`);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<string | null>(null);
  if (rec.loading && !rec.data) return <Loading />;
  if (rec.error) return <ErrorBox message={rec.error} onRetry={rec.reload} />;
  if (!rec.data) return null;
  const d = rec.data;
  const groupName = (id: string) => d.subjects.find((s) => s.groupId === id)?.groupName ?? "";
  return (
    <div className="flex flex-col gap-4">
      {error && <ErrorBox message={error} />}
      <Card title={t("my.subjects")}>
        {d.subjects.length === 0 ? <Empty /> : (
          <ul className="flex flex-col gap-3">
            {d.subjects.map((s) => (
              <li key={s.groupId} className="rounded-md border border-slate-200 p-3">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold">{s.groupName}</div>
                    <div className="text-xs text-slate-600">{s.programName}</div>
                  </div>
                  <div className="text-right">
                    <div className="text-xs text-slate-600">{t("my.average")}</div>
                    {s.average
                      ? <div className="text-lg font-bold tabular-nums">{num(s.average.onDefaultScale)} <span className="text-sm font-normal text-slate-600">({num(s.average.percent, 1)} %)</span></div>
                      : <div className="text-sm text-slate-600">{t("my.noGrades")}</div>}
                  </div>
                </div>
                <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
                  <span>{t("my.attendance")}: <strong className="tabular-nums">{s.attendanceRate === null ? "–" : `${num(s.attendanceRate / 100, 1)} %`}</strong></span>
                  {s.missing > 0 && <Badge tone="red">{t("my.missing").replace("{n}", String(s.missing))}</Badge>}
                  <span className="flex items-center gap-1">
                    {t("my.certificate")}:
                    <Badge tone={s.certificate.eligible ? "green" : s.certificate.eligible === false ? "amber" : "slate"}>
                      {t(s.certificate.eligible ? "my.cert.eligible" : s.certificate.eligible === false ? "my.cert.notYet" : "my.cert.unknown")}
                    </Badge>
                  </span>
                  <Spark points={s.progress} label={t("my.progress")} />
                </div>
                <p className="mt-1 text-xs text-slate-500">{t("my.cert.rule").replace("{a}", String(s.certificate.rule.minAttendancePercent))}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {d.upcoming.length > 0 && (
        <Card title={t("my.upcoming")}>
          <ul className="flex flex-col gap-1 text-sm">
            {d.upcoming.map((a) => (
              <li key={a.id} className="flex flex-wrap items-center gap-2">
                <span className="tabular-nums font-medium">{fmt.dateTime(a.dueAt ?? a.scheduledAt!)}</span>
                <Badge>{t(`learn.kind.${a.kind}` as MessageKey)}</Badge>
                <span>{a.title} · {groupName(a.groupId)}</span>
              </li>
            ))}
          </ul>
        </Card>
      )}

      <Card title={t("my.assessments")}>
        {d.assessments.length === 0 ? <Empty /> : (
          <ul className="flex flex-col gap-2">
            {d.assessments.map((a) => (
              <li key={a.id} className="rounded-md border border-slate-200 p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <Badge>{t(`learn.kind.${a.kind}` as MessageKey)}</Badge>
                    <span className="font-semibold">{a.title}</span>
                    <span className="text-sm text-slate-600">{groupName(a.groupId)}</span>
                  </div>
                  <Badge tone={STATUS_TONE[a.status]}>{t(`my.status.${a.status}` as MessageKey)}</Badge>
                </div>
                <div className="mt-1 text-sm text-slate-700">
                  {a.dueAt && <span>{t("learn.dueAt")}: {fmt.dateTime(a.dueAt)} </span>}
                  {a.scheduledAt && <span>· {t("learn.scheduledAt")}: {fmt.dateTime(a.scheduledAt)}</span>}
                  {a.submittedAt && <span> · {t("my.submittedAt").replace("{t}", fmt.dateTime(a.submittedAt))}{a.late ? ` (${t("learn.late")})` : ""}</span>}
                </div>
                {a.instructions && <p className="mt-1 whitespace-pre-wrap text-sm text-slate-800">{a.instructions}</p>}
                <FileLinks files={a.files} onError={setError} />
                {a.grade && (
                  <div className="mt-2 rounded bg-slate-50 p-2 text-sm">
                    <div className="flex flex-wrap items-center gap-2">
                      <span>{t("learn.score")}:</span>
                      {a.grade.excused ? <Badge>{t("learn.excused")}</Badge> : (
                        <strong className="text-lg tabular-nums">{num(a.grade.score)}</strong>
                      )}
                      {!a.grade.excused && <span className="text-xs text-slate-600">({a.scale.name})</span>}
                      {a.grade.label && <Badge tone={a.grade.passed ? "green" : "red"}>{a.grade.label}</Badge>}
                      {!a.grade.label && a.grade.passed !== null && <Badge tone={a.grade.passed ? "green" : "red"}>{t(a.grade.passed ? "my.passed" : "my.failed")}</Badge>}
                      {a.grade.corrected && <Badge tone="purple">{t("my.corrected")}</Badge>}
                    </div>
                    {a.grade.feedback && <p className="mt-1 whitespace-pre-wrap">{a.grade.feedback}</p>}
                  </div>
                )}
                {canSubmit && a.acceptsSubmissions && !a.grade && (
                  open === a.id
                    ? (a.kind === "quiz"
                      ? <QuizTaker id={a.id} onDone={() => { setOpen(null); rec.reload(); }} />
                      : <HandIn id={a.id} onDone={() => { setOpen(null); rec.reload(); }} />)
                    : <Button className="mt-2" variant="secondary" onClick={() => setOpen(a.id)}>{a.kind === "quiz" ? t(a.submittedAt ? "my.retakeQuiz" : "my.takeQuiz") : t(a.submittedAt ? "my.resubmit" : "my.handIn")}</Button>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>

      <Card title={t("my.materials")}>
        {d.lessons.length === 0 ? <Empty /> : (
          <ul className="flex flex-col gap-2">
            {d.lessons.map((l) => (
              <li key={l.id} className="rounded-md border border-slate-200 p-3 text-sm">
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-semibold">{l.title}</span>
                  <span className="text-xs text-slate-600">{groupName(l.groupId)} · {l.classDate ? fmt.date(l.classDate) : fmt.dateTime(l.publishedAt)}</span>
                </div>
                {l.body && <p className="mt-1 whitespace-pre-wrap text-slate-800">{l.body}</p>}
                <FileLinks files={l.files} onError={setError} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}

function HandIn({ id, onDone }: { id: string; onDone: () => void }) {
  const { t } = useSession();
  const [body, setBody] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (file && file.size > MAX_FILE_BYTES) return setError(t("docs.tooLarge"));
    setBusy(true); setError(null);
    try {
      const files = file ? [{ filename: file.name, contentType: file.type, dataBase64: await toBase64(file) }] : [];
      await api(`/v1/assessments/${id}/submissions`, { body: { body, files } });
      onDone();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="mt-2 flex flex-col gap-2">
      <Field label={t("my.answer")}>
        <textarea value={body} onChange={(e) => setBody(e.target.value)} rows={4} className="rounded-md border border-slate-300 p-2 text-sm" />
      </Field>
      <Field label={t("learn.attach")}>
        <input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} className="text-sm" />
      </Field>
      {error && <ErrorBox message={error} />}
      <div><Button type="submit" disabled={busy || (!body.trim() && !file)}>{t("my.handIn")}</Button></div>
    </form>
  );
}

interface QuizPaper { id: string; title: string; questions: { id: string; kind: string; prompt: string; options: string[]; points: number }[] }

function QuizTaker({ id, onDone }: { id: string; onDone: () => void }) {
  const { t } = useSession();
  const paper = useApi<QuizPaper>(`/v1/assessments/${id}/quiz`);
  const [answers, setAnswers] = useState<Record<string, number[] | string>>({});
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  if (paper.loading && !paper.data) return <Loading />;
  if (paper.error) return <ErrorBox message={paper.error} onRetry={paper.reload} />;
  if (!paper.data) return null;
  if (done) return <p role="status" className="mt-2 text-sm text-green-900">{t("my.quizDone")} <Button variant="ghost" onClick={onDone}>OK</Button></p>;
  const toggle = (q: string, i: number, single: boolean) => setAnswers((a) => {
    const cur = Array.isArray(a[q]) ? (a[q] as number[]) : [];
    return { ...a, [q]: single ? [i] : cur.includes(i) ? cur.filter((x) => x !== i) : [...cur, i] };
  });
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await api(`/v1/assessments/${id}/submissions`, { body: { answers } }); setDone(true); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className="mt-2 flex flex-col gap-3">
      {paper.data.questions.map((q, n) => (
        <fieldset key={q.id} className="rounded border border-slate-200 p-2">
          <legend className="px-1 text-sm font-semibold">{n + 1}. {q.prompt} <span className="font-normal text-slate-600">({q.points} {t("learn.points").toLowerCase()})</span></legend>
          {q.kind === "short_text"
            ? <Input aria-label={q.prompt} value={(answers[q.id] as string) ?? ""} onChange={(e) => setAnswers((a) => ({ ...a, [q.id]: e.target.value }))} />
            : q.options.map((o, i) => (
              <label key={i} className="flex items-center gap-2 text-sm">
                <input type={q.kind === "single_choice" ? "radio" : "checkbox"} name={q.id}
                  checked={Array.isArray(answers[q.id]) && (answers[q.id] as number[]).includes(i)}
                  onChange={() => toggle(q.id, i, q.kind === "single_choice")} />
                {o}
              </label>
            ))}
        </fieldset>
      ))}
      {error && <ErrorBox message={error} />}
      <div><Button type="submit" disabled={busy}>{t("my.submitQuiz")}</Button></div>
    </form>
  );
}
