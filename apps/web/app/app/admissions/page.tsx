"use client";

import Link from "next/link";
import { useState, type FormEvent } from "react";
import { ACTIVITY_KINDS, LEAD_SOURCES, LEAD_STAGES, type AdmissionsReport, type LeadDetail, type LeadRow, type MessageKey } from "@edu/shared";
import { api, ApiRequestError } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";
import { Applications } from "@/components/applications";

interface Catalog { campuses: { id: string; name: string }[]; programs: { id: string; name: string }[]; groups: { id: string; name: string; programName: string; campusId: string; capacity: number; enrolledCount: number }[] }
interface Person { id: string; fullName: string }

const thisMonth = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date()).slice(0, 7);
const today = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date());
const toCents = (v: string) => Math.round(Number(v.replace(",", ".")) * 100);
const errMsg = (e: unknown) => (e as Error).message;
const OPEN_STAGES = ["new", "contacted", "appointment", "applied"] as const;
const STAGE_TONE: Record<string, "slate" | "blue" | "purple" | "amber" | "green" | "red"> = { new: "blue", contacted: "slate", appointment: "purple", applied: "amber", enrolled: "green", lost: "red" };

/** Requirement 34: admissions pipeline, follow-ups, conversion and acquisition cost. */
export default function AdmissionsPage() {
  const { t } = useSession();
  const [tab, setTab] = useState<"pipeline" | "applications" | "report" | "intake">("pipeline");
  return (
    <div>
      <PageTitle sub={t("adm.sub")}>{t("adm.title")}</PageTitle>
      <div role="tablist" className="mb-4 flex gap-2">
        {(["pipeline", "applications", "report", "intake"] as const).map((k) => (
          <Button key={k} role="tab" aria-selected={tab === k} variant={tab === k ? "primary" : "secondary"} onClick={() => setTab(k)}>{t(k === "applications" ? "app.tab" : (`adm.tab.${k}` as MessageKey))}</Button>
        ))}
      </div>
      {tab === "pipeline" && <Pipeline />}
      {tab === "applications" && <Applications />}
      {tab === "report" && <Report />}
      {tab === "intake" && <Intake />}
    </div>
  );
}

function Pipeline() {
  const { t } = useSession();
  const f = useFormat();
  const [q, setQ] = useState("");
  const [mine, setMine] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [openId, setOpenId] = useState<string | null>(null);
  const leads = useApi<LeadRow[]>(`/v1/leads?${new URLSearchParams({ ...(q ? { q } : {}), ...(mine ? { mine: "1" } : {}) })}`);
  const tasks = useApi<{ id: string; kind: string; title: string; dueAt: string; leadId: string; number: string; leadName: string }[]>("/v1/leads/my-tasks");
  const catalog = useApi<Catalog>("/v1/catalog");
  const staff = useApi<Person[]>("/v1/leads/staff");
  const reload = () => { leads.reload(); tasks.reload(); };
  const rows = leads.data ?? [];
  const closed = rows.filter((l) => l.stage === "enrolled" || l.stage === "lost");
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Input className="w-80" placeholder={t("adm.search")} aria-label={t("adm.search")} value={q} onChange={(e) => setQ(e.target.value)} />
        <label className="flex items-center gap-1 text-sm"><input type="checkbox" checked={mine} onChange={(e) => setMine(e.target.checked)} /> {t("adm.mine")}</label>
        <Button onClick={() => setShowNew((v) => !v)}>{t("adm.new")}</Button>
      </div>
      {showNew && catalog.data && <NewLead catalog={catalog.data} onCreated={(id) => { setShowNew(false); setOpenId(id); reload(); }} />}
      {tasks.data && tasks.data.length > 0 && (
        <Card title={t("adm.myTasks")}>
          <ul className="flex flex-col gap-1 text-sm">
            {tasks.data.map((x) => (
              <li key={x.id}>
                <button className="text-left underline-offset-2 hover:underline" onClick={() => setOpenId(x.leadId)}>
                  <span className={new Date(x.dueAt) < new Date() ? "font-semibold text-red-800" : "font-medium"}>{f.dateTime(x.dueAt)}</span> · {t(`adm.task.${x.kind}` as MessageKey)}: {x.title} · {x.number} {x.leadName}
                </button>
              </li>
            ))}
          </ul>
        </Card>
      )}
      {leads.loading && !leads.data && <Loading />}
      {leads.error && <ErrorBox message={leads.error} onRetry={reload} />}
      <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-4" aria-label={t("adm.tab.pipeline")}>
        {OPEN_STAGES.map((s) => {
          const col = rows.filter((l) => l.stage === s);
          return (
            <section key={s} aria-label={t(`adm.stage.${s}` as MessageKey)} className="rounded-lg border border-slate-200 bg-slate-50 p-2">
              <h3 className="mb-2 flex items-center justify-between text-sm font-semibold">{t(`adm.stage.${s}` as MessageKey)} <Badge tone={STAGE_TONE[s]}>{col.length}</Badge></h3>
              <div className="flex flex-col gap-2">
                {col.map((l) => (
                  <button key={l.id} onClick={() => setOpenId(l.id)} className={`rounded-md border bg-white p-2 text-left text-sm shadow-sm hover:border-blue-400 ${openId === l.id ? "border-blue-500" : "border-slate-200"}`}>
                    <div className="font-medium">{l.firstName} {l.lastName ?? ""}</div>
                    <div className="text-xs text-slate-600">{l.number} · {t(`adm.source.${l.source}` as MessageKey)}{l.campaign ? ` · ${l.campaign}` : ""}</div>
                    {l.programName && <div className="text-xs text-slate-600">{l.programName}</div>}
                    <div className="mt-1 text-xs text-slate-600">{l.assignedName ?? t("adm.unassigned")}{l.nextTaskAt ? ` · ${t("adm.next")}: ${f.dateTime(l.nextTaskAt)}` : ""}</div>
                  </button>
                ))}
                {col.length === 0 && <div className="p-2 text-xs text-slate-500">{t("adm.empty")}</div>}
              </div>
            </section>
          );
        })}
      </div>
      {closed.length > 0 && (
        <Card title={`${t("adm.stage.enrolled")} / ${t("adm.stage.lost")}`}>
          <Table head={[t("adm.firstName"), t("adm.source"), t("adm.stage"), t("adm.lostReason")]}>
            {closed.map((l) => (
              <tr key={l.id} className="cursor-pointer hover:bg-slate-50" onClick={() => setOpenId(l.id)}>
                <td className="px-2 py-1.5">{l.number} · {l.firstName} {l.lastName ?? ""}</td>
                <td className="px-2 py-1.5">{t(`adm.source.${l.source}` as MessageKey)}</td>
                <td className="px-2 py-1.5"><Badge tone={STAGE_TONE[l.stage]}>{t(`adm.stage.${l.stage}` as MessageKey)}</Badge></td>
                <td className="px-2 py-1.5">{l.lostReason ?? ""}</td>
              </tr>
            ))}
          </Table>
        </Card>
      )}
      {openId && catalog.data && <LeadPanel key={openId} id={openId} catalog={catalog.data} staff={staff.data ?? []} onChanged={reload} onClose={() => setOpenId(null)} />}
    </div>
  );
}

function NewLead({ catalog, onCreated }: { catalog: Catalog; onCreated: (id: string) => void }) {
  const { t } = useSession();
  const [v, setV] = useState({ firstName: "", lastName: "", email: "", phone: "", guardianName: "", programId: "", campusId: "", source: "walk_in", campaign: "", message: "", consentContact: true });
  const [error, setError] = useState<string | null>(null);
  const [dups, setDups] = useState<{ number: string; name: string; stage: string }[] | null>(null);
  const submit = async (confirmDuplicate: boolean) => {
    setError(null);
    try {
      const body = { ...v, programId: v.programId || undefined, campusId: v.campusId || undefined, confirmDuplicate };
      const r = await api<LeadDetail>("/v1/leads", { body });
      onCreated(r.id);
    } catch (e) {
      if (e instanceof ApiRequestError && e.code === "possible_duplicate") setDups((e.details as { leads: typeof dups }).leads);
      else setError(errMsg(e));
    }
  };
  const on = (k: keyof typeof v) => (e: { target: { value: string } }) => setV({ ...v, [k]: e.target.value });
  return (
    <Card title={t("adm.new")}>
      <form onSubmit={(e: FormEvent) => { e.preventDefault(); void submit(false); }} className="grid gap-2 md:grid-cols-3" aria-label={t("adm.new")}>
        <Field label={t("adm.firstName")}><Input required value={v.firstName} onChange={on("firstName")} /></Field>
        <Field label={t("adm.lastName")}><Input value={v.lastName} onChange={on("lastName")} /></Field>
        <Field label={t("adm.guardian")}><Input value={v.guardianName} onChange={on("guardianName")} /></Field>
        <Field label={t("adm.phone")}><Input value={v.phone} onChange={on("phone")} placeholder="044 123 456" /></Field>
        <Field label={t("adm.email")}><Input type="email" value={v.email} onChange={on("email")} /></Field>
        <Field label={t("adm.source")}><Select value={v.source} onChange={on("source")}>{LEAD_SOURCES.map((s) => <option key={s} value={s}>{t(`adm.source.${s}` as MessageKey)}</option>)}</Select></Field>
        <Field label={t("adm.program")}><Select value={v.programId} onChange={on("programId")}><option value="">{t("adm.none")}</option>{catalog.programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}</Select></Field>
        <Field label={t("adm.campus")}><Select value={v.campusId} onChange={on("campusId")}><option value="">{t("adm.none")}</option>{catalog.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        <Field label={t("adm.campaign")}><Input value={v.campaign} onChange={on("campaign")} /></Field>
        <div className="md:col-span-3"><Field label={t("adm.message")}><Input value={v.message} onChange={on("message")} /></Field></div>
        <label className="flex items-center gap-1 text-sm md:col-span-2"><input type="checkbox" checked={v.consentContact} onChange={(e) => setV({ ...v, consentContact: e.target.checked })} /> {t("adm.consent")}</label>
        <div className="flex justify-end"><Button type="submit">{t("adm.save")}</Button></div>
      </form>
      {error && <div className="mt-2"><ErrorBox message={error} /></div>}
      {dups && (
        <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm" role="alert">
          <p>{t("adm.duplicate")}</p>
          <ul className="list-disc pl-5">{dups.map((d) => <li key={d.number}>{d.number} {d.name} ({t(`adm.stage.${d.stage}` as MessageKey)})</li>)}</ul>
          <Button className="mt-2" variant="secondary" onClick={() => void submit(true)}>{t("adm.createAnyway")}</Button>
        </div>
      )}
    </Card>
  );
}

function LeadPanel({ id, catalog, staff, onChanged, onClose }: { id: string; catalog: Catalog; staff: Person[]; onChanged: () => void; onClose: () => void }) {
  const { t, can } = useSession();
  const f = useFormat();
  const lead = useApi<LeadDetail>(`/v1/leads/${id}`);
  const [error, setError] = useState<string | null>(null);
  const [act, setAct] = useState({ kind: "call", body: "", outbound: false });
  const [task, setTask] = useState({ kind: "reminder", title: "", dueAt: "" });
  const [lost, setLost] = useState("");
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); lead.reload(); onChanged(); } catch (e) { setError(errMsg(e)); } };
  const l = lead.data;
  if (!l) return lead.error ? <ErrorBox message={lead.error} /> : <Loading />;
  const closed = l.stage === "enrolled";
  const patch = (body: object) => run(() => api(`/v1/leads/${id}`, { method: "PATCH", body }));
  return (
    <Card title={`${l.number} · ${l.firstName} ${l.lastName ?? ""}`} actions={<Button variant="ghost" onClick={onClose}>{t("adm.close")}</Button>}>
      <div className="mb-3 flex flex-wrap gap-2 text-sm text-slate-700">
        <Badge tone={STAGE_TONE[l.stage]}>{t(`adm.stage.${l.stage}` as MessageKey)}</Badge>
        <span>{t(`adm.source.${l.source}` as MessageKey)}{l.campaign ? ` · ${l.campaign}` : ""}</span>
        {l.phone && <span>☎ +{l.phone}</span>}
        {l.email && <span>✉ {l.email}</span>}
        {l.guardianName && <span>{t("adm.guardian")}: {l.guardianName}</span>}
        {!l.consentContact && <Badge tone="amber">{t("adm.consent")}: —</Badge>}
      </div>
      {error && <div className="mb-2"><ErrorBox message={error} /></div>}
      {l.studentId && (
        <div className="mb-3 rounded-md border border-green-300 bg-green-50 p-2 text-sm">{t("adm.converted")} · <Link className="underline" href={`/app/students/${l.studentId}`}>{t("adm.openStudent")}</Link></div>
      )}
      {l.matchingStudents.length > 0 && (
        <div className="mb-3 rounded-md border border-amber-300 bg-amber-50 p-2 text-sm">{t("adm.matching")}: {l.matchingStudents.map((s) => <Link key={s.id} className="ml-1 underline" href={`/app/students/${s.id}`}>{s.studentNumber} {s.name}</Link>)}</div>
      )}
      <div className="grid gap-4 lg:grid-cols-2">
        <div className="flex flex-col gap-3">
          {!closed && (
            <div className="grid grid-cols-2 gap-2">
              <Field label={t("adm.stage")}>
                <Select value={l.stage === "lost" ? "lost" : l.stage} onChange={(e) => { if (e.target.value !== "lost") void patch({ stage: e.target.value }); else setLost(" "); }}>
                  {LEAD_STAGES.filter((s) => s !== "enrolled").map((s) => <option key={s} value={s}>{t(`adm.stage.${s}` as MessageKey)}</option>)}
                </Select>
              </Field>
              <Field label={t("adm.assignee")}>
                <Select value={l.assignedUserId ?? ""} onChange={(e) => void patch({ assignedUserId: e.target.value || null })}>
                  <option value="">{t("adm.unassigned")}</option>
                  {staff.map((p) => <option key={p.id} value={p.id}>{p.fullName}</option>)}
                </Select>
              </Field>
              <Field label={t("adm.program")}>
                <Select value={l.programId ?? ""} onChange={(e) => void patch({ programId: e.target.value || null })}>
                  <option value="">{t("adm.none")}</option>{catalog.programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
                </Select>
              </Field>
              <Field label={t("adm.campus")}>
                <Select value={l.campusId ?? ""} onChange={(e) => void patch({ campusId: e.target.value || null })}>
                  <option value="">{t("adm.none")}</option>{catalog.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                </Select>
              </Field>
            </div>
          )}
          {lost && l.stage !== "lost" && (
            <form className="flex items-end gap-2" onSubmit={(e) => { e.preventDefault(); void patch({ stage: "lost", lostReason: lost.trim() }).then(() => setLost("")); }}>
              <Field label={t("adm.lostReason")}><Input required value={lost.trim()} onChange={(e) => setLost(e.target.value || " ")} /></Field>
              <Button type="submit" variant="danger">{t("adm.save")}</Button>
            </form>
          )}
          {l.stage === "lost" && l.lostReason && <p className="text-sm text-slate-700">{t("adm.lostReason")}: {l.lostReason}</p>}

          {!closed && (
            <form className="flex flex-col gap-2" aria-label={t("adm.addActivity")} onSubmit={(e) => { e.preventDefault(); void run(async () => { await api(`/v1/leads/${id}/activities`, { body: act }); setAct({ ...act, body: "" }); }); }}>
              <h3 className="text-sm font-semibold">{t("adm.addActivity")}</h3>
              <div className="flex gap-2">
                <Select aria-label={t("adm.kind.note")} value={act.kind} onChange={(e) => setAct({ ...act, kind: e.target.value })}>{ACTIVITY_KINDS.map((k) => <option key={k} value={k}>{t(`adm.kind.${k}` as MessageKey)}</option>)}</Select>
                <Input className="flex-1" required aria-label={t("adm.message")} value={act.body} onChange={(e) => setAct({ ...act, body: e.target.value })} />
                <Button type="submit">{t("adm.add")}</Button>
              </div>
              {["email", "whatsapp", "sms"].includes(act.kind) && (
                <label className="flex items-center gap-1 text-xs"><input type="checkbox" checked={act.outbound} onChange={(e) => setAct({ ...act, outbound: e.target.checked })} /> {t("adm.outbound")}</label>
              )}
            </form>
          )}

          <div>
            <h3 className="mb-1 text-sm font-semibold">{t("adm.tasks")}</h3>
            <ul className="flex flex-col gap-1 text-sm">
              {l.tasks.map((x) => (
                <li key={x.id} className="flex items-center justify-between gap-2">
                  <span className={x.doneAt ? "text-slate-500 line-through" : ""}>{f.dateTime(x.dueAt)} · {t(`adm.task.${x.kind}` as MessageKey)}: {x.title}{x.assignedName ? ` (${x.assignedName})` : ""}</span>
                  {!x.doneAt && <Button variant="secondary" onClick={() => void run(() => api(`/v1/lead-tasks/${x.id}/done`, { body: {} }))}>{t("adm.markDone")}</Button>}
                </li>
              ))}
            </ul>
            {!closed && l.stage !== "lost" && (
              <form className="mt-2 flex flex-wrap items-end gap-2" aria-label={t("adm.addTask")} onSubmit={(e) => { e.preventDefault(); void run(async () => {
                await api(`/v1/leads/${id}/tasks`, { body: { kind: task.kind, title: task.title, dueAt: new Date(task.dueAt).toISOString(), campusId: task.kind === "appointment" ? l.campusId ?? undefined : undefined } });
                setTask({ ...task, title: "", dueAt: "" });
              }); }}>
                <Select aria-label={t("adm.addTask")} value={task.kind} onChange={(e) => setTask({ ...task, kind: e.target.value })}><option value="reminder">{t("adm.task.reminder")}</option><option value="appointment">{t("adm.task.appointment")}</option></Select>
                <Input required aria-label={t("adm.taskTitle")} placeholder={t("adm.taskTitle")} value={task.title} onChange={(e) => setTask({ ...task, title: e.target.value })} />
                <Input required type="datetime-local" aria-label={t("adm.due")} value={task.dueAt} onChange={(e) => setTask({ ...task, dueAt: e.target.value })} />
                <Button type="submit">{t("adm.add")}</Button>
              </form>
            )}
          </div>

          {!closed && l.stage !== "lost" && can("students.write") && <Convert lead={l} catalog={catalog} onDone={() => { lead.reload(); onChanged(); }} />}
        </div>

        <div>
          <h3 className="mb-1 text-sm font-semibold">{t("adm.history")}</h3>
          <ol className="flex flex-col gap-2 text-sm" aria-label={t("adm.history")}>
            {l.activities.map((a) => (
              <li key={a.id} className="rounded-md border border-slate-200 p-2">
                <div className="flex flex-wrap items-center gap-2 text-xs text-slate-600">
                  <span className="font-semibold text-slate-800">{t(`adm.kind.${a.kind}` as MessageKey)}</span>
                  <span>{f.dateTime(a.at)}</span>{a.actorName && <span>· {a.actorName}</span>}
                  {a.outbound && <Badge tone={a.simulated ? "amber" : "slate"}>{a.simulated ? t("adm.simulated") : "↗"}</Badge>}
                </div>
                {a.kind === "stage_change" && <div>{t(`adm.stage.${String(a.data.from)}` as MessageKey)} → {t(`adm.stage.${String(a.data.to)}` as MessageKey)}</div>}
                {a.kind === "assignment" && <div>{staff.find((p) => p.id === a.data.to)?.fullName ?? t("adm.unassigned")}</div>}
                {a.kind === "inquiry" && <div className="text-xs text-slate-600">{t(`adm.source.${String(a.data.source)}` as MessageKey)}{a.data.campaign ? ` · ${String(a.data.campaign)}` : ""}</div>}
                {a.kind === "conversion" && <div>{t("adm.converted")}: {String(a.data.studentNumber)}</div>}
                {a.body && <div className="whitespace-pre-wrap">{a.body}</div>}
              </li>
            ))}
          </ol>
        </div>
      </div>
    </Card>
  );
}

function Convert({ lead, catalog, onDone }: { lead: LeadDetail; catalog: Catalog; onDone: () => void }) {
  const { t, can } = useSession();
  const [v, setV] = useState({ lastName: lead.lastName ?? "", dateOfBirth: lead.dateOfBirth ?? "", campusId: lead.campusId ?? catalog.campuses[0]?.id ?? "", groupId: "", startDate: today(), installments: "1" });
  const [error, setError] = useState<string | null>(null);
  const [dups, setDups] = useState<{ studentNumber: string; firstName: string; lastName: string }[] | null>(null);
  const groups = catalog.groups.filter((g) => g.campusId === v.campusId);
  const submit = async (confirmDuplicate: boolean) => {
    setError(null);
    try {
      await api(`/v1/leads/${lead.id}/convert`, { body: {
        lastName: v.lastName || undefined, dateOfBirth: v.dateOfBirth, campusId: v.campusId,
        ...(v.groupId ? { groupId: v.groupId, startDate: v.startDate, installments: Number(v.installments) } : {}), confirmDuplicate,
      } });
      onDone();
    } catch (e) {
      if (e instanceof ApiRequestError && e.code === "possible_duplicate") setDups((e.details as { duplicates: NonNullable<typeof dups> }).duplicates);
      else setError(errMsg(e));
    }
  };
  return (
    <form className="flex flex-col gap-2 rounded-md border border-slate-200 p-3" aria-label={t("adm.convert")} onSubmit={(e) => { e.preventDefault(); void submit(false); }}>
      <h3 className="text-sm font-semibold">{t("adm.convert")}</h3>
      <p className="text-xs text-slate-600">{t("adm.convertHint")}</p>
      <div className="grid grid-cols-2 gap-2">
        <Field label={t("adm.lastName")}><Input required value={v.lastName} onChange={(e) => setV({ ...v, lastName: e.target.value })} /></Field>
        <Field label={t("adm.dob")}><Input required type="date" value={v.dateOfBirth} onChange={(e) => setV({ ...v, dateOfBirth: e.target.value })} /></Field>
        <Field label={t("adm.campus")}><Select value={v.campusId} onChange={(e) => setV({ ...v, campusId: e.target.value, groupId: "" })}>{catalog.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
        {can("enrollments.write") && (
          <Field label={t("adm.group")}><Select value={v.groupId} onChange={(e) => setV({ ...v, groupId: e.target.value })}><option value="">{t("adm.none")}</option>{groups.map((g) => <option key={g.id} value={g.id}>{g.name} ({g.enrolledCount}/{g.capacity})</option>)}</Select></Field>
        )}
        {v.groupId && <>
          <Field label={t("adm.startDate")}><Input type="date" value={v.startDate} onChange={(e) => setV({ ...v, startDate: e.target.value })} /></Field>
          <Field label={t("adm.installments")}><Input type="number" min={1} max={12} value={v.installments} onChange={(e) => setV({ ...v, installments: e.target.value })} /></Field>
        </>}
      </div>
      {error && <ErrorBox message={error} />}
      {dups && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-2 text-sm" role="alert">
          {t("adm.dupStudent")} {dups.map((d) => `${d.studentNumber} ${d.firstName} ${d.lastName}`).join(", ")}
          <Button className="ml-2" variant="secondary" onClick={() => void submit(true)}>{t("adm.createAnyway")}</Button>
        </div>
      )}
      <div><Button type="submit">{t("adm.convert")}</Button></div>
    </form>
  );
}

function Report() {
  const { t } = useSession();
  const [from, setFrom] = useState(thisMonth);
  const [to, setTo] = useState(thisMonth);
  const r = useApi<AdmissionsReport>(`/v1/admissions/report?from=${from}&to=${to}`);
  const pct = (x: number | null) => (x == null ? "—" : `${(x * 100).toFixed(0)}%`);
  const money = (c: number | null) => (c == null ? "—" : <Money cents={c} />);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex gap-2">
        <Input type="month" aria-label={t("excp.from")} value={from} onChange={(e) => setFrom(e.target.value)} />
        <Input type="month" aria-label={t("excp.to")} value={to} onChange={(e) => setTo(e.target.value)} />
      </div>
      {r.loading && !r.data && <Loading />}
      {r.error && <ErrorBox message={r.error} onRetry={r.reload} />}
      {r.data && <>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
          {([["adm.leads", r.data.totals.leads], ["adm.conv", r.data.totals.converted], ["adm.rate", pct(r.data.totals.conversionRate)], ["adm.cost", <Money key="c" cents={r.data.totals.costCents} />], ["adm.avgDays", r.data.avgDaysToEnroll ?? "—"]] as const).map(([k, v]) => (
            <div key={k} className="rounded-lg border border-slate-200 bg-white p-3"><div className="text-xs text-slate-600">{t(k)}</div><div className="text-lg font-semibold">{v}</div></div>
          ))}
        </div>
        <Card title={t("adm.pipelineNow")}>
          <div className="flex flex-wrap gap-2">{LEAD_STAGES.map((s) => <Badge key={s} tone={STAGE_TONE[s]}>{t(`adm.stage.${s}` as MessageKey)}: {r.data!.pipeline[s]}</Badge>)}</div>
        </Card>
        <Card title={`${t("adm.source")} / ${t("adm.campaign")}`}>
          {r.data.rows.length === 0 ? <Empty>{t("adm.empty")}</Empty> : (
            <Table head={[t("adm.source"), t("adm.campaign"), t("adm.leads"), t("adm.conv"), t("adm.lost"), t("adm.rate"), t("adm.cost"), t("adm.cpl"), t("adm.cpe")]}>
              {r.data.rows.map((x) => (
                <tr key={`${x.source}-${x.campaign}`}>
                  <td className="px-2 py-1.5">{t(`adm.source.${x.source}` as MessageKey)}</td>
                  <td className="px-2 py-1.5">{x.campaign ?? "—"}</td>
                  <td className="px-2 py-1.5 tabular-nums">{x.leads}</td>
                  <td className="px-2 py-1.5 tabular-nums">{x.converted}</td>
                  <td className="px-2 py-1.5 tabular-nums">{x.lost}</td>
                  <td className="px-2 py-1.5 tabular-nums">{pct(x.leads ? x.converted / x.leads : null)}</td>
                  <td className="px-2 py-1.5">{money(x.costCents)}</td>
                  <td className="px-2 py-1.5">{money(x.costPerLeadCents)}</td>
                  <td className="px-2 py-1.5">{money(x.costPerEnrollmentCents)}</td>
                </tr>
              ))}
            </Table>
          )}
          <p className="mt-2 text-xs text-slate-600">{t("adm.reportNote")}</p>
        </Card>
      </>}
    </div>
  );
}

function Intake() {
  const { t } = useSession();
  const f = useFormat();
  const s = useApi<{ formKey: string; accounts: { id: string; provider: string; externalId: string; label: string }[] }>("/v1/admissions/intake");
  const [from, setFrom] = useState(thisMonth);
  const costs = useApi<{ id: string; source: string; campaign: string | null; month: string; amountCents: number; note: string; createdBy: string }[]>(`/v1/admissions/costs?from=${from}&to=${thisMonth()}`);
  const [acc, setAcc] = useState({ provider: "facebook", externalId: "", label: "" });
  const [cost, setCost] = useState({ source: "facebook", campaign: "", month: thisMonth(), amount: "", note: "" });
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); s.reload(); costs.reload(); } catch (e) { setError(errMsg(e)); } };
  const link = s.data && typeof window !== "undefined" ? `${window.location.origin}/inquiry?k=${s.data.formKey}` : "";
  return (
    <div className="flex flex-col gap-4">
      {error && <ErrorBox message={error} />}
      <Card title={t("adm.formTitle")} actions={<Button variant="secondary" onClick={() => void run(() => api("/v1/admissions/intake/rotate-key", { body: {} }))}>{t("adm.rotate")}</Button>}>
        <p className="mb-2 text-sm text-slate-700">{t("adm.formHint")}</p>
        {link && <a className="break-all text-sm text-blue-800 underline" href={link} target="_blank" rel="noreferrer">{link}</a>}
        {link && <p className="mt-2 text-sm">{t("app.link.enroll")}: <a className="break-all text-blue-800 underline" href={link.replace("/inquiry?", "/enroll?")} target="_blank" rel="noreferrer">{link.replace("/inquiry?", "/enroll?")}</a></p>}
      </Card>
      <Card title={t("adm.sources")}>
        <p className="mb-2 text-sm text-slate-700">{t("adm.sourcesHint")}</p>
        <Table head={[t("adm.provider"), t("adm.externalId"), t("adm.label"), ""]}>
          {(s.data?.accounts ?? []).map((a) => (
            <tr key={a.id}>
              <td className="px-2 py-1.5">{t(`adm.source.${a.provider}` as MessageKey)}</td>
              <td className="px-2 py-1.5 font-mono text-xs">{a.externalId}</td>
              <td className="px-2 py-1.5">{a.label}</td>
              <td className="px-2 py-1.5 text-right"><Button variant="ghost" onClick={() => void run(() => api(`/v1/admissions/sources/${a.id}`, { method: "DELETE" }))}>{t("adm.remove")}</Button></td>
            </tr>
          ))}
        </Table>
        <form className="mt-2 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void run(async () => { await api("/v1/admissions/sources", { body: acc }); setAcc({ ...acc, externalId: "", label: "" }); }); }}>
          <Field label={t("adm.provider")}><Select value={acc.provider} onChange={(e) => setAcc({ ...acc, provider: e.target.value })}>{["facebook", "instagram", "whatsapp"].map((p) => <option key={p} value={p}>{t(`adm.source.${p}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("adm.externalId")}><Input required value={acc.externalId} onChange={(e) => setAcc({ ...acc, externalId: e.target.value })} /></Field>
          <Field label={t("adm.label")}><Input required value={acc.label} onChange={(e) => setAcc({ ...acc, label: e.target.value })} /></Field>
          <Button type="submit">{t("adm.add")}</Button>
        </form>
      </Card>
      <Card title={t("adm.costs")}>
        <div className="mb-2 flex items-center gap-2 text-sm"><span>{t("excp.from")}</span><Input type="month" aria-label={t("excp.from")} value={from} onChange={(e) => setFrom(e.target.value)} /></div>
        <Table head={[t("adm.month"), t("adm.source"), t("adm.campaign"), t("adm.amount"), t("adm.note"), ""]}>
          {(costs.data ?? []).map((c) => (
            <tr key={c.id}>
              <td className="px-2 py-1.5">{f.month(c.month)}</td>
              <td className="px-2 py-1.5">{t(`adm.source.${c.source}` as MessageKey)}</td>
              <td className="px-2 py-1.5">{c.campaign ?? "—"}</td>
              <td className="px-2 py-1.5"><Money cents={c.amountCents} /></td>
              <td className="px-2 py-1.5">{c.note}</td>
              <td className="px-2 py-1.5 text-xs text-slate-600">{c.createdBy}</td>
            </tr>
          ))}
        </Table>
        <form className="mt-2 grid gap-2 md:grid-cols-6" aria-label={t("adm.costs")} onSubmit={(e) => { e.preventDefault(); void run(async () => {
          await api("/v1/admissions/costs", { body: { source: cost.source, campaign: cost.campaign || undefined, month: cost.month, amountCents: toCents(cost.amount), note: cost.note } });
          setCost({ ...cost, amount: "", note: "" });
        }); }}>
          <Field label={t("adm.source")}><Select value={cost.source} onChange={(e) => setCost({ ...cost, source: e.target.value })}>{LEAD_SOURCES.map((x) => <option key={x} value={x}>{t(`adm.source.${x}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("adm.campaign")}><Input value={cost.campaign} onChange={(e) => setCost({ ...cost, campaign: e.target.value })} /></Field>
          <Field label={t("adm.month")}><Input type="month" value={cost.month} onChange={(e) => setCost({ ...cost, month: e.target.value })} /></Field>
          <Field label={t("adm.amount")} hint={t("adm.negativeHint")}><Input required inputMode="decimal" value={cost.amount} onChange={(e) => setCost({ ...cost, amount: e.target.value })} placeholder="120,00" /></Field>
          <Field label={t("adm.note")}><Input required value={cost.note} onChange={(e) => setCost({ ...cost, note: e.target.value })} /></Field>
          <div className="flex items-end"><Button type="submit">{t("adm.add")}</Button></div>
        </form>
      </Card>
    </div>
  );
}
