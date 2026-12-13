"use client";

import { useState } from "react";
import type { LeaveBalance, MessageKey } from "@edu/shared";
import { STAFF_RECORD_KINDS } from "@edu/shared";
import { api, download } from "@/lib/api";
import { toBase64 } from "@/components/records";
import { useApi, useSession } from "@/lib/session";
import { ShiftSettingsCard } from "@/components/shift";
import { Badge, Button, Card, Empty, ErrorBox, Field, Input, Loading, PageTitle, Select, Table, useFormat } from "@/components/ui";

interface StaffRow { userId: string; fullName: string; role: string; staffType: string | null; department: string | null; jobTitle: string | null; managerName: string | null; contractEnd: string | null; probationEnd: string | null; teacherId: string | null; onLeaveToday: boolean }
interface StaffDetail {
  userId: string; fullName: string; teacherId: string | null; staffType: string; department: string | null; jobTitle: string | null; managerUserId: string | null; managerName: string | null;
  employmentStart: string | null; contractType: string | null; contractEnd: string | null; probationEnd: string | null; workSchedule: Record<string, number>; dayMinutes: number;
  tracksShifts: boolean; shiftTimes: Record<string, { start: string; end: string }>; lateGraceMinutes: number;
  records: { id: string; kind: string; title: string; details: string; effectiveOn: string | null; validUntil: string | null; createdBy: string; createdAt: string; files: { id: string; fileName: string }[] }[];
  qualifications: { id: string; name: string }[];
}
interface LeaveType { id: string; code: string; nameSq: string; nameEn: string; tracked: boolean }

export default function StaffPage() {
  const { t } = useSession();
  const fmt = useFormat();
  const staff = useApi<StaffRow[]>("/v1/staff");
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div>
      <PageTitle sub={t("staff.sub")}>{t("staff.title")}</PageTitle>
      <Card>
        {staff.loading && !staff.data && <Loading />}
        {staff.error && <ErrorBox message={staff.error} onRetry={staff.reload} />}
        {staff.data && staff.data.length === 0 && <Empty />}
        {staff.data && staff.data.length > 0 && (
          <Table head={[t("staff.name"), t("staff.type"), t("staff.department"), t("staff.manager"), t("staff.contractEnd"), t("common.status"), ""]}>
            {staff.data.map((s) => (
              <tr key={s.userId}>
                <td className="px-2 py-2 font-semibold">{s.fullName}<div className="text-xs font-normal text-slate-600">{s.jobTitle}</div></td>
                <td className="px-2 py-2">{s.staffType ? t(`staff.type.${s.staffType}` as MessageKey) : "—"}</td>
                <td className="px-2 py-2">{s.department ?? "—"}</td>
                <td className="px-2 py-2">{s.managerName ?? "—"}</td>
                <td className="px-2 py-2">{s.contractEnd ? fmt.date(s.contractEnd) : "—"}</td>
                <td className="px-2 py-2">{s.onLeaveToday ? <Badge tone="amber">{t("staff.onLeave")}</Badge> : <Badge tone="green">{t("staff.working")}</Badge>}</td>
                <td className="px-2 py-2"><Button variant="ghost" aria-expanded={open === s.userId} onClick={() => setOpen(open === s.userId ? null : s.userId)}>{open === s.userId ? t("payroll.hide") : t("payroll.details")}</Button></td>
              </tr>
            ))}
          </Table>
        )}
      </Card>
      {open && staff.data && <Detail key={open} userId={open} staff={staff.data} onChange={staff.reload} />}
    </div>
  );
}

function Detail({ userId, staff, onChange }: { userId: string; staff: StaffRow[]; onChange: () => void }) {
  const { t, can, locale } = useSession();
  const fmt = useFormat();
  const d = useApi<StaffDetail>(`/v1/staff/${userId}`);
  const year = new Date().getFullYear();
  const balances = useApi<LeaveBalance[]>(`/v1/staff/${userId}/leave-balances?year=${year}`);
  const types = useApi<LeaveType[]>("/v1/leave-types");
  const manage = can("hr.manage");
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  // profile form
  const [dept, setDept] = useState<string | null>(null);
  const [title, setTitle] = useState<string | null>(null);
  const [manager, setManager] = useState<string | null>(null);
  const [contractEnd, setContractEnd] = useState<string | null>(null);
  const [dayHours, setDayHours] = useState<string | null>(null);
  // record form
  const [kind, setKind] = useState("credential");
  const [rTitle, setRTitle] = useState("");
  const [validUntil, setValidUntil] = useState("");
  // ledger form
  const [typeId, setTypeId] = useState("");
  const [lKind, setLKind] = useState("entitlement");
  const [days, setDays] = useState("");
  const [note, setNote] = useState("");
  const run = async (fn: () => Promise<unknown>) => {
    setError(null); setSaved(false);
    try { await fn(); setSaved(true); d.reload(); balances.reload(); onChange(); } catch (e) { setError((e as Error).message); }
  };
  if (!d.data) return <div className="mt-4">{d.loading && <Loading />}{d.error && <ErrorBox message={d.error} onRetry={d.reload} />}</div>;
  const x = d.data;
  const hours = (m: number) => fmt.hours(m);
  return (
    <div className="mt-4 grid gap-4 lg:grid-cols-2">
      <Card title={`${x.fullName} · ${t(`staff.type.${x.staffType}` as MessageKey)}`}>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-1 text-sm">
          <dt className="text-slate-600">{t("staff.department")}</dt><dd>{x.department ?? "—"}</dd>
          <dt className="text-slate-600">{t("staff.jobTitle")}</dt><dd>{x.jobTitle ?? "—"}</dd>
          <dt className="text-slate-600">{t("staff.manager")}</dt><dd>{x.managerName ?? "—"}</dd>
          <dt className="text-slate-600">{t("staff.start")}</dt><dd>{x.employmentStart ? fmt.date(x.employmentStart) : "—"}</dd>
          <dt className="text-slate-600">{t("staff.contract")}</dt><dd>{x.contractType ? t(`staff.contract.${x.contractType}` as MessageKey) : "—"}{x.contractEnd && ` · ${fmt.date(x.contractEnd)}`}</dd>
          <dt className="text-slate-600">{t("staff.schedule")}</dt>
          <dd>{Object.entries(x.workSchedule).filter(([, m]) => m > 0).map(([d2, m]) => `${t(`staff.wd.${d2}` as MessageKey)} ${hours(m)}h`).join(", ")}</dd>
          {x.qualifications.length > 0 && <><dt className="text-slate-600">{t("staff.qualifications")}</dt><dd>{x.qualifications.map((q) => q.name).join(", ")}</dd></>}
        </dl>
        {manage && (
          <div className="mt-3 grid gap-2 border-t border-slate-200 pt-3 sm:grid-cols-2">
            <Field label={t("staff.department")}><Input value={dept ?? x.department ?? ""} onChange={(e) => setDept(e.target.value)} /></Field>
            <Field label={t("staff.jobTitle")}><Input value={title ?? x.jobTitle ?? ""} onChange={(e) => setTitle(e.target.value)} /></Field>
            <Field label={t("staff.manager")}>
              <Select value={manager ?? x.managerUserId ?? ""} onChange={(e) => setManager(e.target.value)}>
                <option value="">—</option>
                {staff.filter((s) => s.userId !== userId).map((s) => <option key={s.userId} value={s.userId}>{s.fullName}</option>)}
              </Select>
            </Field>
            <Field label={t("staff.contractEnd")}><Input type="date" value={contractEnd ?? x.contractEnd ?? ""} onChange={(e) => setContractEnd(e.target.value)} /></Field>
            <Field label={t("staff.dayHours")} hint={t("staff.dayHoursHint")}><Input inputMode="decimal" value={dayHours ?? String(x.dayMinutes / 60)} onChange={(e) => setDayHours(e.target.value)} /></Field>
            <div className="self-end">
              <Button onClick={() => void run(() => {
                const dm = dayHours != null ? Math.round(Number(dayHours.replace(",", ".")) * 60) : undefined;
                return api(`/v1/staff/${userId}/profile`, { body: {
                  staffType: x.staffType,
                  ...(dept != null ? { department: dept } : {}), ...(title != null ? { jobTitle: title } : {}),
                  ...(manager != null ? { managerUserId: manager || null } : {}), ...(contractEnd != null ? { contractEnd: contractEnd || null } : {}),
                  ...(dm ? { dayMinutes: dm, workSchedule: Object.fromEntries(["1", "2", "3", "4", "5"].map((k) => [k, dm])) } : {}),
                } });
              })}>{t("staff.save")}</Button>
            </div>
          </div>
        )}
        {saved && <p role="status" className="mt-2 text-sm text-green-800">{t("payroll.saved")}</p>}
        {error && <ErrorBox message={error} />}
      </Card>
      {manage && <ShiftSettingsCard userId={userId} tracks={x.tracksShifts} times={x.shiftTimes} grace={x.lateGraceMinutes} onSaved={() => d.reload()} />}
      <Card title={t("staff.records")}>
        {x.records.length === 0 ? <Empty /> : (
          <ul className="divide-y divide-slate-200 text-sm">
            {x.records.map((r) => (
              <li key={r.id} className="py-2">
                <Badge tone={r.kind === "disciplinary" ? "red" : "slate"}>{t(`staff.kind.${r.kind}` as MessageKey)}</Badge> <span className="font-semibold">{r.title}</span>
                {r.validUntil && <span className="text-slate-600"> · {t("staff.validUntil")} {fmt.date(r.validUntil)}</span>}
                {r.details && <p className="text-slate-700">{r.details}</p>}
                <div className="mt-1 flex flex-wrap items-center gap-2">
                  {r.files.map((f) => <Button key={f.id} variant="ghost" onClick={() => void download(`/v1/staff-record-files/${f.id}`, f.fileName).catch((e) => setError((e as Error).message))}>📎 {f.fileName}</Button>)}
                  {manage && (
                    <label className="text-xs text-blue-800 underline">
                      {t("staff.attach")}
                      <input type="file" className="sr-only" accept="application/pdf,image/jpeg,image/png" onChange={(e) => {
                        const file = e.target.files?.[0];
                        if (!file) return;
                        void run(async () => api(`/v1/staff-records/${r.id}/files`, { body: { filename: file.name, contentType: file.type, dataBase64: await toBase64(file) } }));
                      }} />
                    </label>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
        {manage && (
          <div className="mt-3 grid gap-2 border-t border-slate-200 pt-3 sm:grid-cols-3">
            <Field label={t("staff.kind")}>
              <Select value={kind} onChange={(e) => setKind(e.target.value)}>
                {STAFF_RECORD_KINDS.filter((k) => k !== "disciplinary" || can("hr.restricted")).map((k) => <option key={k} value={k}>{t(`staff.kind.${k}` as MessageKey)}</option>)}
              </Select>
            </Field>
            <Field label={t("staff.recordTitle")}><Input value={rTitle} onChange={(e) => setRTitle(e.target.value)} /></Field>
            <Field label={t("staff.validUntil")}><Input type="date" value={validUntil} onChange={(e) => setValidUntil(e.target.value)} /></Field>
            <div><Button disabled={!rTitle} onClick={() => void run(() => api(`/v1/staff/${userId}/records`, { body: { kind, title: rTitle, validUntil: validUntil || undefined } }).then(() => setRTitle("")))}>{t("staff.addRecord")}</Button></div>
          </div>
        )}
      </Card>
      <Card title={`${t("leave.balances")} ${year}`}>
        {balances.data && balances.data.length === 0 && <Empty />}
        {balances.data && balances.data.length > 0 && (
          <Table head={[t("leave.type"), t("leave.entitlement"), t("leave.used"), t("leave.pending"), t("leave.available")]}>
            {balances.data.map((b) => (
              <tr key={b.leaveTypeId}>
                <td className="px-2 py-1">{b.name}</td>
                <td className="px-2 py-1 tabular-nums">{b.tracked ? `${fmt.hours(b.entitlementMinutes + b.carryoverMinutes + b.adjustmentMinutes)} h` : "—"}</td>
                <td className="px-2 py-1 tabular-nums">{fmt.hours(b.usedMinutes)} h</td>
                <td className="px-2 py-1 tabular-nums">{fmt.hours(b.pendingMinutes)} h</td>
                <td className="px-2 py-1 font-semibold tabular-nums">{b.tracked ? `${fmt.hours(b.availableMinutes)} h · ${String(Math.round(b.availableMinutes / b.dayMinutes * 100) / 100).replace(".", ",")} ${t("leave.daysShort")}` : "—"}</td>
              </tr>
            ))}
          </Table>
        )}
        {manage && (
          <div className="mt-3 grid gap-2 border-t border-slate-200 pt-3 sm:grid-cols-2">
            <Field label={t("leave.type")}>
              <Select value={typeId} onChange={(e) => setTypeId(e.target.value)}>
                <option value="">—</option>
                {types.data?.filter((ty) => ty.tracked).map((ty) => <option key={ty.id} value={ty.id}>{locale === "en" ? ty.nameEn : ty.nameSq}</option>)}
              </Select>
            </Field>
            <Field label={t("staff.ledgerKind")}>
              <Select value={lKind} onChange={(e) => setLKind(e.target.value)}>
                {["entitlement", "carryover", "adjustment", "expiry"].map((k) => <option key={k} value={k}>{t(`staff.ledger.${k}` as MessageKey)}</option>)}
              </Select>
            </Field>
            <Field label={t("staff.days")}><Input inputMode="decimal" value={days} onChange={(e) => setDays(e.target.value)} /></Field>
            <Field label={t("leave.note")}><Input value={note} onChange={(e) => setNote(e.target.value)} /></Field>
            <div><Button disabled={!typeId || !days || note.length < 3} onClick={() => void run(() => api("/v1/leave-ledger", { body: { userId, leaveTypeId: typeId, year, kind: lKind, days: Number(days.replace(",", ".")), note } }).then(() => { setDays(""); setNote(""); }))}>{t("staff.post")}</Button></div>
          </div>
        )}
      </Card>
    </div>
  );
}
