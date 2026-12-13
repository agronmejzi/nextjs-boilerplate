"use client";

import { useState, type FormEvent } from "react";
import { parseMoneyToCents, type MessageKey, type ProposalView, type WaitlistRow } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";

interface Options { programs: { id: string; name: string }[]; campuses: { id: string; name: string; rooms: number; smallestRoom: number }[] }
type Slot = { weekday: number; start: string; end: string };
const WD = { sq: ["E hën", "E mar", "E mër", "E enj", "E pre", "E sht", "E diel"], en: ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"] };

/** Requirement 37: waitlist, cohort proposals, staff review and approval. */
export default function GroupFormationPage() {
  const { t } = useSession();
  const opts = useApi<Options>("/v1/group-formation/options");
  const [programId, setProgramId] = useState("");
  const pid = programId || opts.data?.programs[0]?.id || "";
  const list = useApi<WaitlistRow[]>(pid ? `/v1/waitlist?programId=${pid}` : null);
  const proposals = useApi<{ id: string; status: string; programName: string; createdAt: string; createdBy: string; sizes: number[] | null; waitlisted: number }[]>("/v1/cohort-proposals");
  const [openId, setOpenId] = useState<string | null>(null);
  const o = opts.data;
  const reload = () => { list.reload(); proposals.reload(); };
  return (
    <div className="flex flex-col gap-4">
      <PageTitle sub={t("gf.sub")}>{t("gf.title")}</PageTitle>
      {opts.error && <ErrorBox message={opts.error} />}
      {!o ? <Loading /> : <>
        <Field label={t("gf.program")}>
          <Select value={pid} onChange={(e) => { setProgramId(e.target.value); setOpenId(null); }}>
            {o.programs.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </Select>
        </Field>
        <Propose o={o} programId={pid} waiting={(list.data ?? []).filter((w) => w.status === "waiting").length} onCreated={(id) => { setOpenId(id); reload(); }} />
        {proposals.data && proposals.data.length > 0 && (
          <Card title={t("gf.proposals")}>
            <ul className="flex flex-col gap-1 text-sm">
              {proposals.data.map((x) => (
                <li key={x.id}><button className="hover:underline" onClick={() => setOpenId(x.id)}>
                  <span className="font-medium">{x.programName}</span> · {(x.sizes ?? []).join(" / ")} · {x.waitlisted} {t("gf.onWaitlist")} · {x.createdBy} ·{" "}
                  <Badge tone={x.status === "approved" ? "green" : x.status === "draft" ? "blue" : "slate"}>{t(`gf.status.${x.status}` as MessageKey)}</Badge>
                </button></li>
              ))}
            </ul>
          </Card>
        )}
        {openId && <Proposal key={openId} id={openId} onChanged={reload} />}
        <Waitlist o={o} programId={pid} rows={list.data} loading={list.loading} onChanged={reload} />
      </>}
    </div>
  );
}

function Propose({ o, programId, waiting, onCreated }: { o: Options; programId: string; waiting: number; onCreated: (id: string) => void }) {
  const { t, locale } = useSession();
  const wd = locale === "en" ? WD.en : WD.sq;
  const campus = o.campuses[0];
  const [v, setV] = useState({ capacity: campus?.smallestRoom || 16, maxCohorts: campus?.rooms || 3, minSize: 6, ageBands: false, startDate: "", namePrefix: "", fee: "300,00" });
  const [slots, setSlots] = useState<Slot[]>([{ weekday: 1, start: "17:00", end: "19:00" }, { weekday: 6, start: "10:00", end: "12:00" }]);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      const r = await api<{ id: string }>("/v1/cohort-proposals", { body: {
        programId, capacity: v.capacity, maxCohorts: v.maxCohorts, minSize: v.minSize, ageBands: v.ageBands, slots,
        startDate: v.startDate, namePrefix: v.namePrefix, feeCents: parseMoneyToCents(v.fee),
      } });
      onCreated(r.id);
    } catch (err) { setError((err as Error).message); }
  };
  return (
    <Card title={t("gf.propose")}>
      <form onSubmit={submit} aria-label={t("gf.propose")} className="flex flex-col gap-3">
        <p className="text-sm text-slate-700">{waiting} {t("gf.waitingNow")}</p>
        <div className="grid gap-2 md:grid-cols-4">
          <Field label={t("gf.capacity")}><Input type="number" min={1} value={v.capacity} onChange={(e) => setV({ ...v, capacity: Number(e.target.value) })} /></Field>
          <Field label={t("gf.maxCohorts")}><Input type="number" min={1} value={v.maxCohorts} onChange={(e) => setV({ ...v, maxCohorts: Number(e.target.value) })} /></Field>
          <Field label={t("gf.minSize")}><Input type="number" min={1} value={v.minSize} onChange={(e) => setV({ ...v, minSize: Number(e.target.value) })} /></Field>
          <label className="flex items-end gap-2 pb-2 text-sm"><input type="checkbox" checked={v.ageBands} onChange={(e) => setV({ ...v, ageBands: e.target.checked })} />{t("gf.ageBands")}</label>
          <Field label={t("gf.startDate")}><Input required type="date" value={v.startDate} onChange={(e) => setV({ ...v, startDate: e.target.value })} /></Field>
          <Field label={t("gf.namePrefix")}><Input required value={v.namePrefix} onChange={(e) => setV({ ...v, namePrefix: e.target.value })} /></Field>
          <Field label={t("gf.fee")}><Input required value={v.fee} onChange={(e) => setV({ ...v, fee: e.target.value })} /></Field>
        </div>
        <fieldset className="flex flex-col gap-2 text-sm">
          <legend className="mb-1 font-semibold">{t("gf.slots")}</legend>
          {slots.map((s, i) => (
            <div key={i} className="flex flex-wrap items-center gap-2">
              <Select aria-label={`${t("gf.slot")} ${i + 1}`} value={s.weekday} onChange={(e) => setSlots(slots.map((x, j) => j === i ? { ...x, weekday: Number(e.target.value) } : x))}>
                {wd.map((d, k) => <option key={k} value={k + 1}>{d}</option>)}
              </Select>
              <Input type="time" aria-label={`${t("gf.slot")} ${i + 1} ${t("gf.from")}`} value={s.start} onChange={(e) => setSlots(slots.map((x, j) => j === i ? { ...x, start: e.target.value } : x))} />
              <Input type="time" aria-label={`${t("gf.slot")} ${i + 1} ${t("gf.to")}`} value={s.end} onChange={(e) => setSlots(slots.map((x, j) => j === i ? { ...x, end: e.target.value } : x))} />
              <Button type="button" variant="ghost" onClick={() => setSlots(slots.filter((_, j) => j !== i))}>{t("gf.remove")}</Button>
            </div>
          ))}
          <div><Button type="button" variant="secondary" onClick={() => setSlots([...slots, { weekday: 3, start: "17:00", end: "19:00" }])}>{t("gf.addSlot")}</Button></div>
        </fieldset>
        {error && <ErrorBox message={error} />}
        <div><Button type="submit" disabled={!programId || !waiting}>{t("gf.propose")}</Button></div>
      </form>
    </Card>
  );
}

function availabilityText(a: { weekday: number; from: string; to: string }[], wd: string[], any: string) {
  return a.length ? a.map((w) => `${wd[w.weekday - 1]} ${w.from}–${w.to}`).join(", ") : any;
}

function Proposal({ id, onChanged }: { id: string; onChanged: () => void }) {
  const { t, locale, can } = useSession();
  const f = useFormat();
  const wd = locale === "en" ? WD.en : WD.sq;
  const d = useApi<ProposalView>(`/v1/cohort-proposals/${id}`);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setError(null); try { await fn(); d.reload(); onChanged(); } catch (e) { setError((e as Error).message); } };
  const x = d.data;
  if (!x) return d.error ? <ErrorBox message={d.error} /> : <Loading />;
  const unmet = new Map(x.unmet.map((u) => [u.applicantId, u.kinds]));
  const draft = x.status === "draft";
  const move = (applicantId: string, value: string) => run(() => api(`/v1/cohort-proposals/${id}/move`, { body: { applicantId, cohort: value === "w" ? null : Number(value) } }));
  const target = (applicantId: string, current: string) => (
    <Select aria-label={`${t("gf.moveTo")} ${x.applicants[applicantId]?.name}`} className="text-xs" value={current} onChange={(e) => void move(applicantId, e.target.value)}>
      {x.cohorts.map((c, i) => <option key={i} value={String(i)}>{c.name}</option>)}
      <option value="w">{t("gf.waitlist")}</option>
    </Select>
  );
  return (
    <Card title={`${x.programName} · ${f.date(x.params.startDate)}`} actions={<Badge tone={x.status === "approved" ? "green" : draft ? "blue" : "slate"}>{t(`gf.status.${x.status}` as MessageKey)}</Badge>}>
      {error && <div className="mb-2"><ErrorBox message={error} /></div>}
      <p className="mb-3 text-sm text-slate-700">{t("gf.reviewNote")}</p>
      <div className="grid gap-3 md:grid-cols-3">
        {x.cohorts.map((c, i) => (
          <section key={i} aria-label={c.name} className="rounded-md border border-slate-200 bg-slate-50 p-3">
            <h3 className="font-semibold">{c.name}</h3>
            <div className="mb-2 text-xs text-slate-700">
              {c.campusName}{c.level ? ` · ${t(`gf.level.${c.level}` as MessageKey)}` : ""}{c.ageBand ? ` · ${t(`gf.band.${c.ageBand}` as MessageKey)}` : ""}
              {c.slot ? ` · ${wd[c.slot.weekday - 1]} ${c.slot.start}–${c.slot.end}` : ""}
            </div>
            <div className="mb-2 text-sm font-medium" role="status">{c.members.length} / {c.capacity}</div>
            <ul className="flex flex-col gap-1 text-sm">
              {c.members.map((m) => (
                <li key={m} className="flex items-center justify-between gap-2">
                  <span>
                    {x.applicants[m]?.name}
                    {unmet.get(m)?.map((k) => <Badge key={k} tone="amber">{t(`gf.unmet.${k}` as MessageKey)}</Badge>)}
                  </span>
                  {draft && target(m, String(i))}
                </li>
              ))}
            </ul>
            {c.groupId && <p className="mt-2 text-xs text-green-800">{t("gf.groupCreated")}</p>}
          </section>
        ))}
      </div>
      {x.unmet.length > 0 && (
        <div className="mt-3 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm" role="alert" aria-label={t("gf.unmetTitle")}>
          <div className="font-semibold">{t("gf.unmetTitle")}</div>
          <ul className="list-disc pl-5">
            {x.unmet.map((u) => <li key={u.applicantId}>{x.applicants[u.applicantId]?.name}: {u.kinds.map((k) => t(`gf.unmet.${k}` as MessageKey)).join(", ")} ({availabilityText(x.applicants[u.applicantId]?.availability ?? [], wd, t("gf.anyTime"))})</li>)}
          </ul>
        </div>
      )}
      <div className="mt-3 text-sm" aria-label={t("gf.waitlisted")}>
        <div className="font-semibold">{t("gf.waitlisted")} ({x.waitlisted.length})</div>
        {x.waitlisted.length === 0 ? <p className="text-slate-600">{t("gf.none")}</p> : (
          <ul className="flex flex-col gap-1">
            {x.waitlisted.map((w) => (
              <li key={w.applicantId} className="flex items-center gap-2">
                <span>{x.applicants[w.applicantId]?.name} · {t(`gf.reason.${w.reason}` as MessageKey)}</span>
                {draft && target(w.applicantId, "w")}
              </li>
            ))}
          </ul>
        )}
      </div>
      {draft && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {can("groups.write")
            ? <Button onClick={() => void run(async () => { const r = await api<{ groupIds: string[]; enrolled: number }>(`/v1/cohort-proposals/${id}/approve`, { body: {} }); setDone(`${r.groupIds.length} ${t("gf.groupsMade")}, ${r.enrolled} ${t("gf.enrolled")}`); })}>{t("gf.approve")}</Button>
            : <p className="text-sm text-slate-700">{t("gf.needsAdmin")}</p>}
          <Button variant="ghost" onClick={() => void run(() => api(`/v1/cohort-proposals/${id}/discard`, { body: {} }))}>{t("gf.discard")}</Button>
        </div>
      )}
      {done && <p role="status" className="mt-2 text-sm text-green-800">{done}. {t("gf.nextGenerator")}</p>}
      {x.reviewedBy && <p className="mt-2 text-xs text-slate-600">{t("gf.reviewedBy")}: {x.reviewedBy}</p>}
    </Card>
  );
}

function Waitlist({ o, programId, rows, loading, onChanged }: { o: Options; programId: string; rows: WaitlistRow[] | null; loading: boolean; onChanged: () => void }) {
  const { t, locale } = useSession();
  const wd = locale === "en" ? WD.en : WD.sq;
  const empty = { firstName: "", lastName: "", dateOfBirth: "", campusId: o.campuses[0]?.id ?? "", level: "beginner", days: [] as number[], from: "", to: "", email: "", phone: "" };
  const [v, setV] = useState(empty);
  const [error, setError] = useState<string | null>(null);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setError(null);
    try {
      await api("/v1/waitlist", { body: {
        programId, campusId: v.campusId || null, level: v.level || null, firstName: v.firstName, lastName: v.lastName,
        dateOfBirth: v.dateOfBirth || null, email: v.email || null, phone: v.phone || null,
        availability: v.from && v.to ? v.days.map((d) => ({ weekday: d, from: v.from, to: v.to })) : [],
      } });
      setV(empty); onChanged();
    } catch (err) { setError((err as Error).message); }
  };
  const withdraw = async (id: string) => { setError(null); try { await api(`/v1/waitlist/${id}`, { method: "PATCH", body: { status: "withdrawn" } }); onChanged(); } catch (err) { setError((err as Error).message); } };
  return (
    <Card title={t("gf.waitlist")}>
      <form onSubmit={submit} aria-label={t("gf.addApplicant")} className="mb-4 flex flex-col gap-2 rounded-md border border-slate-200 p-3">
        <div className="text-sm font-semibold">{t("gf.addApplicant")}</div>
        <div className="grid gap-2 md:grid-cols-4">
          <Field label={t("gf.firstName")}><Input required value={v.firstName} onChange={(e) => setV({ ...v, firstName: e.target.value })} /></Field>
          <Field label={t("gf.lastName")}><Input required value={v.lastName} onChange={(e) => setV({ ...v, lastName: e.target.value })} /></Field>
          <Field label={t("gf.dob")}><Input type="date" value={v.dateOfBirth} onChange={(e) => setV({ ...v, dateOfBirth: e.target.value })} /></Field>
          <Field label={t("gf.campus")}><Select value={v.campusId} onChange={(e) => setV({ ...v, campusId: e.target.value })}><option value="">{t("gf.anyCampus")}</option>{o.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</Select></Field>
          <Field label={t("gf.levelLabel")}><Select value={v.level} onChange={(e) => setV({ ...v, level: e.target.value })}>{(["beginner", "intermediate", "advanced"] as const).map((l) => <option key={l} value={l}>{t(`gf.level.${l}` as MessageKey)}</option>)}</Select></Field>
          <Field label={t("gf.email")}><Input type="email" value={v.email} onChange={(e) => setV({ ...v, email: e.target.value })} /></Field>
          <Field label={t("gf.phone")}><Input value={v.phone} onChange={(e) => setV({ ...v, phone: e.target.value })} /></Field>
        </div>
        <fieldset className="flex flex-wrap items-center gap-2 text-sm">
          <legend className="mb-1">{t("gf.availability")}</legend>
          {wd.map((d, k) => (
            <label key={k} className="flex items-center gap-1"><input type="checkbox" checked={v.days.includes(k + 1)} onChange={(e) => setV({ ...v, days: e.target.checked ? [...v.days, k + 1] : v.days.filter((x) => x !== k + 1) })} />{d}</label>
          ))}
          <Input type="time" aria-label={t("gf.from")} value={v.from} onChange={(e) => setV({ ...v, from: e.target.value })} />
          <Input type="time" aria-label={t("gf.to")} value={v.to} onChange={(e) => setV({ ...v, to: e.target.value })} />
        </fieldset>
        {error && <ErrorBox message={error} />}
        <div><Button type="submit" disabled={!programId}>{t("gf.add")}</Button></div>
      </form>
      {loading && !rows ? <Loading /> : !rows?.length ? <Empty>{t("gf.none")}</Empty> : (
        <Table head={[t("gf.name"), t("gf.age"), t("gf.campus"), t("gf.levelLabel"), t("gf.availability"), t("gf.statusLabel"), ""]}>
          {rows.map((r) => (
            <tr key={r.id}>
              <td className="px-2 py-1.5">{r.firstName} {r.lastName}{r.studentId ? <Badge tone="blue">{t("gf.student")}</Badge> : null}</td>
              <td className="px-2 py-1.5">{r.age ?? "—"}</td>
              <td className="px-2 py-1.5">{r.campusName ?? t("gf.anyCampus")}</td>
              <td className="px-2 py-1.5">{r.level ? t(`gf.level.${r.level}` as MessageKey) : "—"}</td>
              <td className="px-2 py-1.5 text-xs">{availabilityText(r.availability, wd, t("gf.anyTime"))}</td>
              <td className="px-2 py-1.5"><Badge tone={r.status === "placed" ? "green" : r.status === "waiting" ? "blue" : "slate"}>{t(`gf.entry.${r.status}` as MessageKey)}</Badge></td>
              <td className="px-2 py-1.5">{(r.status === "waiting") && <Button variant="ghost" onClick={() => void withdraw(r.id)}>{t("gf.withdraw")}</Button>}</td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}
