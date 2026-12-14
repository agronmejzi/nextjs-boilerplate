"use client";

import { useState, type FormEvent } from "react";
import { FEEDBACK_CATEGORIES, FEEDBACK_KINDS, FEEDBACK_STATUSES, QUESTION_TOPICS, QUESTION_TYPES, SURVEY_AUDIENCES, SURVEY_KINDS, type MessageKey, type SurveyQuestionT } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";
import { FEEDBACK_STATUS_TONE, QuestionResultView, type QuestionAggregate } from "@/components/quality";

interface Options { campuses: { id: string; name: string }[]; groups: { id: string; name: string; campusId: string }[]; managers: { id: string; name: string }[]; staff: { id: string; name: string }[]; endOfCourseQuestions: SurveyQuestionT[] }
interface SurveyRow { id: string; title: string; kind: string; audience: string; campusName: string | null; groupName: string | null; teacherName: string | null; opensOn: string; closesOn: string; minResponses: number; repeatEveryMonths: number | null; status: string; invited: number; responses: number }
interface Action { id: string; number: string; title: string; status: string; assignee: string | null; dueOn: string | null; overdue?: boolean; source?: { kind: string; label: string } }
interface Results extends SurveyRow {
  responseRate: number | null; suppressed: boolean; questions: QuestionAggregate[] | null; definition: SurveyQuestionT[];
  byCampus: { campusId: string | null; campus: string | null; responses: number | null; questions: QuestionAggregate[] | null }[]; actions: Action[];
}
interface FeedbackRow { id: string; number: string; kind: string; category: string; campusName: string | null; groupName: string | null; subject: string; body: string; status: string; severity: string; ownerUserId: string | null; ownerName: string | null; submitterRole: string; anonymous: boolean; submittedOn: string; actions: number; openActions: number }
interface FeedbackDetail extends FeedbackRow { submitterName: string | null; events: { id: string; kind: string; body: string; createdAt: string; actor: string | null }[]; actionList: Action[] }
interface Trends { months: string[]; threshold: number; rows: { campusId: string | null; campus: string | null; cells: { month: string; responses: number | null; score: number | null; feedback: Record<string, number> }[] }[] }
const SURVEY_TONE: Record<string, "slate" | "blue" | "green" | "amber"> = { scheduled: "amber", open: "blue", closed: "green", cancelled: "slate" };

/** Requirement 44: surveys and results, complaints and suggestions, corrective actions, branch trends. */
export default function QualityPage() {
  const { t } = useSession();
  const [tab, setTab] = useState<"surveys" | "feedback" | "actions" | "trends">("surveys");
  const options = useApi<Options>("/v1/quality/options");
  const tabs = [["surveys", "qa.tab.surveys"], ["feedback", "qa.tab.feedback"], ["actions", "qa.tab.actions"], ["trends", "qa.tab.trends"]] as const;
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("qa.sub")}>{t("qa.title")}</PageTitle>
      <div className="flex flex-wrap gap-2" role="tablist">
        {tabs.map(([k, label]) => <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{t(label)}</Button>)}
      </div>
      {!options.data ? <Loading /> : <>
        {tab === "surveys" && <Surveys options={options.data} />}
        {tab === "feedback" && <Feedback options={options.data} />}
        {tab === "actions" && <Actions />}
        {tab === "trends" && <TrendsView />}
      </>}
    </div>
  );
}

function Surveys({ options }: { options: Options }) {
  const { t } = useSession();
  const f = useFormat();
  const list = useApi<SurveyRow[]>("/v1/surveys");
  const [creating, setCreating] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <>
      <Card title={t("qa.tab.surveys")} actions={<Button onClick={() => setCreating(true)}>{t("qa.newSurvey")}</Button>}>
        {list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty>{t("qa.noSurveys")}</Empty> : (
          <Table head={[t("qa.s.title"), t("qa.s.kind"), t("qa.s.audience"), t("qa.s.scope"), t("qa.s.dates"), t("qa.s.responses"), t("qa.s.status")]}>
            {list.data.map((s) => (
              <tr key={s.id} className="hover:bg-slate-50">
                <td className="px-2 py-1.5"><button className="text-left font-medium hover:underline" onClick={() => setOpenId(s.id)}>{s.title}</button>{s.repeatEveryMonths && <div className="text-xs text-slate-600">{t("qa.s.repeats")} {s.repeatEveryMonths} {t("qa.s.months")}</div>}</td>
                <td className="px-2 py-1.5">{t(`qa.kind.${s.kind}` as MessageKey)}</td>
                <td className="px-2 py-1.5">{t(`qa.aud.${s.audience}` as MessageKey)}</td>
                <td className="px-2 py-1.5">{s.groupName ?? s.campusName ?? t("qa.wholeSchool")}{s.teacherName && <div className="text-xs text-slate-600">{s.teacherName}</div>}</td>
                <td className="px-2 py-1.5">{f.date(s.opensOn)} – {f.date(s.closesOn)}</td>
                <td className="px-2 py-1.5">{s.invited ? `${s.responses} / ${s.invited}` : s.responses}</td>
                <td className="px-2 py-1.5"><Badge tone={SURVEY_TONE[s.status]}>{t(`qa.sst.${s.status}` as MessageKey)}</Badge></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {creating && <SurveyForm options={options} onDone={(id) => { setCreating(false); list.reload(); if (id) setOpenId(id); }} />}
      {openId && <SurveyResults key={openId} id={openId} options={options} onChanged={list.reload} onClose={() => setOpenId(null)} />}
    </>
  );
}

function SurveyForm({ options, onDone }: { options: Options; onDone: (id?: string) => void }) {
  const { t } = useSession();
  const today = new Date().toISOString().slice(0, 10);
  const inTwoWeeks = new Date(Date.now() + 14 * 86400000).toISOString().slice(0, 10);
  const [v, setV] = useState({ title: "", kind: "periodic", audience: "learners", campusId: "", groupId: "", opensOn: today, closesOn: inTwoWeeks, minResponses: "5", repeat: "" });
  const [questions, setQuestions] = useState<SurveyQuestionT[]>([]);
  const [q, setQ] = useState({ type: "rating", topic: "general", text: "", options: "" });
  const [error, setError] = useState<string | null>(null);
  const addQuestion = () => {
    if (q.text.trim().length < 3) return;
    const id = `q${questions.length + 1}_${Math.random().toString(36).slice(2, 6)}`;
    setQuestions([...questions, { id, type: q.type as SurveyQuestionT["type"], topic: q.topic as SurveyQuestionT["topic"], text: q.text.trim(), options: q.type === "choice" ? q.options.split(",").map((o) => o.trim()).filter(Boolean) : [], required: q.type !== "text" }]);
    setQ({ ...q, text: "", options: "" });
  };
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try {
      const r = await api<{ id: string }>("/v1/surveys", { method: "POST", body: {
        title: v.title, kind: v.kind, audience: v.audience, campusId: v.campusId || null, groupId: v.groupId || null, opensOn: v.opensOn, closesOn: v.closesOn,
        minResponses: Number(v.minResponses), repeatEveryMonths: v.repeat ? Number(v.repeat) : null, questions } });
      onDone(r.id);
    } catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={t("qa.newSurvey")}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <div className="grid gap-2 md:grid-cols-4">
          <div className="md:col-span-2"><Field label={t("qa.s.title")}><Input required minLength={3} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field></div>
          <Field label={t("qa.s.kind")}><Select value={v.kind} onChange={(e) => setV({ ...v, kind: e.target.value })}>{SURVEY_KINDS.map((k) => <option key={k} value={k}>{t(`qa.kind.${k}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("qa.s.audience")}><Select value={v.audience} onChange={(e) => setV({ ...v, audience: e.target.value })}>{SURVEY_AUDIENCES.map((k) => <option key={k} value={k}>{t(`qa.aud.${k}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("qa.fb.campus")}><Select value={v.campusId} onChange={(e) => setV({ ...v, campusId: e.target.value, groupId: "" })}><option value="">{t("qa.wholeSchool")}</option>{options.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label={t("qa.fb.group")}><Select value={v.groupId} onChange={(e) => setV({ ...v, groupId: e.target.value })}><option value="">—</option>{options.groups.filter((g) => !v.campusId || g.campusId === v.campusId).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}</Select></Field>
          <Field label={t("qa.s.opens")}><Input type="date" required value={v.opensOn} onChange={(e) => setV({ ...v, opensOn: e.target.value })} /></Field>
          <Field label={t("qa.s.closes")}><Input type="date" required value={v.closesOn} onChange={(e) => setV({ ...v, closesOn: e.target.value })} /></Field>
          <Field label={t("qa.s.threshold")}><Input type="number" min={3} max={50} value={v.minResponses} onChange={(e) => setV({ ...v, minResponses: e.target.value })} /></Field>
          <Field label={t("qa.s.repeat")}><Select value={v.repeat} onChange={(e) => setV({ ...v, repeat: e.target.value })}><option value="">{t("qa.s.noRepeat")}</option>{[1, 3, 6, 12].map((m) => <option key={m} value={m}>{t("qa.s.every")} {m} {t("qa.s.months")}</option>)}</Select></Field>
        </div>
        <p className="text-xs text-slate-600">{t("qa.s.thresholdHint")}</p>
        <fieldset className="rounded-[10px] border border-line p-2">
          <legend className="px-1 text-sm font-medium">{t("qa.s.questions")} ({questions.length})</legend>
          <ol className="mb-2 flex flex-col gap-1 text-sm">
            {questions.map((x, i) => (
              <li key={x.id} className="flex items-center gap-2">{i + 1}. {x.text} <Badge>{t(`qa.qt.${x.type}` as MessageKey)}</Badge><Badge tone="purple">{t(`qa.topic.${x.topic}` as MessageKey)}</Badge>
                {x.options.length > 0 && <span className="text-xs text-slate-600">{x.options.join(", ")}</span>}
                <button type="button" className="ml-auto text-xs text-red-700 hover:underline" onClick={() => setQuestions(questions.filter((y) => y.id !== x.id))}>{t("tasks.remove")}</button></li>
            ))}
          </ol>
          <div className="grid gap-2 md:grid-cols-6">
            <Field label={t("qa.q.type")}><Select value={q.type} onChange={(e) => setQ({ ...q, type: e.target.value })}>{QUESTION_TYPES.map((k) => <option key={k} value={k}>{t(`qa.qt.${k}` as MessageKey)}</option>)}</Select></Field>
            <Field label={t("qa.q.topic")}><Select value={q.topic} onChange={(e) => setQ({ ...q, topic: e.target.value })}>{QUESTION_TOPICS.map((k) => <option key={k} value={k}>{t(`qa.topic.${k}` as MessageKey)}</option>)}</Select></Field>
            <div className="md:col-span-2"><Field label={t("qa.q.text")}><Input value={q.text} onChange={(e) => setQ({ ...q, text: e.target.value })} /></Field></div>
            {q.type === "choice" && <Field label={t("qa.q.options")}><Input value={q.options} onChange={(e) => setQ({ ...q, options: e.target.value })} /></Field>}
            <div className="flex items-end gap-1"><Button type="button" variant="secondary" onClick={addQuestion}>{t("qa.q.add")}</Button></div>
          </div>
          <Button type="button" variant="ghost" className="mt-2" onClick={() => setQuestions(options.endOfCourseQuestions)}>{t("qa.q.useTemplate")}</Button>
        </fieldset>
        {error && <ErrorBox message={error} />}
        <div className="flex gap-2"><Button type="submit" disabled={!questions.length}>{t("qa.s.create")}</Button><Button type="button" variant="secondary" onClick={() => onDone()}>{t("tasks.cancel")}</Button></div>
      </form>
    </Card>
  );
}

function ActionForm({ url, staff, onDone }: { url: string; staff: { id: string; name: string }[]; onDone: () => void }) {
  const { t } = useSession();
  const [v, setV] = useState({ title: "", assigneeUserId: "", dueOn: "" });
  const [error, setError] = useState<string | null>(null);
  return (
    <form className="grid gap-2 md:grid-cols-4" onSubmit={async (e) => {
      e.preventDefault(); setError(null);
      try { await api(url, { method: "POST", body: v }); setV({ title: "", assigneeUserId: "", dueOn: "" }); onDone(); } catch (err) { setError((err as Error).message); }
    }}>
      <div className="md:col-span-2"><Field label={t("qa.a.title")}><Input required minLength={3} value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field></div>
      <Field label={t("tasks.assignee")}><Select required value={v.assigneeUserId} onChange={(e) => setV({ ...v, assigneeUserId: e.target.value })}><option value="">—</option>{staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
      <Field label={t("tasks.due")}><Input type="date" required value={v.dueOn} onChange={(e) => setV({ ...v, dueOn: e.target.value })} /></Field>
      {error && <div className="md:col-span-4"><ErrorBox message={error} /></div>}
      <div><Button type="submit" variant="secondary">{t("qa.a.add")}</Button></div>
    </form>
  );
}

function ActionList({ list }: { list: Action[] }) {
  const { t } = useSession();
  const f = useFormat();
  if (!list.length) return <p className="text-sm text-slate-600">{t("qa.a.none")}</p>;
  return (
    <ul className="flex flex-col gap-1 text-sm">
      {list.map((a) => <li key={a.id} className="flex flex-wrap items-center gap-2"><span className="font-mono text-xs">{a.number}</span>{a.title}
        <Badge tone={a.status === "done" ? "green" : "blue"}>{t(`tasks.st.${a.status}` as MessageKey)}</Badge><span className="text-xs text-slate-600">{a.assignee} · {a.dueOn ? f.date(a.dueOn) : "—"}</span></li>)}
    </ul>
  );
}

function SurveyResults({ id, options, onChanged, onClose }: { id: string; options: Options; onChanged: () => void; onClose: () => void }) {
  const { t } = useSession();
  const r = useApi<Results>(`/v1/surveys/${id}/results`);
  const [error, setError] = useState<string | null>(null);
  if (r.loading && !r.data) return <Loading />;
  if (!r.data) return <ErrorBox message={r.error ?? ""} />;
  const s = r.data;
  const ratingQs = s.definition.filter((q) => q.type === "rating");
  const close = async (status: "closed" | "cancelled") => {
    setError(null);
    try { await api(`/v1/surveys/${id}/close`, { method: "POST", body: { status } }); r.reload(); onChanged(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <Card title={s.title} actions={<div className="flex gap-2">
      {["open", "scheduled"].includes(s.status) && <Button variant="secondary" onClick={() => void close("closed")}>{t("qa.s.close")}</Button>}
      {["open", "scheduled"].includes(s.status) && <Button variant="danger" onClick={() => void close("cancelled")}>{t("qa.s.cancel")}</Button>}
      <Button variant="ghost" onClick={onClose}>{t("tasks.close")}</Button></div>}>
      <div className="flex flex-col gap-3">
        <p className="text-sm">{t("qa.s.responses")}: <strong>{s.responses}</strong>{s.invited ? ` / ${s.invited}` : ""}{s.responseRate != null && ` (${s.responseRate}%)`} · {t("qa.s.threshold")}: {s.minResponses}</p>
        {error && <ErrorBox message={error} />}
        {s.suppressed ? <p className="rounded bg-amber-50 p-3 text-sm text-amber-900">{t("qa.suppressed")}</p>
          : s.questions?.map((q) => <QuestionResultView key={q.id} q={q} />)}
        {s.byCampus.length > 1 && ratingQs.length > 0 && (
          <section>
            <h3 className="mb-1 text-sm font-semibold">{t("qa.s.byCampus")}</h3>
            <Table head={[t("qa.fb.campus"), t("qa.s.responses"), ...ratingQs.map((q) => q.text)]}>
              {s.byCampus.map((c) => (
                <tr key={c.campusId ?? "none"}>
                  <td className="px-2 py-1">{c.campus ?? t("qa.noCampus")}</td>
                  <td className="px-2 py-1">{c.responses ?? `< ${s.minResponses}`}</td>
                  {ratingQs.map((q) => { const x = c.questions?.find((y) => y.id === q.id)?.result; return <td key={q.id} className="px-2 py-1">{x && x.type === "rating" ? x.average.toFixed(1) : "—"}</td>; })}
                </tr>
              ))}
            </Table>
          </section>
        )}
        <section>
          <h3 className="mb-1 text-sm font-semibold">{t("qa.tab.actions")}</h3>
          <ActionList list={s.actions} />
          <div className="mt-2"><ActionForm url={`/v1/surveys/${id}/actions`} staff={options.staff} onDone={r.reload} /></div>
        </section>
      </div>
    </Card>
  );
}

function Feedback({ options }: { options: Options }) {
  const { t } = useSession();
  const f = useFormat();
  const [status, setStatus] = useState("");
  const [kind, setKind] = useState("");
  const params = new URLSearchParams({ ...(status ? { status } : {}), ...(kind ? { kind } : {}) });
  const list = useApi<FeedbackRow[]>(`/v1/feedback?${params}`);
  const [openId, setOpenId] = useState<string | null>(null);
  return (
    <>
      <Card title={t("qa.tab.feedback")}>
        <div className="mb-3 grid gap-2 md:grid-cols-4">
          <Field label={t("qa.s.status")}><Select value={status} onChange={(e) => setStatus(e.target.value)}><option value="">{t("qa.all")}</option>{FEEDBACK_STATUSES.map((s) => <option key={s} value={s}>{t(`qa.st.${s}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("qa.fb.kind")}><Select value={kind} onChange={(e) => setKind(e.target.value)}><option value="">{t("qa.all")}</option>{FEEDBACK_KINDS.map((s) => <option key={s} value={s}>{t(`qa.kind.${s}` as MessageKey)}</option>)}</Select></Field>
        </div>
        {list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty>{t("qa.noFeedback")}</Empty> : (
          <Table head={[t("tasks.number"), t("qa.fb.subject"), t("qa.fb.kind"), t("qa.fb.category"), t("qa.fb.where"), t("qa.fb.from"), t("qa.fb.severity"), t("qa.s.status"), t("qa.tab.actions")]}>
            {list.data.map((x) => (
              <tr key={x.id} className="hover:bg-slate-50">
                <td className="px-2 py-1.5 font-mono text-xs">{x.number}</td>
                <td className="px-2 py-1.5"><button className="text-left font-medium hover:underline" onClick={() => setOpenId(x.id)}>{x.subject}</button><div className="text-xs text-slate-600">{f.date(x.submittedOn)}</div></td>
                <td className="px-2 py-1.5">{t(`qa.kind.${x.kind}` as MessageKey)}</td>
                <td className="px-2 py-1.5">{t(`qa.cat.${x.category}` as MessageKey)}</td>
                <td className="px-2 py-1.5">{[x.campusName, x.groupName].filter(Boolean).join(" · ") || "—"}</td>
                <td className="px-2 py-1.5">{x.anonymous ? <Badge tone="purple">{t("qa.anonymous")}</Badge> : t(`qa.role.${x.submitterRole}` as MessageKey)}</td>
                <td className="px-2 py-1.5"><Badge tone={x.severity === "high" ? "red" : x.severity === "medium" ? "amber" : "slate"}>{t(`qa.sev.${x.severity}` as MessageKey)}</Badge></td>
                <td className="px-2 py-1.5"><Badge tone={FEEDBACK_STATUS_TONE[x.status]}>{t(`qa.st.${x.status}` as MessageKey)}</Badge></td>
                <td className="px-2 py-1.5">{x.actions ? `${x.actions - x.openActions}/${x.actions}` : "—"}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {openId && <FeedbackItem key={openId} id={openId} options={options} onChanged={list.reload} onClose={() => setOpenId(null)} />}
    </>
  );
}

function eventLine(t: (k: MessageKey) => string, kind: string, body: string) {
  if (kind === "status") { const [a, b] = body.split(">"); return `${t(`qa.st.${a}` as MessageKey)} → ${t(`qa.st.${b}` as MessageKey)}`; }
  if (kind === "owner") return `${t("qa.ev.owner")} ${body || "—"}`;
  if (kind === "action") return `${t("qa.ev.action")} ${body}`;
  return body;
}

function FeedbackItem({ id, options, onChanged, onClose }: { id: string; options: Options; onChanged: () => void; onClose: () => void }) {
  const { t } = useSession();
  const f = useFormat();
  const d = useApi<FeedbackDetail>(`/v1/feedback/${id}`);
  const [u, setU] = useState<{ status: string; ownerUserId: string; severity: string; note: string; reply: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (d.loading && !d.data) return <Loading />;
  if (!d.data) return <ErrorBox message={d.error ?? ""} />;
  const x = d.data;
  const v = u ?? { status: x.status, ownerUserId: x.ownerUserId ?? "", severity: x.severity, note: "", reply: "" };
  const save = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      await api(`/v1/feedback/${id}`, { method: "PATCH", body: { status: v.status, ownerUserId: v.ownerUserId || null, severity: v.severity, ...(v.note ? { note: v.note } : {}), ...(v.reply ? { reply: v.reply } : {}) } });
      setU(null); d.reload(); onChanged();
    } catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={<span><span className="font-mono text-sm text-slate-600">{x.number}</span> {x.subject}</span>} actions={<Button variant="ghost" onClick={onClose}>{t("tasks.close")}</Button>}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap gap-2 text-sm">
          <Badge>{t(`qa.kind.${x.kind}` as MessageKey)}</Badge><Badge tone="purple">{t(`qa.cat.${x.category}` as MessageKey)}</Badge>
          <span>{[x.campusName, x.groupName].filter(Boolean).join(" · ")}</span>
          <span>· {x.anonymous ? t("qa.anonymous") : `${x.submitterName} (${t(`qa.role.${x.submitterRole}` as MessageKey)})`}</span>
          <span>· {f.date(x.submittedOn)}</span>
        </div>
        <p className="whitespace-pre-wrap rounded bg-slate-50 p-3 text-sm">{x.body}</p>
        <form onSubmit={save} className="grid gap-2 md:grid-cols-3">
          <Field label={t("qa.s.status")}><Select value={v.status} onChange={(e) => setU({ ...v, status: e.target.value })}>{FEEDBACK_STATUSES.map((s) => <option key={s} value={s}>{t(`qa.st.${s}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("qa.fb.owner")}><Select value={v.ownerUserId} onChange={(e) => setU({ ...v, ownerUserId: e.target.value })}><option value="">—</option>{options.managers.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}</Select></Field>
          <Field label={t("qa.fb.severity")}><Select value={v.severity} onChange={(e) => setU({ ...v, severity: e.target.value })}>{["low", "medium", "high"].map((s) => <option key={s} value={s}>{t(`qa.sev.${s}` as MessageKey)}</option>)}</Select></Field>
          <div className="md:col-span-3"><Field label={t("qa.fb.note")}><Input value={v.note} onChange={(e) => setU({ ...v, note: e.target.value })} /></Field></div>
          {!x.anonymous && <div className="md:col-span-3"><Field label={t("qa.fb.reply")}><textarea className="min-h-16 w-full rounded-md border border-line px-2 py-1 text-sm" value={v.reply} onChange={(e) => setU({ ...v, reply: e.target.value })} /></Field></div>}
          {x.anonymous && <p className="text-xs text-slate-600 md:col-span-3">{t("qa.fb.noReplyAnon")}</p>}
          {error && <div className="md:col-span-3"><ErrorBox message={error} /></div>}
          <div><Button type="submit">{t("tasks.save")}</Button></div>
        </form>
        <section>
          <h3 className="mb-1 text-sm font-semibold">{t("qa.tab.actions")}</h3>
          <ActionList list={x.actionList} />
          <div className="mt-2"><ActionForm url={`/v1/feedback/${id}/actions`} staff={options.staff} onDone={() => { d.reload(); onChanged(); }} /></div>
        </section>
        <section>
          <h3 className="mb-1 text-sm font-semibold">{t("tasks.activity")}</h3>
          <ol className="flex flex-col gap-1 text-sm">
            {x.events.map((e) => (
              <li key={e.id} className={e.kind === "reply" ? "rounded bg-blue-50 p-2" : e.kind === "note" ? "rounded bg-slate-50 p-2" : "text-xs text-slate-600"}>
                <span className="font-medium">{e.actor}</span> <span className="text-xs text-slate-500">{f.dateTime(e.createdAt)}</span>
                {(e.kind === "reply" || e.kind === "note") && <Badge tone={e.kind === "reply" ? "blue" : "slate"}>{t(`qa.ev.${e.kind}` as MessageKey)}</Badge>}
                <div>{eventLine(t, e.kind, e.body)}</div>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </Card>
  );
}

function Actions() {
  const { t } = useSession();
  const f = useFormat();
  const list = useApi<Action[]>("/v1/quality/actions");
  return (
    <Card title={t("qa.tab.actions")}>
      <p className="mb-2 text-sm text-slate-600">{t("qa.a.note")}</p>
      {list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty>{t("qa.a.none")}</Empty> : (
        <Table head={[t("tasks.number"), t("qa.a.title"), t("qa.a.source"), t("tasks.assignee"), t("tasks.due"), t("qa.s.status")]}>
          {list.data.map((a) => (
            <tr key={a.id}>
              <td className="px-2 py-1.5 font-mono text-xs">{a.number}</td>
              <td className="px-2 py-1.5">{a.title}</td>
              <td className="px-2 py-1.5">{a.source ? `${t(`qa.src.${a.source.kind}` as MessageKey)} ${a.source.label}` : "—"}</td>
              <td className="px-2 py-1.5">{a.assignee ?? "—"}</td>
              <td className="px-2 py-1.5">{a.dueOn ? f.date(a.dueOn) : "—"}{a.overdue && <> <Badge tone="red">{t("tasks.overdue")}</Badge></>}</td>
              <td className="px-2 py-1.5"><Badge tone={a.status === "done" ? "green" : "blue"}>{t(`tasks.st.${a.status}` as MessageKey)}</Badge></td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function scoreTone(s: number) {
  return s >= 75 ? "bg-green-100 text-green-900" : s >= 50 ? "bg-amber-100 text-amber-900" : "bg-red-100 text-red-900";
}

function TrendsView() {
  const { t } = useSession();
  const fmt = useFormat();
  const [months, setMonths] = useState("6");
  const d = useApi<Trends>(`/v1/quality/trends?months=${months}`);
  const label = fmt.shortMonth;
  return (
    <Card title={t("qa.tab.trends")} actions={<Field label={t("qa.t.period")}><Select value={months} onChange={(e) => setMonths(e.target.value)}>{["3", "6", "12"].map((m) => <option key={m} value={m}>{m} {t("qa.s.months")}</option>)}</Select></Field>}>
      {!d.data ? <Loading /> : (
        <div className="flex flex-col gap-4">
          <p className="text-sm text-slate-600">{t("qa.t.note")} {d.data.threshold}.</p>
          <section>
            <h3 className="mb-1 text-sm font-semibold">{t("qa.t.satisfaction")}</h3>
            <Table head={[t("qa.fb.campus"), ...d.data.months.map(label)]}>
              {d.data.rows.map((r) => (
                <tr key={r.campusId ?? "all"} className={r.campusId ? "" : "font-semibold"}>
                  <td className="px-2 py-1.5">{r.campus ?? t("qa.wholeSchool")}</td>
                  {r.cells.map((c) => (
                    <td key={c.month} className="px-2 py-1.5">
                      {c.score != null ? <span className={`rounded px-1.5 py-0.5 ${scoreTone(c.score)}`}>{c.score}</span> : <span className="text-slate-400">{c.responses === null ? t("qa.t.few") : "—"}</span>}
                      {c.responses ? <span className="ml-1 text-xs font-normal text-slate-500">n={c.responses}</span> : null}
                    </td>
                  ))}
                </tr>
              ))}
            </Table>
          </section>
          <section>
            <h3 className="mb-1 text-sm font-semibold">{t("qa.t.feedback")}</h3>
            <Table head={[t("qa.fb.campus"), ...d.data.months.map(label)]}>
              {d.data.rows.map((r) => (
                <tr key={r.campusId ?? "all"} className={r.campusId ? "" : "font-semibold"}>
                  <td className="px-2 py-1.5">{r.campus ?? t("qa.wholeSchool")}</td>
                  {r.cells.map((c) => <td key={c.month} className="px-2 py-1.5 text-xs" title={`${t("qa.kind.complaint")} / ${t("qa.kind.suggestion")} / ${t("qa.kind.compliment")}`}>
                    <span className="text-red-800">{c.feedback.complaint}</span> / <span className="text-blue-800">{c.feedback.suggestion}</span> / <span className="text-green-800">{c.feedback.compliment}</span></td>)}
                </tr>
              ))}
            </Table>
            <p className="mt-1 text-xs text-slate-600">{t("qa.kind.complaint")} / {t("qa.kind.suggestion")} / {t("qa.kind.compliment")}</p>
          </section>
        </div>
      )}
    </Card>
  );
}
