"use client";

import Link from "next/link";
import { useState, type ReactNode } from "react";
import { formatMoney, type Campus, type MessageKey, type Occurrence } from "@edu/shared";
import { useApi, useSession } from "@/lib/session";
import { Badge, Card, Empty, ErrorBox, Field, Input, KpiCard, Loading, Money, PageTitle, Select, useFormat, DateInput } from "@/components/ui";
import { AreaChart, Donut } from "@/components/charts";
import { Icon, type IconName } from "@/components/icons";

interface Metric {
  key: string; value: number | null; currency?: string; detail?: Record<string, number>; link: string | null;
  lastRecordAt: string | null; unavailable?: "no_permission" | "not_available_yet";
}
interface Dashboard { from: string; to: string; computedAt: string; metrics: Metric[] }
interface MonthMoney { earnedCents: number; costCents: number; profitCents: number; costBreakdown: { teaching: number; rooms: number; materials: number; overhead: number } }
interface Analytics {
  currency: string | null; financeVisible: boolean;
  total?: { money: MonthMoney | null };
  unallocatedOverheadCents?: number | null;
  branches: { campusId?: string; campusName?: string; activeEnrollments: number }[];
  trends: { campusId: string; points: { month: string; collectedCents: number | null }[] }[];
}
interface Approval { teachingSessionId: string; teacherName: string; groupName: string; localDate: string; payableMinutes: number | null; approvalStatus: string }

const MONEY = new Set(["collections", "overdue_balances", "teaching_pay_approved", "other_costs"]);
/** The four priority figures, in the order of the approved layout. */
const PRIORITY: { key: string; icon: IconName; color: string }[] = [
  { key: "enrollments_active", icon: "cap", color: "#2864f4" },
  { key: "collections", icon: "wallet", color: "#0aa890" },
  { key: "attendance_rate", icon: "users", color: "#8856de" },
  { key: "classes_scheduled", icon: "calendar", color: "#df8b15" },
];
const ACCENTS = ["#2864f4", "#0aa890", "#8856de", "#df8b15"];

function todayLocal() { return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Belgrade" }).format(new Date()); }
function monthStart() { const d = todayLocal(); return { from: `${d.slice(0, 8)}01`, to: d }; }
const monthEndOf = (iso: string) => { const [y, m] = iso.split("-").map(Number) as [number, number]; return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
/** Moves a date by whole months, keeping the day where the target month has it (31.03 -> 28.02). */
function shiftMonths(iso: string, n: number) {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const last = new Date(Date.UTC(y, m - 1 + n + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + n, Math.min(d, last))).toISOString().slice(0, 10);
}
/**
 * The comparison period: a whole calendar month compares with the whole previous month; any other range
 * (month to date included) moves both ends back one month, so the same number of days has elapsed.
 */
function priorRange(r: { from: string; to: string }) {
  const wholeMonth = r.from.endsWith("-01") && r.to === monthEndOf(r.to) && r.from.slice(0, 7) === r.to.slice(0, 7);
  const from = shiftMonths(r.from, -1);
  return { from, to: wholeMonth ? monthEndOf(from) : shiftMonths(r.to, -1) };
}
type Dir = "up" | "down" | "flat";
/** Change against the comparison period. A zero baseline gives the absolute difference, never a percentage. */
function change(cur: number | null | undefined, prev: number | null | undefined, kind: "count" | "money" | "rate") {
  if (cur == null || prev == null) return null;
  const diff = cur - prev;
  const dir: Dir = diff > 0 ? "up" : diff < 0 ? "down" : "flat";
  if (kind === "rate") return { dir, abs: diff / 100, pct: null as number | null, base0: false };
  return { dir, abs: diff, pct: prev === 0 ? null : (diff / Math.abs(prev)) * 100, base0: prev === 0 };
}

function monthsBack(ym: string, n: number) {
  const [y, m] = ym.split("-").map(Number) as [number, number];
  const d = new Date(Date.UTC(y, m - 1 - n, 1));
  return d.toISOString().slice(0, 7);
}

export default function DashboardPage() {
  const { t, me, can, hasModule, locale } = useSession();
  const fmt = useFormat();
  const today = todayLocal();
  const [range, setRange] = useState(monthStart());
  const [campusId, setCampusId] = useState("");
  const [programId, setProgramId] = useState("");
  const catalog = useApi<{ campuses: Campus[]; programs: { id: string; name: string }[] }>("/v1/catalog");
  const q = new URLSearchParams({ from: range.from, to: range.to, ...(campusId ? { campusId } : {}), ...(programId ? { programId } : {}) });
  const d = useApi<Dashboard>(`/v1/dashboard?${q}`);
  const prior = priorRange(range);
  const pq = new URLSearchParams({ from: prior.from, to: prior.to, ...(campusId ? { campusId } : {}), ...(programId ? { programId } : {}) });
  const dPrev = useApi<Dashboard>(range.from && range.to ? `/v1/dashboard?${pq}` : null);

  // Charts: the six months ending with the selected period, from the branch analytics (same filters).
  const toMonth = range.to.slice(0, 7);
  const fromMonth = monthsBack(toMonth, 5);
  const showAnalytics = hasModule("analytics");
  const aq = new URLSearchParams({ from: fromMonth, to: toMonth, ...(campusId ? { campusId } : {}), ...(programId ? { programId } : {}) });
  const an = useApi<Analytics>(showAnalytics ? `/v1/analytics/branches?${aq}` : null);
  // Monthly expenses and estimated profit come from course profitability (finance.read), month by month.
  const showMoney = showAnalytics && can("finance.read");
  const prevMonth = monthsBack(toMonth, 1);
  const mq = (ym: string) => new URLSearchParams({ from: ym, to: ym, ...(campusId ? { campusId } : {}), ...(programId ? { programId } : {}) });
  const anCur = useApi<Analytics>(showMoney ? `/v1/analytics/branches?${mq(toMonth)}` : null);
  const anPrev = useApi<Analytics>(showMoney ? `/v1/analytics/branches?${mq(prevMonth)}` : null);
  const canSchedule = can("schedule.write") || can("sessions.read_all");
  const occ = useApi<Occurrence[]>(canSchedule ? `/v1/occurrences?from=${today}&to=${today}` : null);
  const appr = useApi<Approval[]>(can("teaching.approve") ? "/v1/approvals/teaching?status=pending" : null);

  const firstName = me?.fullName.split(/\s+/)[0] ?? "";
  const campusName = catalog.data?.campuses.find((c) => c.id === campusId)?.name ?? t("dash.allCampuses");
  const moneyLocale = locale === "en" ? "en-GB" : "de-DE";
  const byKey = new Map(d.data?.metrics.map((m) => [m.key, m]) ?? []);
  const prevByKey = new Map(dPrev.data?.metrics.map((m) => [m.key, m]) ?? []);
  const priorLabel = `${fmt.date(prior.from)} – ${fmt.date(prior.to)}`;
  const num = (v: number, digits = 0) => v.toLocaleString(moneyLocale, { maximumFractionDigits: digits, minimumFractionDigits: digits });
  const sign = (v: number) => (v > 0 ? "+" : v < 0 ? "−" : "±");
  const GOOD_UP = new Set(["enrollments_active", "collections", "attendance_rate", "new_enrollments"]);
  const compareLine = (key: string, cur: number | null | undefined, prev: number | null | undefined, kind: "count" | "money" | "rate", currency?: string) => {
    if (dPrev.loading && !dPrev.data) return <span className="text-slate-500">{t("dash.cmpLoading")}</span>;
    const c = change(cur, prev, kind);
    if (!c) return <span className="text-slate-500">{t("dash.cmpNone")}</span>;
    const mag = Math.abs(c.abs);
    const absText = kind === "money" ? formatMoney(Math.round(mag), currency ?? "EUR", moneyLocale) : kind === "rate" ? `${num(mag, 1)} pp` : num(mag);
    const text = c.dir === "flat" ? t("dash.cmpSame")
      : c.pct == null ? `${sign(c.abs)}${absText}${c.base0 ? ` ${t("dash.cmpBase0")}` : ""}`
      : `${sign(c.abs)}${num(Math.abs(c.pct), 1)} % (${sign(c.abs)}${absText})`;
    const tone = c.dir === "flat" || !GOOD_UP.has(key) ? "text-slate-700" : (c.dir === "up") ? "text-green-800" : "text-red-700";
    return (
      <span className="inline-flex flex-wrap items-center gap-x-1">
        <span className={`inline-flex items-center gap-1 font-semibold ${tone}`}>
          {c.dir !== "flat" && <Icon name={c.dir === "up" ? "trendUp" : "trendDown"} size={14} />}{text}
        </span>
        <span className="text-slate-600">{t("dash.cmpVs")} {priorLabel}</span>
      </span>
    );
  };
  const kind = (key: string): "count" | "money" | "rate" => MONEY.has(key) ? "money" : key === "attendance_rate" || key === "academic_performance" ? "rate" : "count";
  const priority = PRIORITY.map((p) => ({ ...p, m: byKey.get(p.key) })).filter((p) => p.m && !p.m.unavailable);
  const others = d.data?.metrics.filter((m) => !priority.some((p) => p.m === m)) ?? [];

  const value = (m: Metric) => m.value === null ? "–"
    : MONEY.has(m.key) ? <Money cents={m.value} currency={m.currency} />
    : m.key === "attendance_rate" || m.key === "academic_performance" ? `${(m.value / 100).toFixed(1).replace(".", locale === "en" ? "." : ",")} %`
    : m.value.toLocaleString(moneyLocale);
  const detail = (m: Metric) => m.detail ? Object.entries(m.detail).map(([k, v]) => `${v} ${t(`detail.${k}` as MessageKey)}`).join(" · ") : null;
  const lastRecord = (m: Metric) => m.unavailable ? t(m.unavailable === "no_permission" ? "dash.noPermission" : "dash.notYet")
    : m.lastRecordAt ? `${t("dash.lastRecord")}: ${fmt.dateTime(m.lastRecordAt)}` : t("dash.noRecords");

  // Monthly collections summed over the branches shown (null months are "no data", not zero).
  const months = Array.from({ length: 6 }, (_, i) => monthsBack(toMonth, 5 - i));
  const currency = an.data?.currency ?? "EUR";
  const series = an.data?.financeVisible ? months.map((ym) => {
    const vals = an.data!.trends.flatMap((tr) => tr.points.filter((p) => p.month === ym).map((p) => p.collectedCents)).filter((v): v is number => v != null);
    return { ym, cents: vals.length ? vals.reduce((a, b) => a + b, 0) : null };
  }) : null;
  const chartPoints = series?.filter((s) => s.cents != null).map((s) => ({ label: fmt.monthAbbr(s.ym), value: s.cents! / 100, display: formatMoney(s.cents!, currency, moneyLocale) })) ?? [];
  const branches = an.data?.branches.filter((b) => b.campusName) ?? [];
  const enrolTotal = branches.reduce((s, b) => s + b.activeEnrollments, 0);

  const pending = appr.data ?? [];
  const classes = [...(occ.data ?? [])].sort((a, b) => a.startsAt.localeCompare(b.startsAt));

  return (
    <div className="flex flex-col gap-5">
      <PageTitle
        sub={<>{fmt.longDate(today)} · {campusName}</>}
        actions={can("dashboard.read") || can("finance.read") ? (
          <Link href="/app/morning-report" className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-brand px-3.5 text-[13.5px] font-medium text-white shadow-[0_1px_2px_rgb(41_95_241/0.25)] hover:bg-brand-hover">
            <Icon name="sunrise" size={18} />{t("nav.morningReport")}
          </Link>
        ) : undefined}>
        {t("dash.greeting").replace("{name}", firstName)}
      </PageTitle>

      <div className="-mt-2 flex flex-col gap-3">
        <h2 className="sr-only">{t("dash.title")}</h2>
        <p className="text-[13px] text-slate-600">{t("dash.explain")}</p>
        <div className="grid grid-cols-2 gap-3 sm:flex sm:flex-wrap sm:items-end">
          <Field label={t("dash.from")}><DateInput value={range.from} onChange={(e) => setRange({ ...range, from: e.target.value })} /></Field>
          <Field label={t("dash.to")}><DateInput value={range.to} onChange={(e) => setRange({ ...range, to: e.target.value })} /></Field>
          <Field label={t("students.campus")}>
            <Select value={campusId} onChange={(e) => setCampusId(e.target.value)}>
              <option value="">{t("dash.allCampuses")}</option>
              {catalog.data?.campuses.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
            </Select>
          </Field>
          <Field label={t("dash.program")}>
            <Select value={programId} onChange={(e) => setProgramId(e.target.value)}>
              <option value="">{t("dash.allPrograms")}</option>
              {catalog.data?.programs?.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </Select>
          </Field>
        </div>
      </div>

      {d.loading && !d.data && <Loading />}
      {d.error && <ErrorBox message={d.error} onRetry={d.reload} />}
      {d.data && (
        <>
          <div className="grid grid-cols-2 gap-2.5 sm:gap-4 xl:grid-cols-4">
            {priority.map(({ m, icon, color }) => (
              <KpiCard key={m!.key} label={t(`metric.${m!.key}` as MessageKey)} value={value(m!)} icon={icon} color={color}
                compare={compareLine(m!.key, m!.value, prevByKey.get(m!.key)?.value, kind(m!.key), m!.currency)}
                footer={<>{detail(m!) && <span className="block">{detail(m!)}</span>}<span className="block text-slate-500">{lastRecord(m!)}</span></>}
                href={m!.link} linkLabel={t("dash.records")} />
            ))}
          </div>

          <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
            <Card title={t("dash.cmpTitle")} actions={<span className="text-xs text-slate-600">{fmt.date(range.from)} – {fmt.date(range.to)} · {t("dash.cmpVs")} {priorLabel}</span>}>
              <div className="grid gap-3 sm:grid-cols-3">
                {(() => {
                  const cur = byKey.get("enrollments_active")?.detail?.new;
                  const prev = prevByKey.get("enrollments_active")?.detail?.new;
                  return (
                    <Tile label={t("dash.newEnrollments")} value={cur == null ? "–" : num(cur)} note={t("dash.newEnrollmentsNote")}>
                      {compareLine("new_enrollments", cur, prev, "count")}
                    </Tile>
                  );
                })()}
                {showMoney ? (
                  <>
                    <Tile label={`${t("dash.monthExpenses")} · ${fmt.month(toMonth)}`}
                      value={anCur.data?.total?.money ? <Money cents={anCur.data.total.money.costCents} currency={anCur.data.currency ?? currency} /> : anCur.error ? "–" : <Loading />}
                      note={t("dash.moneyBasis")}>
                      <PrevMonth label={fmt.month(prevMonth)} cents={anPrev.data?.total?.money?.costCents} currency={anPrev.data?.currency ?? currency} />
                    </Tile>
                    <Tile label={`${t("dash.estProfit")} · ${fmt.month(toMonth)}`}
                      value={anCur.data?.total?.money ? <Money cents={anCur.data.total.money.profitCents} currency={anCur.data.currency ?? currency} /> : anCur.error ? "–" : <Loading />}
                      note={anCur.data?.unallocatedOverheadCents ? `${t("dash.unallocated")}: ${formatMoney(anCur.data.unallocatedOverheadCents, anCur.data.currency ?? currency, moneyLocale)}` : t("dash.moneyBasis")}>
                      <PrevMonth label={fmt.month(prevMonth)} cents={anPrev.data?.total?.money?.profitCents} currency={anPrev.data?.currency ?? currency} />
                    </Tile>
                  </>
                ) : (
                  <div className="rounded-xl border border-dashed border-line p-3 text-xs text-slate-600 sm:col-span-2">
                    <b className="block text-[13px] text-slate-800">{t("dash.monthExpenses")} · {t("dash.estProfit")}</b>
                    {!can("finance.read") ? t("dash.moneyNoPermission") : t("dash.moneyNeedsAnalytics")}
                  </div>
                )}
              </div>
              {showMoney && <p className="mt-3 text-xs text-slate-600">{t("dash.monthNote")}</p>}
            </Card>
            <QuickActions />
          </div>

          {showAnalytics && (
            <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
              <Card title={t("dash.monthlyCollections")}
                actions={<span className="text-xs text-slate-600">{fmt.shortMonth(fromMonth)} – {fmt.shortMonth(toMonth)} · {campusName}</span>}>
                {an.loading && !an.data && <Loading />}
                {an.error && <ErrorBox message={an.error} onRetry={an.reload} />}
                {an.data && !an.data.financeVisible && <Empty>{t("dash.financeHidden")}</Empty>}
                {series && (chartPoints.length ? (
                  <AreaChart points={chartPoints} label={t("dash.monthlyCollections")}
                    axis={(v) => v >= 1000 ? `${(v / 1000).toLocaleString(moneyLocale)}k €` : `${v.toLocaleString(moneyLocale)} €`}>
                    <details className="mt-2 text-sm">
                      <summary className="cursor-pointer text-[13px] font-medium text-blue-800">{t("dash.chartTable")}</summary>
                      <table className="mt-2 w-full text-sm">
                        <thead className="text-left text-xs text-slate-600"><tr><th scope="col" className="py-1">{t("dash.month")}</th><th scope="col" className="py-1 text-right">{t("dash.collected")}</th></tr></thead>
                        <tbody className="divide-y divide-line-soft">
                          {series.map((s) => (
                            <tr key={s.ym}><td className="py-1.5">{fmt.month(s.ym)}</td><td className="py-1.5 text-right">{s.cents == null ? t("dash.noData") : <Money cents={s.cents} currency={currency} />}</td></tr>
                          ))}
                        </tbody>
                      </table>
                    </details>
                  </AreaChart>
                ) : <Empty>{t("dash.chartNoData")}</Empty>)}
                {series && chartPoints.length > 0 && (
                  <p className="mt-3 text-xs text-slate-600">{t("dash.total")}: <b className="text-slate-900"><Money cents={series.reduce((s, x) => s + (x.cents ?? 0), 0)} currency={currency} /></b> · {t("dash.collectedBasis")}</p>
                )}
              </Card>
              <Card title={t("dash.byBranch")} actions={<Link href="/app/analytics" className="text-[13px] font-medium text-blue-800 hover:underline">{t("nav.analytics")} →</Link>}>
                {an.loading && !an.data && <Loading />}
                {an.data && (branches.length
                  ? <Donut segments={branches.map((b) => ({ label: b.campusName!, value: b.activeEnrollments }))} total={enrolTotal.toLocaleString(moneyLocale)} caption={t("metric.enrollments_active")} />
                  : <Empty />)}
                <p className="mt-3 text-xs text-slate-600">{t("dash.enrollmentsNote")}</p>
              </Card>
            </div>
          )}

          {(canSchedule || can("teaching.approve")) && (
            <div className="grid gap-4 lg:grid-cols-[1.6fr_1fr]">
              {canSchedule && (
                <Card title={t("dash.todaySchedule")} actions={can("schedule.write") ? <Link href="/app/schedule" className="text-[13px] font-medium text-blue-800 hover:underline">{t("dash.viewSchedule")} →</Link> : undefined}>
                  {occ.loading && !occ.data && <Loading />}
                  {occ.error && <ErrorBox message={occ.error} onRetry={occ.reload} />}
                  {occ.data && (classes.length ? (
                    <ul>
                      {classes.slice(0, 8).map((o, i) => (
                        <li key={o.id} className="flex items-center gap-3 border-t border-line-soft py-3 first:border-t-0 first:pt-0">
                          <b className="w-12 flex-none text-[13px] tabular-nums">{fmt.time(o.startsAt, o.timezone)}</b>
                          <span aria-hidden="true" className="h-9 border-l-[3px]" style={{ borderColor: ACCENTS[i % 4] }} />
                          <div className="min-w-0 flex-1">
                            <b className="block truncate text-[13.5px]">{o.groupName}</b>
                            <span className="block truncate text-xs text-slate-600">{o.teacherName} · {o.roomName} · {fmt.time(o.startsAt, o.timezone)}–{fmt.time(o.endsAt, o.timezone)}</span>
                          </div>
                          {o.status === "cancelled" ? <Badge tone="red">{t("state.cancelled")}</Badge>
                            : <Badge tone={o.teaching?.state === "ended" ? "green" : o.teaching ? "blue" : "slate"}>{t(`state.${o.teaching?.state ?? "not_started"}` as MessageKey)}</Badge>}
                        </li>
                      ))}
                      {classes.length > 8 && <li className="border-t border-line-soft pt-3 text-xs text-slate-600">+{classes.length - 8}</li>}
                    </ul>
                  ) : <Empty>{t("dash.noClassesToday")}</Empty>)}
                </Card>
              )}
              {can("teaching.approve") && (
                <Card title={`${t("dash.pendingApprovals")}${appr.data ? ` (${pending.length})` : ""}`}
                  actions={<Link href="/app/approvals" className="text-[13px] font-medium text-blue-800 hover:underline">{t("dash.viewAll")} →</Link>}>
                  {appr.loading && !appr.data && <Loading />}
                  {appr.error && <ErrorBox message={appr.error} onRetry={appr.reload} />}
                  {appr.data && (pending.length ? (
                    <ul>
                      {pending.slice(0, 6).map((r) => (
                        <li key={r.teachingSessionId} className="border-t border-line-soft first:border-t-0">
                          <Link href="/app/approvals" className="flex items-center gap-3 rounded-lg py-3 hover:bg-slate-50">
                            <span aria-hidden="true" className="grid size-9 flex-none place-items-center rounded-full bg-blue-50 text-xs font-bold text-blue-800">
                              {r.teacherName.split(/\s+/).slice(0, 2).map((w) => w[0]).join("")}
                            </span>
                            <span className="min-w-0 flex-1">
                              <b className="block truncate text-[13.5px]">{r.teacherName}</b>
                              <span className="block truncate text-xs text-slate-600">{r.groupName} · {fmt.date(r.localDate)}{r.payableMinutes != null ? ` · ${fmt.minutes(r.payableMinutes)}` : ""}</span>
                            </span>
                            <Icon name="chevronRight" size={16} className="text-slate-400" />
                          </Link>
                        </li>
                      ))}
                    </ul>
                  ) : <Empty>{t("dash.noPending")}</Empty>)}
                </Card>
              )}
            </div>
          )}

          {others.length > 0 && (
            <section aria-labelledby="dash-others">
              <h2 id="dash-others" className="mb-3 text-[17px] font-semibold tracking-tight">{t("dash.otherIndicators")}</h2>
              <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                {others.map((m) => (
                  <div key={m.key} className="flex min-w-0 flex-col gap-1 rounded-[15px] border border-line bg-white p-4 shadow-sm">
                    <h3 className="text-[13px] font-medium text-slate-600">{t(`metric.${m.key}` as MessageKey)}</h3>
                    <div className="text-[21px] font-bold tracking-tight tabular-nums">{value(m)}</div>
                    {detail(m) && <p className="text-xs text-slate-600">{detail(m)}</p>}
                    <p className="text-xs text-slate-500">{lastRecord(m)}</p>
                    {m.link && <Link href={m.link} className="mt-auto text-[13px] font-medium text-blue-800 hover:underline">{t("dash.records")}</Link>}
                  </div>
                ))}
              </div>
            </section>
          )}
          <p className="text-xs text-slate-500">{t("dash.computedAt")}: {fmt.dateTime(d.data.computedAt)}</p>
        </>
      )}
    </div>
  );
}

function Tile({ label, value, note, children }: { label: string; value: ReactNode; note?: string; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1 rounded-xl border border-line-soft bg-slate-50/60 p-3">
      <h3 className="text-[13px] font-medium text-slate-600">{label}</h3>
      <div className="text-[21px] font-bold tracking-tight tabular-nums">{value}</div>
      {children && <div className="text-xs">{children}</div>}
      {note && <p className="mt-auto text-[11.5px] text-slate-500">{note}</p>}
    </div>
  );
}

function PrevMonth({ label, cents, currency }: { label: string; cents: number | undefined; currency: string }) {
  const { t } = useSession();
  return <span className="text-slate-600">{t("dash.prevMonth")} ({label}): {cents == null ? "–" : <b className="text-slate-800"><Money cents={cents} currency={currency} /></b>}</span>;
}

/** Shortcuts into existing workflows only; each needs the same permission as the page it opens. */
function QuickActions() {
  const { t, can, hasModule } = useSession();
  const all: { href: string; label: MessageKey; icon: IconName; ok: boolean }[] = [
    { href: "/app/students", label: "dash.qa.student", icon: "cap", ok: can("students.write") },
    { href: "/app/admissions", label: "dash.qa.admissions", icon: "funnel", ok: can("admissions.manage") },
    { href: "/app/schedule-generator", label: "dash.qa.generate", icon: "wand", ok: can("schedule.write") },
    { href: "/app/approvals", label: "dash.qa.approve", icon: "check", ok: can("teaching.approve") },
    { href: "/app/finance", label: "dash.qa.finance", icon: "euro", ok: can("finance.read") },
    { href: "/app/announcements", label: "dash.qa.announce", icon: "megaphone", ok: can("announcements.write") },
    { href: "/app/tasks", label: "dash.qa.tasks", icon: "tasks", ok: can("tasks.use") },
    { href: "/app/leave", label: "dash.qa.leave", icon: "plane", ok: can("leave.request") },
    { href: "/app/assistant", label: "dash.qa.assistant", icon: "spark", ok: can("assistant.use") && hasModule("ai_assistant") },
  ];
  const shown = all.filter((a) => a.ok).slice(0, 6);
  if (!shown.length) return null;
  return (
    <Card title={t("dash.qa.title")}>
      <ul className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-1 xl:grid-cols-2">
        {shown.map((a) => (
          <li key={a.href}>
            <Link href={a.href} className="flex min-h-11 items-center gap-2.5 rounded-lg border border-line px-3 py-2 text-[13.5px] font-medium text-slate-800 hover:border-blue-200 hover:bg-blue-50">
              <span aria-hidden="true" className="grid size-7 flex-none place-items-center rounded-md bg-blue-50 text-blue-700"><Icon name={a.icon} size={16} /></span>
              <span className="min-w-0 flex-1">{t(a.label)}</span>
            </Link>
          </li>
        ))}
      </ul>
    </Card>
  );
}
