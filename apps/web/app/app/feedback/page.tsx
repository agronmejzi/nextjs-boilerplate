"use client";

import { useState, type FormEvent } from "react";
import { FEEDBACK_CATEGORIES, FEEDBACK_KINDS, type MessageKey, type SurveyQuestionT } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, useFormat } from "@/components/ui";
import { FEEDBACK_STATUS_TONE, QuestionResultView, type QuestionAggregate } from "@/components/quality";

interface OpenSurvey { id: string; title: string; kind: string; closesOn: string; questions: SurveyQuestionT[]; groupName: string | null; teacherName: string | null }
interface MyItem { id: string; number: string; kind: string; category: string; subject: string; status: string; submittedOn: string; replies: { body: string; createdAt: string }[] }
interface InstructorFeedback { id: string; title: string; groupName: string | null; closesOn: string; status: string; responses: number | null; questions: QuestionAggregate[] | null }

/** Requirement 44, for everyone: answer surveys, send complaints and suggestions, follow replies; teachers see their own feedback. */
export default function FeedbackPage() {
  const { t, can } = useSession();
  const surveys = useApi<OpenSurvey[]>("/v1/my/surveys");
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("qa.my.sub")}>{t("qa.my.title")}</PageTitle>
      <Card title={t("qa.my.surveys")}>
        {surveys.loading && !surveys.data ? <Loading /> : !surveys.data?.length ? <Empty>{t("qa.my.noSurveys")}</Empty> : (
          <div className="flex flex-col gap-4">{surveys.data.map((s) => <AnswerSurvey key={s.id} s={s} onDone={surveys.reload} />)}</div>
        )}
      </Card>
      <SendFeedback />
      {can("sessions.operate_own") && <MyInstructorFeedback />}
    </div>
  );
}

function AnswerSurvey({ s, onDone }: { s: OpenSurvey; onDone: () => void }) {
  const { t } = useSession();
  const f = useFormat();
  const [answers, setAnswers] = useState<Record<string, number | string>>({});
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try { await api(`/v1/my/surveys/${s.id}/response`, { method: "POST", body: { answers } }); setDone(true); setTimeout(onDone, 1500); } catch (err) { setError((err as Error).message); }
  };
  if (done) return <p role="status" className="rounded bg-green-50 p-3 text-sm text-green-900">{t("qa.my.thanks")}</p>;
  return (
    <form onSubmit={submit} className="rounded-[10px] border border-line p-3" aria-label={s.title}>
      <h3 className="font-semibold">{s.title}</h3>
      <p className="mb-2 text-xs text-slate-600">{[s.groupName, s.teacherName].filter(Boolean).join(" · ")}{s.groupName || s.teacherName ? " · " : ""}{t("qa.my.until")} {f.date(s.closesOn)} · {t("qa.my.anonymous")}</p>
      <ol className="flex flex-col gap-3">
        {s.questions.map((q, i) => (
          <li key={q.id}>
            <fieldset>
              <legend className="mb-1 text-sm font-medium">{i + 1}. {q.text}{q.required ? " *" : ""}</legend>
              {q.type === "rating" && <Scale name={`${s.id}-${q.id}`} values={[1, 2, 3, 4, 5]} value={answers[q.id] as number | undefined} onChange={(v) => setAnswers({ ...answers, [q.id]: v })} low={t("qa.scale.low")} high={t("qa.scale.high")} />}
              {q.type === "nps" && <Scale name={`${s.id}-${q.id}`} values={[0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10]} value={answers[q.id] as number | undefined} onChange={(v) => setAnswers({ ...answers, [q.id]: v })} low={t("qa.scale.npsLow")} high={t("qa.scale.npsHigh")} />}
              {q.type === "choice" && (
                <div className="flex flex-wrap gap-3 text-sm">{q.options.map((o) => (
                  <label key={o} className="flex items-center gap-1"><input type="radio" name={`${s.id}-${q.id}`} checked={answers[q.id] === o} onChange={() => setAnswers({ ...answers, [q.id]: o })} />{o}</label>
                ))}</div>
              )}
              {q.type === "text" && <textarea aria-label={q.text} className="min-h-16 w-full rounded-md border border-line px-2 py-1 text-sm" maxLength={2000} value={(answers[q.id] as string) ?? ""} onChange={(e) => setAnswers({ ...answers, [q.id]: e.target.value })} />}
            </fieldset>
          </li>
        ))}
      </ol>
      {error && <div className="mt-2"><ErrorBox message={error} /></div>}
      <Button type="submit" className="mt-3">{t("qa.my.submit")}</Button>
    </form>
  );
}

function Scale({ name, values, value, onChange, low, high }: { name: string; values: number[]; value?: number; onChange: (v: number) => void; low: string; high: string }) {
  return (
    <div className="flex flex-wrap items-center gap-1 text-sm">
      <span className="text-xs text-slate-600">{low}</span>
      {values.map((v) => (
        <label key={v} className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-[10px] border ${value === v ? "border-blue-700 bg-blue-700 text-white" : "border-slate-300 bg-white"}`}>
          <input type="radio" className="sr-only" name={name} checked={value === v} onChange={() => onChange(v)} />{v}
        </label>
      ))}
      <span className="text-xs text-slate-600">{high}</span>
    </div>
  );
}

function SendFeedback() {
  const { t } = useSession();
  const f = useFormat();
  const opts = useApi<{ campuses: { id: string; name: string }[]; groups: { id: string; name: string; campusId: string }[] }>("/v1/my/feedback/options");
  const mine = useApi<MyItem[]>("/v1/my/feedback");
  const blank = { kind: "suggestion", category: "instruction", campusId: "", groupId: "", subject: "", body: "", anonymous: false };
  const [v, setV] = useState(blank);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null); setSent(null);
    try {
      const r = await api<{ number: string }>("/v1/feedback", { method: "POST", body: { ...v, campusId: v.campusId || null, groupId: v.groupId || null } });
      setSent(v.anonymous ? t("qa.my.sentAnon") : `${t("qa.my.sent")} ${r.number}`);
      setV(blank); mine.reload();
    } catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={t("qa.my.send")}>
      <form onSubmit={submit} className="flex flex-col gap-2">
        <div className="grid gap-2 md:grid-cols-4">
          <Field label={t("qa.fb.kind")}><Select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{FEEDBACK_KINDS.map((k) => <option key={k} value={k}>{t(`qa.kind.${k}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("qa.fb.category")}><Select value={v.category} onChange={(e) => setV({ ...v, category: e.target.value })}>{FEEDBACK_CATEGORIES.map((k) => <option key={k} value={k}>{t(`qa.cat.${k}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("qa.fb.campus")}><Select value={v.campusId} onChange={(e) => setV({ ...v, campusId: e.target.value })}><option value="">—</option>{opts.data?.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label={t("qa.fb.group")}><Select value={v.groupId} onChange={(e) => setV({ ...v, groupId: e.target.value })}><option value="">—</option>{opts.data?.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</Select></Field>
        </div>
        <Field label={t("qa.fb.subject")}><Input required minLength={3} value={v.subject} onChange={(e) => setV({ ...v, subject: e.target.value })} /></Field>
        <Field label={t("qa.fb.body")}><textarea required minLength={10} className="min-h-24 w-full rounded-md border border-line px-2 py-1 text-sm" value={v.body} onChange={(e) => setV({ ...v, body: e.target.value })} /></Field>
        <label className="flex items-start gap-2 text-sm"><input type="checkbox" className="mt-1" checked={v.anonymous} onChange={(e) => setV({ ...v, anonymous: e.target.checked })} />
          <span>{t("qa.fb.anonymous")}<span className="block text-xs text-slate-600">{t("qa.fb.anonymousHint")}</span></span></label>
        {error && <ErrorBox message={error} />}
        {sent && <p role="status" className="text-sm text-green-800">{sent}</p>}
        <div><Button type="submit">{t("qa.fb.send")}</Button></div>
      </form>
      <h3 className="mb-1 mt-4 text-sm font-semibold">{t("qa.my.sentItems")}</h3>
      {!mine.data?.length ? <p className="text-sm text-slate-600">{t("qa.my.noneSent")}</p> : (
        <ul className="flex flex-col gap-2">
          {mine.data.map((i) => (
            <li key={i.id} className="rounded-[10px] border border-line p-2 text-sm">
              <div className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{i.number}</span><span className="font-medium">{i.subject}</span>
                <Badge tone={FEEDBACK_STATUS_TONE[i.status]}>{t(`qa.st.${i.status}` as MessageKey)}</Badge><span className="text-xs text-slate-600">{t(`qa.kind.${i.kind}` as MessageKey)} · {f.date(i.submittedOn)}</span></div>
              {i.replies.map((r, k) => <p key={k} className="mt-1 rounded bg-blue-50 p-2"><span className="text-xs text-slate-600">{t("qa.my.reply")} · {f.dateTime(r.createdAt)}</span><br />{r.body}</p>)}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function MyInstructorFeedback() {
  const { t } = useSession();
  const f = useFormat();
  const list = useApi<InstructorFeedback[]>("/v1/my/instructor-feedback");
  return (
    <Card title={t("qa.my.instructor")}>
      <p className="mb-2 text-sm text-slate-600">{t("qa.my.instructorNote")}</p>
      {!list.data?.length ? <Empty>{t("qa.my.noInstructor")}</Empty> : list.data.map((s) => (
        <section key={s.id} className="mb-3">
          <h3 className="text-sm font-semibold">{s.title} <span className="text-xs font-normal text-slate-600">{s.groupName} · {f.date(s.closesOn)}</span></h3>
          {!s.questions ? <p className="text-sm text-slate-600">{t("qa.suppressed")}</p> : s.questions.map((q) => <QuestionResultView key={q.id} q={q} />)}
        </section>
      ))}
    </Card>
  );
}
