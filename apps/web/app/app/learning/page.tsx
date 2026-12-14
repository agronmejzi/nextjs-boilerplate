"use client";

import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";
import { ASSESSMENT_KINDS, type MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, useFormat } from "@/components/ui";
import { AttachFile, FileLinks, useNum, type LearningFile } from "@/components/learning";

interface GroupRow { id: string; name: string; programName: string; programId: string; campusName: string; students: number; draftGrades: number }
interface GroupData {
  group: { id: string; name: string; programId: string; programName: string };
  canEdit: boolean;
  lessons: { id: string; title: string; body: string; publishedAt: string | null; createdAt: string; classDate: string | null; files: LearningFile[] }[];
  assessments: {
    id: string; kind: string; title: string; weight: number; status: string; scheduledAt: string | null; dueAt: string | null;
    scaleName: string; hasRubric: boolean; submissions: number; draftGrades: number; publishedGrades: number; students: number; files: LearningFile[];
  }[];
}
interface ScaleRow { id: string; name: string; kind: string; minValue: number; maxValue: number; passValue: number; step: number; isDefault: boolean; bands: { min: number; label: string }[] }
interface QuestionRow { id: string; programId: string; programName: string; topic: string; kind: string; prompt: string; options: string[]; correct: (number | string)[]; points: number }

type Tab = "lessons" | "assessments" | "bank" | "scales";

export default function LearningPage() {
  const { t, can } = useSession();
  const groups = useApi<GroupRow[]>("/v1/learning/groups");
  const [groupId, setGroupId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab>("assessments");
  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("group");
    if (q) setGroupId(q);
  }, []);
  useEffect(() => { if (!groupId && groups.data?.[0]) setGroupId(groups.data[0].id); }, [groups.data, groupId]);
  const group = groups.data?.find((g) => g.id === groupId);
  const tabs: Tab[] = ["assessments", "lessons", ...(can("learning.teach") || can("learning.manage_all") ? ["bank" as Tab] : []), ...(can("learning.manage_all") ? ["scales" as Tab] : [])];
  return (
    <div>
      <PageTitle>{t("learn.title")}</PageTitle>
      {groups.loading && <Loading />}
      {groups.error && <ErrorBox message={groups.error} onRetry={groups.reload} />}
      {groups.data && groups.data.length === 0 && <Empty>{t("learn.noGroups")}</Empty>}
      {groups.data && groups.data.length > 0 && (
        <div className="mb-4 flex flex-wrap items-end gap-3">
          <Field label={t("learn.group")}>
            <Select value={groupId ?? ""} onChange={(e) => setGroupId(e.target.value)}>
              {groups.data.map((g) => <option key={g.id} value={g.id}>{g.name} · {g.programName} ({g.students})</option>)}
            </Select>
          </Field>
          <div role="tablist" className="flex flex-wrap gap-1">
            {tabs.map((x) => (
              <button key={x} role="tab" aria-selected={tab === x} onClick={() => setTab(x)}
                className={`rounded-md px-3 py-2 text-sm font-medium ${tab === x ? "bg-slate-900 text-white" : "bg-white text-slate-800 border border-slate-300"}`}>
                {t(`learn.tab.${x}` as MessageKey)}
              </button>
            ))}
          </div>
        </div>
      )}
      {group && (tab === "lessons" || tab === "assessments") && <GroupLearning groupId={group.id} tab={tab} />}
      {tab === "bank" && group && <QuestionBank programId={group.programId} />}
      {tab === "scales" && <Scales />}
    </div>
  );
}

function GroupLearning({ groupId, tab }: { groupId: string; tab: "lessons" | "assessments" }) {
  const { t } = useSession();
  const data = useApi<GroupData>(`/v1/groups/${groupId}/learning`);
  const [error, setError] = useState<string | null>(null);
  if (data.loading && !data.data) return <Loading />;
  if (data.error) return <ErrorBox message={data.error} onRetry={data.reload} />;
  if (!data.data) return null;
  const d = data.data;
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <div className="flex flex-col gap-3">
        {error && <ErrorBox message={error} />}
        {!d.canEdit && <Badge>{t("learn.readOnly")}</Badge>}
        {tab === "lessons" ? <LessonList d={d} reload={data.reload} onError={setError} /> : <AssessmentList d={d} reload={data.reload} onError={setError} />}
      </div>
      {d.canEdit && (tab === "lessons" ? <LessonForm groupId={groupId} onDone={data.reload} /> : <AssessmentForm groupId={groupId} programId={d.group.programId} onDone={data.reload} />)}
    </div>
  );
}

function LessonList({ d, reload, onError }: { d: GroupData; reload: () => void; onError: (m: string) => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  if (!d.lessons.length) return <Card><Empty /></Card>;
  const publish = async (id: string) => {
    try { await api(`/v1/lessons/${id}/publish`, { body: {} }); reload(); } catch (e) { onError((e as Error).message); }
  };
  return (
    <>
      {d.lessons.map((l) => (
        <Card key={l.id} title={l.title} actions={
          l.publishedAt ? <Badge tone="green">{t("learn.published")}</Badge>
            : <div className="flex items-center gap-2"><Badge tone="amber">{t("learn.draft")}</Badge>{d.canEdit && <Button variant="secondary" onClick={() => void publish(l.id)}>{t("learn.publish")}</Button>}</div>
        }>
          <p className="text-xs text-slate-600">{l.classDate ? fmt.date(l.classDate) : fmt.dateTime(l.createdAt)}</p>
          {l.body && <p className="mt-1 whitespace-pre-wrap text-sm">{l.body}</p>}
          <FileLinks files={l.files} onError={onError} />
          {d.canEdit && <AttachFile path={`/v1/lessons/${l.id}/files`} onDone={reload} />}
        </Card>
      ))}
    </>
  );
}

function LessonForm({ groupId, onDone }: { groupId: string; onDone: () => void }) {
  const { t } = useSession();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [publish, setPublish] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try { await api(`/v1/groups/${groupId}/lessons`, { body: { title, body, publish } }); setTitle(""); setBody(""); onDone(); }
    catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card title={t("learn.addLesson")}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t("learn.lessonTitle")}><Input required value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label={t("learn.body")}><textarea value={body} onChange={(e) => setBody(e.target.value)} rows={5} className="rounded-md border border-slate-300 p-2 text-sm" /></Field>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} />{t("learn.publishNow")}</label>
        {error && <ErrorBox message={error} />}
        <Button type="submit" disabled={busy || !title.trim()}>{t("learn.addLesson")}</Button>
      </form>
    </Card>
  );
}

function AssessmentList({ d, reload, onError }: { d: GroupData; reload: () => void; onError: (m: string) => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  if (!d.assessments.length) return <Card><Empty /></Card>;
  const act = async (id: string, what: "publish" | "cancel") => {
    try { await api(`/v1/assessments/${id}/${what}`, { body: {} }); reload(); } catch (e) { onError((e as Error).message); }
  };
  const tone = (s: string) => (s === "published" ? "green" : s === "cancelled" ? "slate" : "amber") as "green" | "slate" | "amber";
  return (
    <>
      {d.assessments.map((a) => (
        <Card key={a.id} title={<span className="flex flex-wrap items-center gap-2"><Badge>{t(`learn.kind.${a.kind}` as MessageKey)}</Badge>{a.title}</span>}
          actions={<Badge tone={tone(a.status)}>{t(a.status === "published" ? "learn.published" : a.status === "cancelled" ? "learn.cancelled" : "learn.draft")}</Badge>}>
          <p className="text-sm text-slate-700">
            {a.dueAt && <>{t("learn.dueAt")}: {fmt.dateTime(a.dueAt)} · </>}
            {a.scheduledAt && <>{t("learn.scheduledAt")}: {fmt.dateTime(a.scheduledAt)} · </>}
            {a.scaleName} · {t("learn.weight")} {a.weight}{a.hasRubric ? ` · ${t("learn.rubric").replace(/ \(.*\)/, "")}` : ""}
          </p>
          <p className="mt-1 text-sm">
            {a.submissions}/{a.students} {t("learn.submissions")} · {a.draftGrades} {t("learn.drafts")} · {a.publishedGrades} {t("learn.publishedGrades")}
          </p>
          <FileLinks files={a.files} onError={onError} />
          <div className="mt-2 flex flex-wrap gap-2">
            <Link href={`/app/learning/assessments/${a.id}`} className="rounded-md bg-blue-700 px-3 py-2 text-sm font-medium text-white hover:bg-blue-800">{t("learn.gradebook")}</Link>
            {d.canEdit && a.status === "draft" && <Button variant="secondary" onClick={() => void act(a.id, "publish")}>{t("learn.publish")}</Button>}
            {d.canEdit && a.status !== "cancelled" && a.publishedGrades === 0 && <Button variant="ghost" onClick={() => void act(a.id, "cancel")}>{t("learn.cancel")}</Button>}
          </div>
          {d.canEdit && a.status !== "cancelled" && <EditAssessment a={a} onDone={reload} />}
          {d.canEdit && a.status !== "cancelled" && <AttachFile path={`/v1/assessments/${a.id}/files`} onDone={reload} />}
        </Card>
      ))}
    </>
  );
}

const toIso = (local: string) => (local ? new Date(local).toISOString() : undefined);
const toLocal = (isoStr: string | null) => {
  if (!isoStr) return "";
  const d = new Date(isoStr);
  return new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
};

/** Edits title, dates and weight after creation (weight is locked once grades are published). */
function EditAssessment({ a, onDone }: { a: GroupData["assessments"][number]; onDone: () => void }) {
  const { t } = useSession();
  const [open, setOpen] = useState(false);
  const [title, setTitle] = useState(a.title);
  const [weight, setWeight] = useState(a.weight);
  const [scheduledAt, setScheduledAt] = useState(toLocal(a.scheduledAt));
  const [dueAt, setDueAt] = useState(toLocal(a.dueAt));
  const [msg, setMsg] = useState<string | null>(null);
  if (!open) return <Button variant="ghost" onClick={() => setOpen(true)}>{t("learn.edit")}</Button>;
  const save = async (e: FormEvent) => {
    e.preventDefault(); setMsg(null);
    try {
      const r = await api<{ notified: boolean }>(`/v1/assessments/${a.id}`, { method: "PATCH", body: {
        title, ...(weight !== a.weight ? { weight } : {}), scheduledAt: scheduledAt ? toIso(scheduledAt) : null, dueAt: dueAt ? toIso(dueAt) : null,
      } });
      setMsg(r.notified ? t("learn.editNotified") : t("learn.editSaved"));
      onDone();
    } catch (err) { setMsg((err as Error).message); }
  };
  return (
    <form onSubmit={save} className="mt-2 flex flex-col gap-2 rounded-[10px] border border-line p-2">
      <Field label={t("learn.lessonTitle")}><Input required value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
      <div className="flex flex-wrap gap-2">
        <Field label={t("learn.scheduledAt")}><Input type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} /></Field>
        <Field label={t("learn.dueAt")}><Input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} /></Field>
        <Field label={t("learn.weight")}><Input type="number" min={0} max={100} value={weight} disabled={a.publishedGrades > 0} onChange={(e) => setWeight(Number(e.target.value))} /></Field>
      </div>
      <div className="flex gap-2"><Button type="submit">{t("common.save")}</Button><Button variant="ghost" type="button" onClick={() => setOpen(false)}>{t("common.cancel")}</Button></div>
      {msg && <p role="status" className="text-sm text-slate-700">{msg}</p>}
    </form>
  );
}

function AssessmentForm({ groupId, programId, onDone }: { groupId: string; programId: string; onDone: () => void }) {
  const { t } = useSession();
  const scales = useApi<ScaleRow[]>("/v1/grading-scales");
  const bank = useApi<QuestionRow[]>(`/v1/question-bank?programId=${programId}`);
  const [kind, setKind] = useState<string>("homework");
  const [title, setTitle] = useState("");
  const [instructions, setInstructions] = useState("");
  const [scaleId, setScaleId] = useState("");
  const [weight, setWeight] = useState(1);
  const [scheduledAt, setScheduledAt] = useState("");
  const [dueAt, setDueAt] = useState("");
  const [accepts, setAccepts] = useState(true);
  const [allowLate, setAllowLate] = useState(true);
  const [rubric, setRubric] = useState<{ id: string; title: string; maxPoints: number }[]>([]);
  const [questions, setQuestions] = useState<string[]>([]);
  const [publish, setPublish] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const isQuiz = kind === "quiz";
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true); setError(null);
    try {
      await api(`/v1/groups/${groupId}/assessments`, { body: {
        kind, title, instructions, weight, publish,
        scaleId: scaleId || undefined, scheduledAt: toIso(scheduledAt), dueAt: toIso(dueAt),
        acceptsSubmissions: isQuiz ? true : accepts, allowLate,
        rubric: !isQuiz && rubric.length ? rubric : undefined,
        questions: isQuiz ? questions.map((questionId) => ({ questionId })) : undefined,
      } });
      setTitle(""); setInstructions(""); setRubric([]); setQuestions([]); onDone();
    } catch (err) { setError((err as Error).message); } finally { setBusy(false); }
  };
  return (
    <Card title={t("learn.create")}>
      <form onSubmit={submit} className="flex flex-col gap-3">
        <Field label={t("learn.kind")}>
          <Select value={kind} onChange={(e) => setKind(e.target.value)}>
            {ASSESSMENT_KINDS.map((k) => <option key={k} value={k}>{t(`learn.kind.${k}` as MessageKey)}</option>)}
          </Select>
        </Field>
        <Field label={t("learn.lessonTitle")}><Input required value={title} onChange={(e) => setTitle(e.target.value)} /></Field>
        <Field label={t("learn.instructions")}><textarea value={instructions} onChange={(e) => setInstructions(e.target.value)} rows={3} className="rounded-md border border-slate-300 p-2 text-sm" /></Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label={t("learn.scale")}>
            <Select value={scaleId} onChange={(e) => setScaleId(e.target.value)}>
              {scales.data?.map((s) => <option key={s.id} value={s.isDefault ? "" : s.id}>{s.name}</option>)}
            </Select>
          </Field>
          <Field label={t("learn.weight")}><Input type="number" min={0} max={100} value={weight} onChange={(e) => setWeight(Number(e.target.value))} /></Field>
        </div>
        {(isQuiz || kind === "test" || kind === "exam") && (
          <Field label={t("learn.scheduledAt")}><Input type="datetime-local" value={scheduledAt} onChange={(e) => setScheduledAt(e.target.value)} /></Field>
        )}
        <Field label={t("learn.dueAt")}><Input type="datetime-local" value={dueAt} onChange={(e) => setDueAt(e.target.value)} /></Field>
        {!isQuiz && <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={accepts} onChange={(e) => setAccepts(e.target.checked)} />{t("learn.acceptsSubmissions")}</label>}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={allowLate} onChange={(e) => setAllowLate(e.target.checked)} />{t("learn.allowLate")}</label>
        {!isQuiz && (
          <fieldset className="rounded-[10px] border border-line p-2">
            <legend className="px-1 text-sm font-medium">{t("learn.rubric")}</legend>
            {rubric.map((c, i) => (
              <div key={c.id} className="mb-2 flex items-end gap-2">
                <Field label={t("learn.criterion")}><Input value={c.title} onChange={(e) => setRubric((r) => r.map((x, j) => (j === i ? { ...x, title: e.target.value } : x)))} /></Field>
                <Field label={t("learn.maxPoints")}><Input type="number" min={1} max={100} className="w-20" value={c.maxPoints} onChange={(e) => setRubric((r) => r.map((x, j) => (j === i ? { ...x, maxPoints: Number(e.target.value) } : x)))} /></Field>
                <Button type="button" variant="ghost" onClick={() => setRubric((r) => r.filter((_, j) => j !== i))}>{t("learn.remove")}</Button>
              </div>
            ))}
            <Button type="button" variant="secondary" onClick={() => setRubric((r) => [...r, { id: `c${Date.now().toString(36)}`, title: "", maxPoints: 4 }])}>{t("learn.addCriterion")}</Button>
          </fieldset>
        )}
        {isQuiz && (
          <fieldset className="rounded-[10px] border border-line p-2">
            <legend className="px-1 text-sm font-medium">{t("learn.questions")}</legend>
            {bank.data && bank.data.length === 0 && <p className="text-sm text-slate-600">{t("learn.noQuestions")}</p>}
            {bank.data?.map((q) => (
              <label key={q.id} className="flex items-start gap-2 text-sm">
                <input type="checkbox" checked={questions.includes(q.id)} onChange={(e) => setQuestions((s) => (e.target.checked ? [...s, q.id] : s.filter((x) => x !== q.id)))} />
                <span>{q.prompt} <span className="text-slate-600">({q.points})</span></span>
              </label>
            ))}
          </fieldset>
        )}
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={publish} onChange={(e) => setPublish(e.target.checked)} />{t("learn.publishNow")}</label>
        {error && <ErrorBox message={error} />}
        <Button type="submit" disabled={busy || !title.trim() || (isQuiz && !questions.length)}>{t("learn.create")}</Button>
      </form>
    </Card>
  );
}

function QuestionBank({ programId }: { programId: string }) {
  const { t } = useSession();
  const bank = useApi<QuestionRow[]>(`/v1/question-bank?programId=${programId}`);
  const [kind, setKind] = useState("single_choice");
  const [topic, setTopic] = useState("");
  const [prompt, setPrompt] = useState("");
  const [options, setOptions] = useState("");
  const [correct, setCorrect] = useState("");
  const [points, setPoints] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    const opts = kind === "short_text" ? [] : options.split("\n").map((o) => o.trim()).filter(Boolean);
    const corr = kind === "short_text" ? correct.split(",").map((c) => c.trim()).filter(Boolean) : correct.split(/[,\s]+/).filter(Boolean).map((n) => Number(n) - 1);
    try { await api("/v1/question-bank", { body: { programId, topic, kind, prompt, options: opts, correct: corr, points } }); setPrompt(""); setOptions(""); setCorrect(""); bank.reload(); }
    catch (err) { setError((err as Error).message); }
  };
  const archive = async (id: string) => { try { await api(`/v1/question-bank/${id}/archive`, { body: {} }); bank.reload(); } catch (e) { setError((e as Error).message); } };
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Card title={t("learn.tab.bank")}>
        {bank.loading && !bank.data && <Loading />}
        {bank.data && bank.data.length === 0 && <Empty />}
        <ol className="flex flex-col gap-2">
          {bank.data?.map((q, n) => (
            <li key={q.id} className="rounded-[10px] border border-line p-2 text-sm">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="font-medium">{n + 1}. {q.prompt}</span>
                <span className="flex items-center gap-2"><Badge>{t(`learn.qkind.${q.kind}` as MessageKey)}</Badge><Badge tone="blue">{q.points} {t("learn.points").toLowerCase()}</Badge>
                  <Button variant="ghost" onClick={() => void archive(q.id)}>{t("learn.archive")}</Button></span>
              </div>
              {q.topic && <p className="text-xs text-slate-600">{q.topic}</p>}
              {q.options.length > 0 && (
                <ul className="ml-4 list-disc">{q.options.map((o, i) => <li key={i} className={q.correct.includes(i) ? "font-semibold text-green-900" : ""}>{o}</li>)}</ul>
              )}
              {q.kind === "short_text" && <p className="text-xs text-green-900">{t("learn.correctAnswers")}: {q.correct.join(", ")}</p>}
            </li>
          ))}
        </ol>
      </Card>
      <Card title={t("learn.addQuestion")}>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Field label={t("learn.kind")}>
            <Select value={kind} onChange={(e) => setKind(e.target.value)}>
              {["single_choice", "multiple_choice", "short_text"].map((k) => <option key={k} value={k}>{t(`learn.qkind.${k}` as MessageKey)}</option>)}
            </Select>
          </Field>
          <Field label={t("learn.topic")}><Input value={topic} onChange={(e) => setTopic(e.target.value)} /></Field>
          <Field label={t("learn.prompt")}><textarea required value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={2} className="rounded-md border border-slate-300 p-2 text-sm" /></Field>
          {kind !== "short_text" && <Field label={t("learn.options")}><textarea value={options} onChange={(e) => setOptions(e.target.value)} rows={4} className="rounded-md border border-slate-300 p-2 text-sm" /></Field>}
          <Field label={t("learn.correctAnswers")} hint={t("learn.correctHint")}><Input required value={correct} onChange={(e) => setCorrect(e.target.value)} /></Field>
          <Field label={t("learn.points")}><Input type="number" min={1} max={100} value={points} onChange={(e) => setPoints(Number(e.target.value))} /></Field>
          {error && <ErrorBox message={error} />}
          <Button type="submit" disabled={!prompt.trim()}>{t("learn.addQuestion")}</Button>
        </form>
      </Card>
    </div>
  );
}

function Scales() {
  const { t } = useSession();
  const num = useNum();
  const scales = useApi<ScaleRow[]>("/v1/grading-scales");
  const [form, setForm] = useState({ name: "", kind: "numeric", minValue: 1, maxValue: 10, passValue: 5, step: 1, isDefault: false });
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try { await api("/v1/grading-scales", { body: form }); setForm({ ...form, name: "" }); scales.reload(); } catch (err) { setError((err as Error).message); }
  };
  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => setForm((f) => ({ ...f, [k]: k === "name" || k === "kind" ? e.target.value : Number(e.target.value) }));
  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
      <Card title={t("learn.tab.scales")}>
        {scales.loading && !scales.data && <Loading />}
        <ul className="flex flex-col gap-2">
          {scales.data?.map((s) => (
            <li key={s.id} className="rounded-[10px] border border-line p-2 text-sm">
              <div className="flex flex-wrap items-center gap-2">
                <span className="font-semibold">{s.name}</span>
                <Badge>{t(`learn.scaleKind.${s.kind}` as MessageKey)}</Badge>
                {s.isDefault && <Badge tone="blue">{t("learn.default")}</Badge>}
              </div>
              <p className="text-slate-700">{num(s.minValue)}–{num(s.maxValue)} · {t("learn.pass")}: {num(s.passValue)} · {t("learn.step")}: {num(s.step)}</p>
              {s.bands.length > 0 && <p className="text-xs text-slate-600">{s.bands.map((b) => `${num(b.min)} ${b.label}`).join(" · ")}</p>}
            </li>
          ))}
        </ul>
      </Card>
      <Card title={t("learn.addScale")}>
        <form onSubmit={submit} className="flex flex-col gap-3">
          <Field label={t("learn.scaleName")}><Input required value={form.name} onChange={set("name")} /></Field>
          <Field label={t("learn.kind")}>
            <Select value={form.kind} onChange={set("kind")}>
              {["numeric", "percentage", "pass_fail"].map((k) => <option key={k} value={k}>{t(`learn.scaleKind.${k}` as MessageKey)}</option>)}
            </Select>
          </Field>
          <div className="grid grid-cols-2 gap-2">
            <Field label={t("learn.min")}><Input type="number" step="0.01" value={form.minValue} onChange={set("minValue")} /></Field>
            <Field label={t("learn.max")}><Input type="number" step="0.01" value={form.maxValue} onChange={set("maxValue")} /></Field>
            <Field label={t("learn.pass")}><Input type="number" step="0.01" value={form.passValue} onChange={set("passValue")} /></Field>
            <Field label={t("learn.step")}><Input type="number" step="0.01" min="0.01" value={form.step} onChange={set("step")} /></Field>
          </div>
          <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={form.isDefault} onChange={(e) => setForm((f) => ({ ...f, isDefault: e.target.checked }))} />{t("learn.default")}</label>
          {error && <ErrorBox message={error} />}
          <Button type="submit" disabled={!form.name.trim()}>{t("learn.addScale")}</Button>
        </form>
      </Card>
    </div>
  );
}
