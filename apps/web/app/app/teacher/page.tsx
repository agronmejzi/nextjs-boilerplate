"use client";

import { useEffect, useRef, useState } from "react";
import type { MessageKey, Occurrence, RosterEntry, TeachingSessionView } from "@edu/shared";
import { api, ApiRequestError, newKey } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Input, Loading, PageTitle, Select, useFormat } from "@/components/ui";
import { SubstitutionOffers } from "@/components/substitution-offers";

export default function TeacherToday() {
  const { t } = useSession();
  const [date, setDate] = useState(() => new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date()));
  const list = useApi<Occurrence[]>(`/v1/teacher/today?date=${date}`);
  return (
    <div>
      <PageTitle>{t("teacher.today")}</PageTitle>
      <SubstitutionOffers />
      <div className="mb-4"><Input type="date" value={date} onChange={(e) => setDate(e.target.value)} aria-label={t("common.date")} /></div>
      {list.loading && !list.data && <Loading />}
      {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
      {list.data && list.data.length === 0 && <Card><Empty>{t("teacher.noClasses")}</Empty></Card>}
      <div className="flex flex-col gap-4">
        {list.data?.map((o) => <ClassCard key={o.id} occurrence={o} onChange={list.reload} />)}
      </div>
    </div>
  );
}

function ClassCard({ occurrence, onChange }: { occurrence: Occurrence; onChange: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const [teaching, setTeaching] = useState<TeachingSessionView | null>(occurrence.teaching);
  const [error, setError] = useState<string | null>(null);
  const [needReason, setNeedReason] = useState(false);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  // One idempotency key per intended action, reused if the user retries after a network error.
  const pendingKey = useRef<{ action: string; key: string } | null>(null);
  const state = teaching?.state ?? "not_started";

  async function act(action: "start" | "pause" | "resume" | "end") {
    setBusy(true); setError(null);
    if (pendingKey.current?.action !== action) pendingKey.current = { action, key: newKey() };
    try {
      const r = await api<{ teaching: TeachingSessionView }>(`/v1/occurrences/${occurrence.id}/session-actions`, {
        body: { action, idempotencyKey: pendingKey.current.key, manualExceptionReason: needReason && reason ? reason : undefined },
      });
      setTeaching(r.teaching); pendingKey.current = null; setNeedReason(false); setReason("");
      if (action === "end") onChange();
    } catch (e) {
      if (e instanceof ApiRequestError && e.code === "outside_start_window") setNeedReason(true);
      if (e instanceof ApiRequestError && e.status !== 0) pendingKey.current = null;
      setError((e as Error).message);
    } finally { setBusy(false); }
  }

  const tone = { not_started: "slate", in_progress: "green", paused: "amber", ended: "blue" } as const;
  return (
    <Card
      title={<span>{occurrence.groupName} <span className="font-normal text-slate-600">· {occurrence.roomName}</span></span>}
      actions={<Badge tone={tone[state]}>{t(`state.${state}` as MessageKey)}</Badge>}
    >
      <p className="mb-3 text-sm text-slate-700 tabular-nums">{fmt.time(occurrence.startsAt, occurrence.timezone)}–{fmt.time(occurrence.endsAt, occurrence.timezone)} · {t("schedule.break")}: {occurrence.plannedBreakMinutes}</p>
      <div className="flex flex-wrap gap-2">
        {state === "not_started" && <Button className="px-6 py-3 text-base" disabled={busy} onClick={() => void act("start")}>{t("teacher.start")}</Button>}
        {state === "in_progress" && <Button variant="secondary" disabled={busy} onClick={() => void act("pause")}>{t("teacher.pause")}</Button>}
        {state === "paused" && <Button disabled={busy} onClick={() => void act("resume")}>{t("teacher.resume")}</Button>}
        {(state === "in_progress" || state === "paused") && <Button variant="danger" disabled={busy} onClick={() => void act("end")}>{t("teacher.end")}</Button>}
      </div>
      {needReason && (
        <div className="mt-3 flex flex-col gap-2">
          <Input aria-label={t("teacher.manualReason")} placeholder={t("teacher.manualReason")} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      )}
      {error && <div className="mt-3"><ErrorBox message={error} /></div>}
      {teaching && (
        <div className="mt-3 text-sm text-slate-700">
          <ol className="flex flex-wrap gap-x-4 gap-y-1">
            {teaching.events.map((e, i) => <li key={i}><span className="font-medium">{e.type}</span> {fmt.time(e.at, occurrence.timezone)}</li>)}
          </ol>
          {teaching.state === "ended" && (
            <p className="mt-2">{t("teacher.payable")}: <strong>{teaching.payableMinutes}</strong> · {t("teacher.paused")}: {Math.floor(teaching.pausedSeconds / 60)} min
              {teaching.exceptions.length > 0 && <> · {teaching.exceptions.map((x) => <Badge key={x} tone="amber">{t(`exc.${x}` as MessageKey)}</Badge>)}</>}
            </p>
          )}
        </div>
      )}
      <Attendance occurrenceId={occurrence.id} started={!!teaching} />
    </Card>
  );
}

function Attendance({ occurrenceId, started }: { occurrenceId: string; started: boolean }) {
  const { t } = useSession();
  const roster = useApi<RosterEntry[]>(`/v1/occurrences/${occurrenceId}/roster`);
  const [marks, setMarks] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    if (roster.data) setMarks(Object.fromEntries(roster.data.map((r) => [r.studentId, r.attendance ?? "present"])));
  }, [roster.data]);
  async function confirm() {
    setError(null);
    try {
      await api(`/v1/occurrences/${occurrenceId}/attendance`, { body: { records: Object.entries(marks).map(([studentId, status]) => ({ studentId, status })) } });
      roster.reload();
    } catch (e) { setError((e as Error).message); }
  }
  return (
    <div className="mt-4 border-t border-slate-200 pt-3">
      <h3 className="mb-2 text-sm font-semibold">{t("teacher.attendance")}</h3>
      {!started && <p className="mb-2 text-xs text-slate-600">{t("teacher.startFirst")}</p>}
      {roster.loading && !roster.data && <Loading />}
      {roster.error && <ErrorBox message={roster.error} onRetry={roster.reload} />}
      {roster.data && roster.data.length === 0 && <Empty />}
      {roster.data && roster.data.length > 0 && (
        <>
          <ul className="flex flex-col gap-1">
            {roster.data.map((r) => (
              <li key={r.studentId} className="flex items-center justify-between gap-2 text-sm">
                <span>{r.name} {r.attendance ? <Badge tone="green">✓ {t(`att.${r.attendance}` as MessageKey)}</Badge> : <Badge>{t("att.unconfirmed")}</Badge>}</span>
                <Select aria-label={`${t("teacher.attendance")}: ${r.name}`} disabled={!started} value={marks[r.studentId] ?? "present"} onChange={(e) => setMarks({ ...marks, [r.studentId]: e.target.value })}>
                  {["present", "late", "absent"].map((s) => <option key={s} value={s}>{t(`att.${s}` as MessageKey)}</option>)}
                </Select>
              </li>
            ))}
          </ul>
          {error && <div className="mt-2"><ErrorBox message={error} /></div>}
          <Button className="mt-2" disabled={!started} onClick={() => void confirm()}>{t("teacher.confirmAttendance")}</Button>
        </>
      )}
    </div>
  );
}
