"use client";

import { useState, type FormEvent } from "react";
import { RATE_BASES, ROUNDING_RULES, isPeriodBasis, type MessageKey } from "@edu/shared";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, Field, Input, Money, Select, Table, useFormat } from "@/components/ui";

interface RateVersion {
  id: string; groupId: string | null; groupName: string | null; basis: string; rateCents: number; effectiveFrom: string;
  breakPaid: boolean; rounding: string; includedMinutes: number | null; overtimeRateCents: number | null;
  shareBasisPoints: number | null; revenueBasis: string; lateCancelPaid: boolean; lateCancelHours: number;
}
const toCents = (v: string) => Math.round(Number(v.replace(",", ".")) * 100);
const eur = (c: number) => `${(c / 100).toFixed(2).replace(".", ",")} €`;

/** Requirement 20: a teacher's rate versions (never edited; a new version takes effect from its date) and the form for a new one. */
export function RatesCard({ teacherId, canWrite }: { teacherId: string; canWrite: boolean }) {
  const { t } = useSession();
  const fmt = useFormat();
  const list = useApi<RateVersion[]>(`/v1/teachers/${teacherId}/rates`);
  const groups = useApi<{ groups: { id: string; name: string }[] }>("/v1/catalog");
  const [f, setF] = useState({ basis: "per_60_min", rate: "", groupId: "", effectiveFrom: "", breakPaid: false, rounding: "none",
    includedHours: "", overtimeRate: "", sharePct: "", revenueBasis: "collected", lateCancelPaid: false, lateCancelHours: "24" });
  const [error, setError] = useState<string | null>(null);
  const describe = (r: RateVersion) => {
    const parts: string[] = [];
    if (r.basis === "base_plus_overtime") parts.push(t("rate.includedShort").replace("{h}", String((r.includedMinutes ?? 0) / 60)).replace("{rate}", eur(r.overtimeRateCents ?? 0)));
    if (r.basis === "revenue_share") parts.push(`${(r.shareBasisPoints ?? 0) / 100}% ${t(`rate.rev.${r.revenueBasis}` as MessageKey)}`);
    if (r.breakPaid) parts.push(t("rate.breakPaid"));
    if (r.rounding !== "none") parts.push(t(`rate.round.${r.rounding}` as MessageKey));
    if (r.lateCancelPaid) parts.push(t("rate.lateCancelShort").replace("{h}", String(r.lateCancelHours)));
    return parts.join(" · ");
  };
  async function submit(e: FormEvent) {
    e.preventDefault(); setError(null);
    try {
      await api("/v1/compensation/rates", { body: {
        teacherId, basis: f.basis, rateCents: f.basis === "revenue_share" ? 0 : toCents(f.rate), groupId: f.groupId || undefined,
        effectiveFrom: f.effectiveFrom, breakPaid: f.breakPaid, rounding: f.rounding,
        includedMinutes: f.basis === "base_plus_overtime" ? Math.round(Number(f.includedHours) * 60) : undefined,
        overtimeRateCents: f.basis === "base_plus_overtime" ? toCents(f.overtimeRate) : undefined,
        shareBasisPoints: f.basis === "revenue_share" ? Math.round(Number(f.sharePct.replace(",", ".")) * 100) : undefined,
        revenueBasis: f.revenueBasis, lateCancelPaid: f.lateCancelPaid, lateCancelHours: Number(f.lateCancelHours),
      } });
      setF({ ...f, rate: "" });
      list.reload();
    } catch (err) { setError((err as Error).message); }
  }
  const periodic = isPeriodBasis(f.basis);
  return (
    <Card title={t("rate.title")}>
      <Table head={[t("rate.from"), t("rate.scope"), t("rate.basis"), t("pay.rate"), t("rate.terms")]}>
        {list.data?.map((r) => (
          <tr key={r.id}>
            <td className="px-2 py-2">{fmt.date(r.effectiveFrom)}</td>
            <td className="px-2 py-2">{r.groupName ?? t("rate.allGroups")}</td>
            <td className="px-2 py-2"><Badge tone={isPeriodBasis(r.basis) ? "purple" : "blue"}>{t(`rate.basis.${r.basis}` as MessageKey)}</Badge></td>
            <td className="px-2 py-2">{r.basis === "revenue_share" ? "—" : <Money cents={r.rateCents} />}</td>
            <td className="px-2 py-2 text-xs text-slate-700">{describe(r)}</td>
          </tr>
        ))}
      </Table>
      {canWrite && (
        <form onSubmit={submit} className="mt-4 flex flex-col gap-3 border-t border-slate-200 pt-3" aria-label={t("rate.new")}>
          <h3 className="text-sm font-semibold">{t("rate.new")}</h3>
          <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
            <Field label={t("rate.basis")}>
              <Select value={f.basis} onChange={(e) => setF({ ...f, basis: e.target.value })}>
                {RATE_BASES.map((b) => <option key={b} value={b}>{t(`rate.basis.${b}` as MessageKey)}</option>)}
              </Select>
            </Field>
            <Field label={t("rate.scope")}>
              <Select value={f.groupId} onChange={(e) => setF({ ...f, groupId: e.target.value })}>
                <option value="">{t("rate.allGroups")}</option>
                {groups.data?.groups.map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
              </Select>
            </Field>
            {f.basis !== "revenue_share" && <Field label={t(`rate.amount.${f.basis}` as MessageKey)}><Input inputMode="decimal" value={f.rate} onChange={(e) => setF({ ...f, rate: e.target.value })} placeholder="15,00" /></Field>}
            <Field label={t("rate.from")} hint={periodic ? t("rate.monthStart") : undefined}><Input type="date" value={f.effectiveFrom} onChange={(e) => setF({ ...f, effectiveFrom: e.target.value })} /></Field>
          </div>
          {f.basis === "base_plus_overtime" && (
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label={t("rate.includedHours")}><Input inputMode="decimal" value={f.includedHours} onChange={(e) => setF({ ...f, includedHours: e.target.value })} /></Field>
              <Field label={t("rate.overtimeRate")}><Input inputMode="decimal" value={f.overtimeRate} onChange={(e) => setF({ ...f, overtimeRate: e.target.value })} /></Field>
            </div>
          )}
          {f.basis === "revenue_share" && (
            <div className="grid gap-2 sm:grid-cols-2">
              <Field label={t("rate.sharePct")}><Input inputMode="decimal" value={f.sharePct} onChange={(e) => setF({ ...f, sharePct: e.target.value })} /></Field>
              <Field label={t("rate.revenueBasis")}>
                <Select value={f.revenueBasis} onChange={(e) => setF({ ...f, revenueBasis: e.target.value })}>
                  <option value="collected">{t("rate.rev.collected")}</option><option value="earned">{t("rate.rev.earned")}</option>
                </Select>
              </Field>
            </div>
          )}
          <div className="flex flex-wrap items-end gap-4 text-sm">
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.breakPaid} onChange={(e) => setF({ ...f, breakPaid: e.target.checked })} /> {t("rate.breakPaid")}</label>
            <Field label={t("rate.rounding")}>
              <Select value={f.rounding} onChange={(e) => setF({ ...f, rounding: e.target.value })}>
                {ROUNDING_RULES.map((r) => <option key={r} value={r}>{t(`rate.round.${r}` as MessageKey)}</option>)}
              </Select>
            </Field>
            <label className="flex items-center gap-2"><input type="checkbox" checked={f.lateCancelPaid} onChange={(e) => setF({ ...f, lateCancelPaid: e.target.checked })} /> {t("rate.lateCancel")}</label>
            {f.lateCancelPaid && <Field label={t("rate.lateCancelHours")}><Input type="number" min={1} max={168} className="w-24" value={f.lateCancelHours} onChange={(e) => setF({ ...f, lateCancelHours: e.target.value })} /></Field>}
          </div>
          <p className="text-xs text-slate-600">{t("rate.hint")}</p>
          {error && <ErrorBox message={error} />}
          <Button type="submit" disabled={!f.effectiveFrom || (f.basis !== "revenue_share" && !f.rate)}>{t("rate.save")}</Button>
        </form>
      )}
    </Card>
  );
}
