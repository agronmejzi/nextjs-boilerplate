"use client";

import type { MessageKey, QuestionResult } from "@edu/shared";
import { useSession } from "@/lib/session";

export interface QuestionAggregate { id: string; text: string; type: string; topic: string; result: QuestionResult | null }
export const FEEDBACK_STATUS_TONE: Record<string, "slate" | "blue" | "amber" | "green" | "red"> = { new: "amber", in_review: "blue", action_planned: "blue", resolved: "green", rejected: "slate" };

function Bar({ label, n, total }: { label: string; n: number; total: number }) {
  const pct = total ? Math.round((n / total) * 100) : 0;
  return (
    <div className="flex items-center gap-2 text-xs">
      <span className="w-24 shrink-0 truncate text-slate-700" title={label}>{label}</span>
      <div className="h-2 flex-1 rounded bg-slate-200"><div className="h-2 rounded bg-blue-600" style={{ width: `${pct}%` }} /></div>
      <span className="w-14 text-right text-slate-700">{n} ({pct}%)</span>
    </div>
  );
}

/** One aggregated question; null results are hidden for anonymity. */
export function QuestionResultView({ q }: { q: QuestionAggregate }) {
  const { t } = useSession();
  const r = q.result;
  return (
    <div className="border-t border-slate-100 py-2">
      <p className="text-sm font-medium">{q.text} <span className="text-xs font-normal text-slate-500">({t(`qa.topic.${q.topic}` as MessageKey)})</span></p>
      {!r ? <p className="text-xs text-slate-600">{t("qa.suppressedQuestion")}</p>
        : r.type === "rating" ? (
          <div className="mt-1 flex flex-col gap-0.5">
            <p className="text-sm"><span className="text-lg font-semibold">{r.average.toFixed(1)}</span> / 5 · {r.n} {t("qa.answers")}</p>
            {r.distribution.map((n, i) => <Bar key={i} label={`${i + 1} ★`} n={n} total={r.n} />).reverse()}
          </div>
        ) : r.type === "nps" ? (
          <p className="mt-1 text-sm"><span className="text-lg font-semibold">NPS {r.nps > 0 ? `+${r.nps}` : r.nps}</span> · {t("qa.nps.promoters")} {r.promoters}, {t("qa.nps.passives")} {r.passives}, {t("qa.nps.detractors")} {r.detractors} · {t("qa.avg")} {r.average.toFixed(1)}</p>
        ) : r.type === "choice" ? (
          <div className="mt-1 flex flex-col gap-0.5">{Object.entries(r.counts).map(([k, n]) => <Bar key={k} label={k} n={n} total={r.n} />)}</div>
        ) : (
          <ul className="mt-1 flex list-disc flex-col gap-0.5 pl-5 text-sm">{r.comments.map((c, i) => <li key={i}>{c}</li>)}</ul>
        )}
    </div>
  );
}
