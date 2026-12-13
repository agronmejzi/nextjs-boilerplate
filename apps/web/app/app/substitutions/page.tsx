"use client";

import { useState } from "react";
import Link from "next/link";
import type { MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, Empty, ErrorBox, Loading, Money, PageTitle, Select, Table, useFormat } from "@/components/ui";

interface Sub {
  id: string; status: string; note: string | null; occurrenceId: string; localDate: string; startsAt: string; endsAt: string;
  groupName: string; roomName: string; originalTeacher: string; substituteName: string | null; leaveNumber: string | null;
}
interface Candidate { teacherId: string; name: string; qualified: boolean; campusTravel: boolean; weekMinutes: number; costCents: number | null }

const TONE: Record<string, "blue" | "amber" | "green" | "red" | "slate"> = { open: "blue", proposed: "amber", confirmed: "green", uncovered: "red" };

export default function SubstitutionsPage() {
  const { t } = useSession();
  const [status, setStatus] = useState("");
  const list = useApi<Sub[]>(`/v1/substitutions${status ? `?status=${status}` : ""}`);
  const counts = (list.data ?? []).reduce<Record<string, number>>((a, s) => ({ ...a, [s.status]: (a[s.status] ?? 0) + 1 }), {});
  return (
    <div>
      <PageTitle sub={t("sub.sub")}>{t("sub.title")}</PageTitle>
      <div className="mb-3 flex flex-wrap items-center gap-3">
        <Select aria-label={t("common.status")} value={status} onChange={(e) => setStatus(e.target.value)}>
          <option value="">{t("approvals.allStatuses")}</option>
          {["open", "proposed", "confirmed", "uncovered"].map((s) => <option key={s} value={s}>{t(`sub.status.${s}` as MessageKey)}</option>)}
        </Select>
        {!status && Object.entries(counts).map(([k, v]) => <Badge key={k} tone={TONE[k] ?? "slate"}>{t(`sub.status.${k}` as MessageKey)}: {v}</Badge>)}
      </div>
      <Card>
        {list.loading && !list.data && <Loading />}
        {list.error && <ErrorBox message={list.error} onRetry={list.reload} />}
        {list.data && list.data.length === 0 && <Empty />}
        {list.data && list.data.length > 0 && (
          <Table head={[t("common.date"), t("approvals.group"), t("leave.room"), t("sub.absent"), t("common.status"), t("common.actions")]}>
            {list.data.map((s) => <Row key={s.id} s={s} onDone={list.reload} />)}
          </Table>
        )}
      </Card>
    </div>
  );
}

function Row({ s, onDone }: { s: Sub; onDone: () => void }) {
  const { t } = useSession();
  const fmt = useFormat();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const cands = useApi<Candidate[]>(open ? `/v1/substitutions/${s.id}/candidates` : null);
  const post = async (path: string, body: unknown) => {
    setError(null);
    try { await api(`/v1/substitutions/${s.id}/${path}`, { body }); setOpen(false); onDone(); } catch (e) { setError((e as Error).message); }
  };
  return (
    <tr className="align-top">
      <td className="px-2 py-2">{fmt.date(s.localDate)}<div className="text-xs text-slate-600 tabular-nums">{fmt.time(s.startsAt)}–{fmt.time(s.endsAt)}</div></td>
      <td className="px-2 py-2">{s.groupName}</td>
      <td className="px-2 py-2">{s.roomName}</td>
      <td className="px-2 py-2">{s.originalTeacher}{s.leaveNumber && <div className="text-xs text-slate-600">{s.leaveNumber}</div>}</td>
      <td className="px-2 py-2"><Badge tone={TONE[s.status] ?? "slate"}>{t(`sub.status.${s.status}` as MessageKey)}</Badge>{s.substituteName && <div className="text-xs">{s.substituteName}</div>}</td>
      <td className="px-2 py-2">
        {["open", "proposed", "uncovered"].includes(s.status) && (
          <div className="flex flex-col gap-1">
            <Button variant="secondary" aria-expanded={open} onClick={() => setOpen(!open)}>{t("sub.findCover")}</Button>
            {open && cands.loading && <Loading />}
            {open && cands.data && cands.data.length === 0 && <p className="text-xs text-red-800">{t("sub.noneAvailable")}</p>}
            {open && cands.data && cands.data.length > 0 && (
              <ul className="text-xs">
                {cands.data.map((c, i) => (
                  <li key={c.teacherId} className="flex flex-wrap items-center gap-2 border-b border-slate-100 py-1">
                    <span className="font-semibold">{i + 1}. {c.name}</span>
                    {c.qualified ? <Badge tone="green">{t("sub.qualified")}</Badge> : <Badge tone="amber">{t("sub.notQualified")}</Badge>}
                    {c.campusTravel && <Badge tone="amber">{t("sub.travel")}</Badge>}
                    <span>{t("sub.week")}: {fmt.hours(c.weekMinutes)} h</span>
                    {c.costCents != null && <span><Money cents={c.costCents} /></span>}
                    <Button onClick={() => void post("propose", { teacherId: c.teacherId })}>{t("sub.ask")}</Button>
                  </li>
                ))}
              </ul>
            )}
            {s.status !== "uncovered" && <Button variant="ghost" onClick={() => void post("uncovered", {})}>{t("sub.markUncovered")}</Button>}
            {s.status === "uncovered" && <Link className="text-xs text-blue-800 underline" href="/app/schedule">{t("sub.planMakeup")}</Link>}
          </div>
        )}
        {error && <ErrorBox message={error} />}
      </td>
    </tr>
  );
}
