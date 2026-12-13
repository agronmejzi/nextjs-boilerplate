"use client";

import Link from "next/link";
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { pointsToScore, validScore, type MessageKey, type Scale } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Input, Loading, PageTitle, useFormat } from "@/components/ui";
import { FileLinks, useNum, type LearningFile } from "@/components/learning";

interface Row {
  studentId: string; name: string; studentNumber: string;
  submissionId: string | null; submissionBody: string | null; answers: Record<string, number[] | string> | null; submittedAt: string | null; late: boolean | null;
  autoPoints: number | null; autoMax: number | null; needsReview: boolean | null;
  gradeId: string | null; score: number | null; excused: boolean | null; rubricScores: Record<string, number> | null; feedback: string | null;
  status: "draft" | "published" | null; version: number | null; autoGraded: boolean; label: string | null;
  submissionFiles: LearningFile[];
  history: { version: number; action: string; score: number | null; excused: boolean; reason: string | null; at: string; actor: string | null }[];
}
interface Book {
  assessment: {
    id: string; groupId: string; groupName: string; kind: string; title: string; instructions: string; weight: number; status: string;
    scheduledAt: string | null; dueAt: string | null; rubric: { id: string; title: string; maxPoints: number }[] | null;
    scale: Scale & { name: string }; files: LearningFile[];
  };
  canEdit: boolean;
  questions: { id: string; kind: string; prompt: string; options: string[]; correct: (number | string)[]; points: number }[];
  rows: Row[];
}
interface Edit { score: string; rubric: Record<string, string>; excused: boolean; feedback: string; reason: string; dirty: boolean }

export default function GradebookPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useSession();
  const fmt = useFormat();
  const num = useNum();
  const book = useApi<Book>(`/v1/assessments/${id}/gradebook`);
  const [edits, setEdits] = useState<Record<string, Edit>>({});
  const [correcting, setCorrecting] = useState<string | null>(null);
  const [showHistory, setShowHistory] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!book.data) return;
    setEdits(Object.fromEntries(book.data.rows.map((r) => [r.studentId, {
      score: r.score === null ? "" : String(r.score),
      rubric: Object.fromEntries((book.data!.assessment.rubric ?? []).map((c) => [c.id, r.rubricScores?.[c.id] !== undefined ? String(r.rubricScores[c.id]) : ""])),
      excused: !!r.excused, feedback: r.feedback ?? "", reason: "", dirty: false,
    }])));
  }, [book.data]);

  if (book.loading && !book.data) return <Loading />;
  if (book.error) return <ErrorBox message={book.error} onRetry={book.reload} />;
  if (!book.data) return null;
  const { assessment: a, rows, canEdit, questions } = book.data;
  const rubric = a.rubric;
  const set = (sid: string, patch: Partial<Edit>) => setEdits((e) => ({ ...e, [sid]: { ...e[sid]!, ...patch, dirty: true } }));
  const parse = (s: string) => Number(s.replace(",", "."));

  /** Score preview for a rubric row, computed exactly as the server will. */
  const rubricPreview = (e: Edit) => {
    if (!rubric) return null;
    const vals = rubric.map((c) => e.rubric[c.id]);
    if (vals.some((v) => v === "" || v === undefined)) return null;
    const earned = vals.reduce((s, v) => s + Number(v), 0);
    return pointsToScore(earned, rubric.reduce((s, c) => s + c.maxPoints, 0), a.scale);
  };
  const payload = (e: Edit) => ({
    excused: e.excused, feedback: e.feedback,
    ...(e.excused ? {} : rubric ? { rubricScores: Object.fromEntries(Object.entries(e.rubric).map(([k, v]) => [k, Number(v)])) } : { score: parse(e.score) }),
  });

  const saveDrafts = async () => {
    setError(null); setNotice(null);
    const grades = rows.filter((r) => r.status !== "published" && edits[r.studentId]?.dirty).map((r) => ({ studentId: r.studentId, ...payload(edits[r.studentId]!) }));
    const bad = grades.find((g) => "score" in g && !validScore(g.score as number, a.scale));
    if (bad) return setError(`${t("learn.score")}: ${a.scale.minValue}–${a.scale.maxValue}`);
    if (!grades.length) return;
    setBusy(true);
    try { await api(`/v1/assessments/${id}/grades`, { body: { grades } }); setNotice(t("learn.saved")); book.reload(); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const publish = async () => {
    setError(null); setNotice(null); setBusy(true);
    try { const r = await api<{ published: number }>(`/v1/assessments/${id}/grades/publish`, { body: {} }); setNotice(t("learn.publishedCount").replace("{n}", String(r.published))); book.reload(); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const correct = async (r: Row) => {
    const e = edits[r.studentId]!;
    setError(null); setBusy(true);
    try { await api(`/v1/grades/${r.gradeId}/correction`, { body: { ...payload(e), reason: e.reason } }); setCorrecting(null); book.reload(); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  const drafts = rows.filter((r) => r.status === "draft").length;

  const gradeInputs = (r: Row, e: Edit) => (
    <div className="flex flex-col gap-1">
      {rubric ? (
        <div className="flex flex-wrap gap-1">
          {rubric.map((c) => (
            <label key={c.id} className="flex flex-col text-xs">
              <span>{c.title} (≤{c.maxPoints})</span>
              <Input type="number" min={0} max={c.maxPoints} className="w-20" disabled={e.excused} value={e.rubric[c.id] ?? ""}
                onChange={(ev) => set(r.studentId, { rubric: { ...e.rubric, [c.id]: ev.target.value } })} aria-label={`${r.name}: ${c.title}`} />
            </label>
          ))}
          <span className="self-end text-sm font-semibold tabular-nums">= {num(rubricPreview(e))}</span>
        </div>
      ) : (
        <Input inputMode="decimal" className="w-24" disabled={e.excused} value={e.score} aria-label={`${r.name}: ${t("learn.score")}`}
          onChange={(ev) => set(r.studentId, { score: ev.target.value })} />
      )}
      <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={e.excused} onChange={(ev) => set(r.studentId, { excused: ev.target.checked })} />{t("learn.excused")}</label>
      <Input placeholder={t("learn.feedback")} aria-label={`${r.name}: ${t("learn.feedback")}`} value={e.feedback} onChange={(ev) => set(r.studentId, { feedback: ev.target.value })} />
    </div>
  );

  return (
    <div>
      <Link href={`/app/learning?group=${a.groupId}`} className="text-sm text-blue-800 hover:underline">← {t("learn.back")}</Link>
      <PageTitle sub={`${a.groupName} · ${a.scale.name} · ${t("learn.weight")} ${a.weight}${a.dueAt ? ` · ${t("learn.dueAt")}: ${fmt.dateTime(a.dueAt)}` : ""}`}>
        <span className="flex flex-wrap items-center gap-2">{a.title}<Badge>{t(`learn.kind.${a.kind}` as MessageKey)}</Badge>
          <Badge tone={a.status === "published" ? "green" : "amber"}>{t(a.status === "published" ? "learn.published" : a.status === "cancelled" ? "learn.cancelled" : "learn.draft")}</Badge></span>
      </PageTitle>
      {a.instructions && <p className="mb-2 whitespace-pre-wrap text-sm">{a.instructions}</p>}
      <FileLinks files={a.files} onError={setError} />
      <p className="my-3 rounded-md border border-blue-200 bg-blue-50 p-2 text-sm text-blue-900">{t("learn.publishHint")}</p>
      {error && <ErrorBox message={error} />}
      {notice && <p role="status" className="mb-2 text-sm text-green-900">{notice}</p>}
      <Card title={t("learn.gradebook")} actions={canEdit && (
        <div className="flex flex-wrap gap-2">
          <Button variant="secondary" disabled={busy} onClick={() => void saveDrafts()}>{t("learn.saveDrafts")}</Button>
          <Button disabled={busy || drafts === 0 || a.status !== "published"} title={a.status !== "published" ? t("learn.publishAssessmentFirst") : undefined} onClick={() => void publish()}>
            {t("learn.publishGrades")} ({drafts})
          </Button>
        </div>
      )}>
        <ul className="flex flex-col divide-y divide-slate-100">
          {rows.map((r) => {
            const e = edits[r.studentId];
            if (!e) return null;
            return (
              <li key={r.studentId} className="grid gap-3 py-3 md:grid-cols-[180px_1fr_260px]">
                <div>
                  <div className="font-semibold">{r.name}</div>
                  <div className="text-xs text-slate-600">{r.studentNumber}</div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {r.status && <Badge tone={r.status === "published" ? "green" : "amber"}>{t(r.status === "published" ? "learn.published" : "learn.draft")}{r.version && r.version > 1 ? ` · ${t("learn.version").replace("{v}", String(r.version))}` : ""}</Badge>}
                    {r.label && <Badge tone="blue">{r.label}</Badge>}
                  </div>
                </div>
                <div className="text-sm">
                  {r.submittedAt ? (
                    <>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                        <span>{fmt.dateTime(r.submittedAt)}</span>
                        {r.late && <Badge tone="amber">{t("learn.late")}</Badge>}
                        {r.autoPoints !== null && <Badge tone="blue">{t("learn.autoMarked").replace("{p}", num(r.autoPoints)).replace("{m}", String(r.autoMax))}</Badge>}
                        {r.needsReview && <Badge tone="amber">{t("learn.needsReview")}</Badge>}
                      </div>
                      {r.submissionBody && <p className="mt-1 whitespace-pre-wrap">{r.submissionBody}</p>}
                      {r.answers && (
                        <ol className="mt-1 list-decimal pl-5 text-xs">
                          {questions.map((q) => {
                            const ans = r.answers![q.id];
                            const text = Array.isArray(ans) ? ans.map((i) => q.options[i]).join(", ") : ans ?? "–";
                            return <li key={q.id}><span className="text-slate-600">{q.prompt}</span> → <strong>{text || "–"}</strong></li>;
                          })}
                        </ol>
                      )}
                      <FileLinks files={r.submissionFiles} onError={setError} />
                    </>
                  ) : <span className="text-slate-500">{t("learn.notSubmitted")}</span>}
                  {r.history.length > 0 && (
                    <div className="mt-1">
                      <Button variant="ghost" onClick={() => setShowHistory(showHistory === r.studentId ? null : r.studentId)}>{t("learn.history")} ({r.history.length})</Button>
                      {showHistory === r.studentId && (
                        <ul className="text-xs text-slate-700">
                          {r.history.map((h, i) => (
                            <li key={i}>{fmt.dateTime(h.at)} · {t(`learn.action.${h.action}` as MessageKey)} · {h.excused ? t("learn.excused") : num(h.score)}{h.actor ? ` · ${h.actor}` : ""}{h.reason ? ` · ${h.reason}` : ""}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                </div>
                <div>
                  {r.status === "published" ? (
                    correcting === r.studentId ? (
                      <div className="flex flex-col gap-1">
                        {gradeInputs(r, e)}
                        <Input placeholder={t("learn.reason")} aria-label={`${r.name}: ${t("learn.reason")}`} value={e.reason} onChange={(ev) => set(r.studentId, { reason: ev.target.value })} />
                        <div className="flex gap-2">
                          <Button disabled={busy || e.reason.trim().length < 3} onClick={() => void correct(r)}>{t("learn.saveCorrection")}</Button>
                          <Button variant="ghost" onClick={() => setCorrecting(null)}>{t("learn.cancel")}</Button>
                        </div>
                      </div>
                    ) : (
                      <div className="flex flex-col items-start gap-1">
                        <span className="text-2xl font-bold tabular-nums">{r.excused ? t("learn.excused") : num(r.score)}</span>
                        {r.feedback && <span className="text-xs text-slate-700">{r.feedback}</span>}
                        {canEdit && <Button variant="secondary" onClick={() => setCorrecting(r.studentId)}>{t("learn.correct")}</Button>}
                      </div>
                    )
                  ) : canEdit ? gradeInputs(r, e) : <span className="text-sm text-slate-500">{r.score !== null ? num(r.score) : "–"}</span>}
                </div>
              </li>
            );
          })}
        </ul>
      </Card>
    </div>
  );
}
