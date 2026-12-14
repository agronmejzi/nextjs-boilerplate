"use client";

import { useState, type FormEvent } from "react";
import { TASK_PRIORITIES, TASK_STATUSES, type MessageKey, type RecurrenceT, type TaskRow, type TaskStatus } from "@edu/shared";
import { api, download } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { toBase64 } from "@/components/records";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";

interface Staff { id: string; name: string }
interface Objective { id: string; title: string; description: string; ownerUserId: string | null; ownerName: string | null; dueOn: string | null; status: string; tasks: number; done: number; overdue: number }
interface Options { staff: Staff[]; objectives: Objective[] }
interface Detail extends Omit<TaskRow, "comments" | "files"> {
  comments: { id: string; kind: "comment" | "event"; body: string; createdAt: string; author: string | null }[];
  files: { id: string; filename: string; size: number; createdAt: string; uploadedBy: string | null }[];
  canEdit: boolean; canReassign: boolean;
}
interface Report {
  weekStart: string; weekEnd: string;
  totals: { created: number; completed: number; open: number; overdue: number; completedLate: number };
  people: { userId: string | null; name: string; completed: number; open: number; overdue: number }[];
  objectives: { id: string; title: string; done: number; tasks: number }[];
  overdueTasks: { number: string; title: string; assignee: string | null; dueOn: string }[];
}
const PRIORITY_TONE: Record<string, "slate" | "blue" | "amber" | "red"> = { low: "slate", normal: "blue", high: "amber", urgent: "red" };
const STATUS_TONE: Record<TaskStatus, "slate" | "blue" | "red" | "green"> = { todo: "slate", in_progress: "blue", blocked: "red", done: "green" };

/** Requirement 43: staff tasks with list and board views, objectives and weekly reports. */
export default function TasksPage() {
  const { t, can } = useSession();
  const manager = can("tasks.manage");
  const [tab, setTab] = useState<"tasks" | "objectives" | "reports">("tasks");
  const tabs = [["tasks", "tasks.tab.tasks"], ["objectives", "tasks.tab.objectives"], ...(manager ? [["reports", "tasks.tab.reports"]] : [])] as [typeof tab, MessageKey][];
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("tasks.sub")}>{t("tasks.title")}</PageTitle>
      <div className="flex flex-wrap gap-2" role="tablist">
        {tabs.map(([k, label]) => (
          <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{t(label)}</Button>
        ))}
      </div>
      {tab === "tasks" && <Tasks manager={manager} />}
      {tab === "objectives" && <Objectives manager={manager} />}
      {tab === "reports" && <Reports />}
    </div>
  );
}

function Tasks({ manager }: { manager: boolean }) {
  const { t } = useSession();
  const f = useFormat();
  const [view, setView] = useState<"board" | "list">("board");
  const [scope, setScope] = useState<"mine" | "all">(manager ? "all" : "mine");
  const [assignee, setAssignee] = useState("");
  const [objective, setObjective] = useState("");
  const [q, setQ] = useState("");
  const [openId, setOpenId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const params = new URLSearchParams({ scope, ...(assignee ? { assigneeUserId: assignee } : {}), ...(objective ? { objectiveId: objective } : {}), ...(q ? { q } : {}) });
  const list = useApi<TaskRow[]>(`/v1/tasks?${params}`);
  const options = useApi<Options>("/v1/tasks/options");
  const move = async (id: string, status: TaskStatus) => {
    setError(null);
    try { await api(`/v1/tasks/${id}`, { method: "PATCH", body: { status } }); list.reload(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <>
      <Card title={t("tasks.tab.tasks")} actions={<div className="flex flex-wrap gap-2">
        <Button variant={view === "board" ? "primary" : "secondary"} aria-pressed={view === "board"} onClick={() => setView("board")}>{t("tasks.view.board")}</Button>
        <Button variant={view === "list" ? "primary" : "secondary"} aria-pressed={view === "list"} onClick={() => setView("list")}>{t("tasks.view.list")}</Button>
        <Button onClick={() => setAdding(true)}>{t("tasks.add")}</Button>
      </div>}>
        <div className="mb-3 grid gap-2 md:grid-cols-4">
          {manager && <Field label={t("tasks.scope")}><Select value={scope} onChange={(e) => setScope(e.target.value as "mine" | "all")}>
            <option value="all">{t("tasks.scope.all")}</option><option value="mine">{t("tasks.scope.mine")}</option></Select></Field>}
          {manager && <Field label={t("tasks.assignee")}><Select value={assignee} onChange={(e) => setAssignee(e.target.value)}><option value="">{t("tasks.anyone")}</option>
            {options.data?.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>}
          <Field label={t("tasks.objective")}><Select value={objective} onChange={(e) => setObjective(e.target.value)}><option value="">{t("tasks.anyObjective")}</option>
            {options.data?.objectives.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</Select></Field>
          <Field label={t("tasks.search")}><Input value={q} onChange={(e) => setQ(e.target.value)} /></Field>
        </div>
        {error && <ErrorBox message={error} />}
        {list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty>{t("tasks.none")}</Empty> : view === "board" ? (
          <div className="grid gap-3 md:grid-cols-4">
            {TASK_STATUSES.map((s) => {
              const col = list.data!.filter((x) => x.status === s);
              return (
                <section key={s} aria-label={t(`tasks.st.${s}` as MessageKey)} className="rounded-md bg-slate-50 p-2"
                  onDragOver={(e) => e.preventDefault()} onDrop={(e) => { const id = e.dataTransfer.getData("text/task"); if (id) void move(id, s); }}>
                  <h3 className="mb-2 flex items-center justify-between text-sm font-semibold">{t(`tasks.st.${s}` as MessageKey)}<span className="text-xs text-slate-600">{col.length}</span></h3>
                  <ul className="flex flex-col gap-2">
                    {col.map((x) => (
                      <li key={x.id} draggable onDragStart={(e) => e.dataTransfer.setData("text/task", x.id)}
                        className={`rounded-[10px] border bg-white p-2 text-sm shadow-sm ${x.overdue ? "border-red-300" : "border-line"}`}>
                        <button className="text-left font-medium hover:underline" onClick={() => setOpenId(x.id)}>{x.title}</button>
                        <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-slate-600">
                          <span className="font-mono">{x.number}</span>
                          <Badge tone={PRIORITY_TONE[x.priority]}>{t(`tasks.pr.${x.priority}` as MessageKey)}</Badge>
                          {x.overdue && <Badge tone="red">{t("tasks.overdue")}</Badge>}
                          {x.recurrence && <Badge tone="purple">{t("tasks.recurring")}</Badge>}
                        </div>
                        <div className="mt-1 text-xs text-slate-700">{x.assigneeName ?? t("tasks.unassigned")}{x.dueOn ? ` · ${f.date(x.dueOn)}` : ""}</div>
                        <Progress value={x.progress} />
                        <label className="mt-1 block text-xs">
                          <span className="sr-only">{t("tasks.moveTo")}</span>
                          <select className="w-full rounded-md border border-line bg-white px-1 py-0.5 text-xs" aria-label={`${t("tasks.moveTo")} ${x.number}`} value={x.status}
                            onChange={(e) => void move(x.id, e.target.value as TaskStatus)}>
                            {TASK_STATUSES.map((o) => <option key={o} value={o}>{t(`tasks.st.${o}` as MessageKey)}</option>)}
                          </select>
                        </label>
                      </li>
                    ))}
                  </ul>
                </section>
              );
            })}
          </div>
        ) : (
          <Table head={[t("tasks.number"), t("tasks.taskTitle"), t("tasks.assignee"), t("tasks.priority"), t("tasks.due"), t("tasks.status"), t("tasks.progress"), t("tasks.objective")]}>
            {list.data.map((x) => (
              <tr key={x.id} className="hover:bg-slate-50">
                <td className="px-2 py-1.5 font-mono text-xs">{x.number}</td>
                <td className="px-2 py-1.5"><button className="text-left font-medium hover:underline" onClick={() => setOpenId(x.id)}>{x.title}</button>
                  {(x.comments > 0 || x.files > 0) && <div className="text-xs text-slate-600">{x.comments} {t("tasks.commentsShort")} · {x.files} {t("tasks.filesShort")}</div>}</td>
                <td className="px-2 py-1.5">{x.assigneeName ?? "—"}</td>
                <td className="px-2 py-1.5"><Badge tone={PRIORITY_TONE[x.priority]}>{t(`tasks.pr.${x.priority}` as MessageKey)}</Badge></td>
                <td className="px-2 py-1.5">{x.dueOn ? f.date(x.dueOn) : "—"}{x.overdue && <> <Badge tone="red">{t("tasks.overdue")}</Badge></>}</td>
                <td className="px-2 py-1.5"><Badge tone={STATUS_TONE[x.status]}>{t(`tasks.st.${x.status}` as MessageKey)}</Badge></td>
                <td className="px-2 py-1.5 w-28"><Progress value={x.progress} /></td>
                <td className="px-2 py-1.5">{x.objectiveTitle ?? "—"}</td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {adding && options.data && <TaskForm options={options.data} manager={manager} onDone={(id) => { setAdding(false); list.reload(); if (id) setOpenId(id); }} />}
      {openId && options.data && <TaskDetail key={openId} id={openId} options={options.data} onChanged={() => { list.reload(); options.reload(); }} onClose={() => setOpenId(null)} />}
    </>
  );
}

function Progress({ value }: { value: number }) {
  return (
    <div className="mt-1 flex items-center gap-1" title={`${value}%`}>
      <div className="h-1.5 flex-1 rounded bg-slate-200" role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100}>
        <div className={`h-1.5 rounded ${value === 100 ? "bg-green-600" : "bg-blue-600"}`} style={{ width: `${value}%` }} />
      </div>
      <span className="text-xs text-slate-600">{value}%</span>
    </div>
  );
}

type Form = { title: string; description: string; assigneeUserId: string; priority: string; dueOn: string; objectiveId: string; freq: string; interval: string; checklist: { text: string; done: boolean }[] };
const toBody = (v: Form) => ({
  title: v.title, description: v.description, assigneeUserId: v.assigneeUserId || null, priority: v.priority, dueOn: v.dueOn || null, objectiveId: v.objectiveId || null,
  recurrence: v.freq ? { freq: v.freq, interval: Number(v.interval) || 1 } as RecurrenceT : null,
  checklist: v.checklist.filter((c) => c.text.trim()),
});

function TaskFields({ v, setV, options, manager }: { v: Form; setV: (x: Form) => void; options: Options; manager: boolean }) {
  const { t } = useSession();
  const [item, setItem] = useState("");
  return (
    <div className="flex flex-col gap-2">
      <div className="grid gap-2 md:grid-cols-3">
        <Field label={t("tasks.taskTitle")}><Input required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
        {manager && <Field label={t("tasks.assignee")}><Select value={v.assigneeUserId} onChange={(e) => setV({ ...v, assigneeUserId: e.target.value })}>
          <option value="">{t("tasks.unassigned")}</option>{options.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>}
        <Field label={t("tasks.priority")}><Select value={v.priority} onChange={(e) => setV({ ...v, priority: e.target.value })}>
          {TASK_PRIORITIES.map((p) => <option key={p} value={p}>{t(`tasks.pr.${p}` as MessageKey)}</option>)}</Select></Field>
        <Field label={t("tasks.due")}><Input type="date" value={v.dueOn} onChange={(e) => setV({ ...v, dueOn: e.target.value })} /></Field>
        <Field label={t("tasks.objective")}><Select value={v.objectiveId} onChange={(e) => setV({ ...v, objectiveId: e.target.value })}>
          <option value="">—</option>{options.objectives.filter((o) => o.status === "active" || o.id === v.objectiveId).map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}</Select></Field>
        <Field label={t("tasks.repeat")}><div className="flex gap-1">
          <Select value={v.freq} onChange={(e) => setV({ ...v, freq: e.target.value })}>
            <option value="">{t("tasks.repeat.none")}</option><option value="daily">{t("tasks.repeat.daily")}</option><option value="weekly">{t("tasks.repeat.weekly")}</option><option value="monthly">{t("tasks.repeat.monthly")}</option>
          </Select>
          {v.freq && <Input aria-label={t("tasks.repeat.every")} type="number" min={1} max={12} className="w-16" value={v.interval} onChange={(e) => setV({ ...v, interval: e.target.value })} />}
        </div></Field>
      </div>
      <Field label={t("tasks.description")}><textarea className="min-h-16 w-full rounded-md border border-line px-2 py-1 text-sm" value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></Field>
      <fieldset className="rounded-[10px] border border-line p-2">
        <legend className="px-1 text-sm font-medium">{t("tasks.checklist")}</legend>
        <ul className="flex flex-col gap-1">
          {v.checklist.map((c, i) => (
            <li key={i} className="flex items-center gap-2 text-sm">
              <input type="checkbox" aria-label={c.text} checked={c.done} onChange={(e) => setV({ ...v, checklist: v.checklist.map((x, j) => j === i ? { ...x, done: e.target.checked } : x) })} />
              <span className={c.done ? "line-through text-slate-500" : ""}>{c.text}</span>
              <button type="button" className="ml-auto text-xs text-red-700 hover:underline" onClick={() => setV({ ...v, checklist: v.checklist.filter((_, j) => j !== i) })}>{t("tasks.remove")}</button>
            </li>
          ))}
        </ul>
        <div className="mt-1 flex gap-1">
          <Input aria-label={t("tasks.checklistItem")} placeholder={t("tasks.checklistItem")} value={item} onChange={(e) => setItem(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); if (item.trim()) { setV({ ...v, checklist: [...v.checklist, { text: item.trim(), done: false }] }); setItem(""); } } }} />
          <Button type="button" variant="secondary" onClick={() => { if (item.trim()) { setV({ ...v, checklist: [...v.checklist, { text: item.trim(), done: false }] }); setItem(""); } }}>{t("tasks.addItem")}</Button>
        </div>
      </fieldset>
    </div>
  );
}

function TaskForm({ options, manager, onDone }: { options: Options; manager: boolean; onDone: (id?: string) => void }) {
  const { t } = useSession();
  const [v, setV] = useState<Form>({ title: "", description: "", assigneeUserId: "", priority: "normal", dueOn: "", objectiveId: "", freq: "", interval: "1", checklist: [] });
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    try { const r = await api<{ id: string }>("/v1/tasks", { method: "POST", body: toBody(v) }); onDone(r.id); } catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={t("tasks.add")}>
      <form onSubmit={submit} className="flex flex-col gap-2">
        <TaskFields v={v} setV={setV} options={options} manager={manager} />
        {error && <ErrorBox message={error} />}
        <div className="flex gap-2"><Button type="submit">{t("tasks.save")}</Button><Button type="button" variant="secondary" onClick={() => onDone()}>{t("tasks.cancel")}</Button></div>
      </form>
    </Card>
  );
}

function eventText(t: (k: MessageKey) => string, body: string) {
  const [k, ...rest] = body.split(":");
  const v = rest.join(":");
  if (k === "status") { const [a, b] = v.split(">"); return `${t(`tasks.st.${a}` as MessageKey)} → ${t(`tasks.st.${b}` as MessageKey)}`; }
  const map: Record<string, MessageKey> = { created: "tasks.ev.created", assigned: "tasks.ev.assigned", due: "tasks.ev.due", file: "tasks.ev.file", recurring: "tasks.ev.recurring", next: "tasks.ev.next", source: "tasks.ev.source" };
  return map[k] ? `${t(map[k]!)}${v ? ` ${v}` : ""}` : body;
}

function TaskDetail({ id, options, onChanged, onClose }: { id: string; options: Options; onChanged: () => void; onClose: () => void }) {
  const { t } = useSession();
  const f = useFormat();
  const d = useApi<Detail>(`/v1/tasks/${id}`);
  const [edit, setEdit] = useState<Form | null>(null);
  const [comment, setComment] = useState("");
  const [msg, setMsg] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (d.loading && !d.data) return <Loading />;
  if (d.error || !d.data) return <ErrorBox message={d.error ?? ""} />;
  const x = d.data;
  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setError(null); setMsg(null);
    try { await fn(); d.reload(); onChanged(); if (ok) setMsg(ok); } catch (e) { setError((e as Error).message); }
  };
  const patch = (body: object) => run(async () => {
    const r = await api<{ next: { number: string } | null }>(`/v1/tasks/${id}`, { method: "PATCH", body });
    if (r.next) setMsg(`${t("tasks.nextCreated")} ${r.next.number}`);
  });
  const form: Form = { title: x.title, description: x.description, assigneeUserId: x.assigneeUserId ?? "", priority: x.priority, dueOn: x.dueOn ?? "", objectiveId: x.objectiveId ?? "",
    freq: x.recurrence?.freq ?? "", interval: String(x.recurrence?.interval ?? 1), checklist: x.checklist };
  return (
    <Card title={<span><span className="font-mono text-sm text-slate-600">{x.number}</span> {x.title}</span>} actions={<Button variant="ghost" onClick={onClose}>{t("tasks.close")}</Button>}>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <Badge tone={STATUS_TONE[x.status]}>{t(`tasks.st.${x.status}` as MessageKey)}</Badge>
          <Badge tone={PRIORITY_TONE[x.priority]}>{t(`tasks.pr.${x.priority}` as MessageKey)}</Badge>
          {x.overdue && <Badge tone="red">{t("tasks.overdue")}</Badge>}
          {x.recurrence && <Badge tone="purple">{t(`tasks.repeat.${x.recurrence.freq}` as MessageKey)}{x.recurrence.interval > 1 ? ` ×${x.recurrence.interval}` : ""}</Badge>}
          <span>{t("tasks.assignee")}: {x.assigneeName ?? t("tasks.unassigned")}</span>
          <span>· {t("tasks.due")}: {x.dueOn ? f.date(x.dueOn) : "—"}</span>
          <span>· {t("tasks.createdBy")}: {x.createdByName}</span>
          {x.objectiveTitle && <span>· {t("tasks.objective")}: {x.objectiveTitle}</span>}
        </div>
        <Progress value={x.progress} />
        {x.description && <p className="whitespace-pre-wrap text-sm">{x.description}</p>}
        {msg && <p role="status" className="text-sm text-green-800">{msg}</p>}
        {error && <ErrorBox message={error} />}
        {x.canEdit && !edit && (
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t("tasks.status")}><Select value={x.status} onChange={(e) => void patch({ status: e.target.value })}>
              {TASK_STATUSES.map((s) => <option key={s} value={s}>{t(`tasks.st.${s}` as MessageKey)}</option>)}</Select></Field>
            {!x.checklist.length && x.status !== "done" && <Field label={t("tasks.progress")}><Select value={String(x.progress)} onChange={(e) => void patch({ progress: Number(e.target.value) })}>
              {[0, 10, 25, 50, 75, 90].map((p) => <option key={p} value={p}>{p}%</option>)}</Select></Field>}
            <Button variant="secondary" onClick={() => setEdit(form)}>{t("tasks.edit")}</Button>
          </div>
        )}
        {x.checklist.length > 0 && !edit && (
          <ul className="flex flex-col gap-1 text-sm" aria-label={t("tasks.checklist")}>
            {x.checklist.map((c, i) => (
              <li key={i}><label className="flex items-center gap-2">
                <input type="checkbox" disabled={!x.canEdit} checked={c.done} onChange={(e) => void patch({ checklist: x.checklist.map((y, j) => j === i ? { ...y, done: e.target.checked } : y) })} />
                <span className={c.done ? "line-through text-slate-500" : ""}>{c.text}</span>
              </label></li>
            ))}
          </ul>
        )}
        {edit && (
          <form className="flex flex-col gap-2" onSubmit={(e) => { e.preventDefault(); void patch(toBody(edit)).then(() => setEdit(null)); }}>
            <TaskFields v={edit} setV={setEdit} options={options} manager={x.canReassign} />
            <div className="flex gap-2"><Button type="submit">{t("tasks.save")}</Button><Button type="button" variant="secondary" onClick={() => setEdit(null)}>{t("tasks.cancel")}</Button></div>
          </form>
        )}
        <div className="grid gap-3 md:grid-cols-2">
          <section>
            <h3 className="mb-1 text-sm font-semibold">{t("tasks.activity")}</h3>
            <ol className="flex max-h-80 flex-col gap-1 overflow-auto text-sm">
              {x.comments.map((c) => (
                <li key={c.id} className={c.kind === "comment" ? "rounded bg-slate-50 p-2" : "text-xs text-slate-600"}>
                  <span className="font-medium">{c.author ?? "—"}</span> <span className="text-xs text-slate-500">{f.dateTime(c.createdAt)}</span>
                  <div className={c.kind === "comment" ? "whitespace-pre-wrap" : ""}>{c.kind === "comment" ? c.body : eventText(t, c.body)}</div>
                </li>
              ))}
            </ol>
            <form className="mt-2 flex gap-1" onSubmit={(e) => { e.preventDefault(); if (comment.trim()) void run(() => api(`/v1/tasks/${id}/comments`, { method: "POST", body: { body: comment } })).then(() => setComment("")); }}>
              <Input aria-label={t("tasks.comment")} placeholder={t("tasks.comment")} value={comment} onChange={(e) => setComment(e.target.value)} />
              <Button type="submit" variant="secondary">{t("tasks.send")}</Button>
            </form>
          </section>
          <section>
            <h3 className="mb-1 text-sm font-semibold">{t("tasks.files")}</h3>
            {!x.files.length ? <p className="text-sm text-slate-600">{t("tasks.noFiles")}</p> : (
              <ul className="flex flex-col gap-1 text-sm">
                {x.files.map((fl) => (
                  <li key={fl.id}><button className="text-blue-800 hover:underline" onClick={() => void download(`/v1/task-files/${fl.id}`, fl.filename).catch((e: Error) => setError(e.message))}>{fl.filename}</button>
                    <span className="text-xs text-slate-600"> · {Math.ceil(fl.size / 1024)} KB · {fl.uploadedBy}</span></li>
                ))}
              </ul>
            )}
            <label className="mt-2 block text-sm">{t("tasks.attach")}
              <input type="file" accept="image/png,image/jpeg,application/pdf" className="mt-1 block text-sm" onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) void run(async () => api(`/v1/tasks/${id}/files`, { method: "POST", body: { filename: file.name, contentType: file.type, dataBase64: await toBase64(file) } }));
                e.target.value = "";
              }} />
            </label>
          </section>
        </div>
      </div>
    </Card>
  );
}

function Objectives({ manager }: { manager: boolean }) {
  const { t } = useSession();
  const f = useFormat();
  const list = useApi<Objective[]>("/v1/objectives");
  const options = useApi<Options>("/v1/tasks/options");
  const blank = { title: "", description: "", ownerUserId: "", dueOn: "", status: "active" };
  const [v, setV] = useState<typeof blank | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const save = async (e: FormEvent) => {
    e.preventDefault();
    if (!v) return;
    setError(null);
    try {
      await api(editing ? `/v1/objectives/${editing}` : "/v1/objectives", { method: editing ? "PUT" : "POST", body: { ...v, ownerUserId: v.ownerUserId || null, dueOn: v.dueOn || null } });
      setV(null); setEditing(null); list.reload();
    } catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={t("tasks.tab.objectives")} actions={manager && <Button onClick={() => { setEditing(null); setV(blank); }}>{t("tasks.addObjective")}</Button>}>
      {v && (
        <form onSubmit={save} className="mb-3 grid gap-2 md:grid-cols-4">
          <Field label={t("tasks.objTitle")}><Input required value={v.title} onChange={(e) => setV({ ...v, title: e.target.value })} /></Field>
          <Field label={t("tasks.owner")}><Select value={v.ownerUserId} onChange={(e) => setV({ ...v, ownerUserId: e.target.value })}><option value="">—</option>
            {options.data?.staff.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</Select></Field>
          <Field label={t("tasks.due")}><Input type="date" value={v.dueOn} onChange={(e) => setV({ ...v, dueOn: e.target.value })} /></Field>
          <Field label={t("tasks.status")}><Select value={v.status} onChange={(e) => setV({ ...v, status: e.target.value })}>
            {["active", "achieved", "dropped"].map((s) => <option key={s} value={s}>{t(`tasks.obj.${s}` as MessageKey)}</option>)}</Select></Field>
          <div className="md:col-span-4"><Field label={t("tasks.description")}><Input value={v.description} onChange={(e) => setV({ ...v, description: e.target.value })} /></Field></div>
          {error && <div className="md:col-span-4"><ErrorBox message={error} /></div>}
          <div className="flex gap-2"><Button type="submit">{t("tasks.save")}</Button><Button type="button" variant="secondary" onClick={() => setV(null)}>{t("tasks.cancel")}</Button></div>
        </form>
      )}
      {list.loading && !list.data ? <Loading /> : !list.data?.length ? <Empty>{t("tasks.noObjectives")}</Empty> : (
        <Table head={[t("tasks.objTitle"), t("tasks.owner"), t("tasks.due"), t("tasks.status"), t("tasks.progress"), t("tasks.overdue"), ""]}>
          {list.data.map((o) => (
            <tr key={o.id}>
              <td className="px-2 py-1.5"><div className="font-medium">{o.title}</div>{o.description && <div className="text-xs text-slate-600">{o.description}</div>}</td>
              <td className="px-2 py-1.5">{o.ownerName ?? "—"}</td>
              <td className="px-2 py-1.5">{o.dueOn ? f.date(o.dueOn) : "—"}</td>
              <td className="px-2 py-1.5"><Badge tone={o.status === "active" ? "blue" : o.status === "achieved" ? "green" : "slate"}>{t(`tasks.obj.${o.status}` as MessageKey)}</Badge></td>
              <td className="px-2 py-1.5 w-40"><Progress value={o.tasks ? Math.round((o.done / o.tasks) * 100) : 0} /><span className="text-xs text-slate-600">{o.done}/{o.tasks}</span></td>
              <td className="px-2 py-1.5">{o.overdue || "—"}</td>
              <td className="px-2 py-1.5">{manager && <Button variant="ghost" onClick={() => { setEditing(o.id); setV({ title: o.title, description: o.description, ownerUserId: o.ownerUserId ?? "", dueOn: o.dueOn ?? "", status: o.status }); }}>{t("tasks.edit")}</Button>}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function Reports() {
  const { t } = useSession();
  const current = useApi<Report>("/v1/task-reports/current");
  const past = useApi<{ weekStart: string; data: Report }[]>("/v1/task-reports");
  const [pick, setPick] = useState<string>("current");
  const report = pick === "current" ? current.data : past.data?.find((r) => r.weekStart === pick)?.data;
  return (
    <Card title={t("tasks.tab.reports")} actions={
      <Field label={t("tasks.week")}><Select value={pick} onChange={(e) => setPick(e.target.value)}>
        <option value="current">{t("tasks.thisWeek")}</option>
        {past.data?.map((r) => <option key={r.weekStart} value={r.weekStart}>{r.weekStart} – {r.data.weekEnd}</option>)}
      </Select></Field>}>
      <p className="mb-3 text-sm text-slate-600">{t("tasks.reportNote")}</p>
      {!report ? <Loading /> : <ReportView r={report} />}
    </Card>
  );
}

function ReportView({ r }: { r: Report }) {
  const { t } = useSession();
  const f = useFormat();
  const stats: [MessageKey, number][] = [["tasks.rep.created", r.totals.created], ["tasks.rep.completed", r.totals.completed], ["tasks.rep.late", r.totals.completedLate], ["tasks.rep.open", r.totals.open], ["tasks.rep.overdue", r.totals.overdue]];
  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm font-medium">{f.date(r.weekStart)} – {f.date(r.weekEnd)}</p>
      <dl className="grid grid-cols-2 gap-2 md:grid-cols-5">
        {stats.map(([k, n]) => <div key={k} className="rounded-[10px] border border-line p-2"><dt className="text-xs text-slate-600">{t(k)}</dt><dd className="text-xl font-semibold">{n}</dd></div>)}
      </dl>
      <div className="grid gap-4 md:grid-cols-2">
        <section>
          <h3 className="mb-1 text-sm font-semibold">{t("tasks.rep.people")}</h3>
          {!r.people.length ? <Empty>{t("tasks.none")}</Empty> : (
            <Table head={[t("tasks.assignee"), t("tasks.rep.completed"), t("tasks.rep.open"), t("tasks.rep.overdue")]}>
              {r.people.map((p) => <tr key={p.userId ?? "-"}><td className="px-2 py-1">{p.userId ? p.name : t("tasks.unassigned")}</td><td className="px-2 py-1">{p.completed}</td><td className="px-2 py-1">{p.open}</td><td className="px-2 py-1">{p.overdue ? <Badge tone="red">{p.overdue}</Badge> : 0}</td></tr>)}
            </Table>
          )}
        </section>
        <section>
          <h3 className="mb-1 text-sm font-semibold">{t("tasks.tab.objectives")}</h3>
          {!r.objectives.length ? <Empty>{t("tasks.noObjectives")}</Empty> : (
            <ul className="flex flex-col gap-2 text-sm">{r.objectives.map((o) => <li key={o.id}>{o.title} <span className="text-xs text-slate-600">{o.done}/{o.tasks}</span><Progress value={o.tasks ? Math.round((o.done / o.tasks) * 100) : 0} /></li>)}</ul>
          )}
        </section>
      </div>
      {r.overdueTasks.length > 0 && (
        <section>
          <h3 className="mb-1 text-sm font-semibold">{t("tasks.rep.overdueList")}</h3>
          <Table head={[t("tasks.number"), t("tasks.taskTitle"), t("tasks.assignee"), t("tasks.due")]}>
            {r.overdueTasks.map((o) => <tr key={o.number}><td className="px-2 py-1 font-mono text-xs">{o.number}</td><td className="px-2 py-1">{o.title}</td><td className="px-2 py-1">{o.assignee ?? "—"}</td><td className="px-2 py-1">{f.date(o.dueOn)}</td></tr>)}
          </Table>
        </section>
      )}
    </div>
  );
}
