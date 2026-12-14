"use client";

import { useId, useState, type ReactNode } from "react";

export interface Point { label: string; value: number; display: string }

/**
 * Smooth area chart after the approved reference. Each point is focusable and
 * tappable; the active point shows its value, so tooltips work with keyboard and touch.
 * Pass a text equivalent (e.g. a table) as `children`; it is rendered under the chart.
 */
export function AreaChart({ points, label, axis, children }: { points: Point[]; label: string; axis: (v: number) => string; children?: ReactNode }) {
  const id = useId().replace(/:/g, "");
  const [active, setActive] = useState<number | null>(null);
  const W = 540, H = 214, left = 52, right = 14, top = 14, bottom = 34;
  const max = Math.max(...points.map((p) => p.value), 0);
  const step = niceStep(max / 3);
  const top3 = Math.max(step * 3, step);
  const x = (i: number) => left + (points.length === 1 ? (W - left - right) / 2 : (i * (W - left - right)) / (points.length - 1));
  const y = (v: number) => H - bottom - (v / top3) * (H - bottom - top);
  const xy = points.map((p, i) => [x(i), y(p.value)] as const);
  let d = xy.length ? `M${xy[0]![0]} ${xy[0]![1]}` : "";
  xy.slice(1).forEach(([px, py], i) => {
    const [qx, qy] = xy[i]!;
    const c = (px - qx) / 2;
    d += ` C${qx + c} ${qy} ${px - c} ${py} ${px} ${py}`;
  });
  const a = active != null ? points[active] : null;
  return (
    <figure className="m-0">
      <div className="relative">
        <svg viewBox={`0 0 ${W} ${H}`} className="h-auto w-full overflow-visible" role="group" aria-label={label}>
          <defs>
            <linearGradient id={`g${id}`} x1="0" x2="0" y1="0" y2="1">
              <stop stopColor="#3171ff" stopOpacity=".24" />
              <stop offset="1" stopColor="#3171ff" stopOpacity=".01" />
            </linearGradient>
          </defs>
          {[0, 1, 2, 3].map((k) => (
            <g key={k} aria-hidden="true">
              <path stroke="#dde4ef" strokeDasharray="4 4" d={`M${left} ${y(step * k)}H${W - right}`} />
              <text x={left - 8} y={y(step * k) + 4} textAnchor="end" fill="#5f6e88" fontSize="11.5">{axis(step * k)}</text>
            </g>
          ))}
          {xy.length > 1 && <path aria-hidden="true" fill={`url(#g${id})`} d={`${d} V${H - bottom}H${left}Z`} />}
          {xy.length > 1 && <path aria-hidden="true" fill="none" stroke="var(--chart-blue)" strokeWidth="3" strokeLinecap="round" d={d} />}
          {points.map((p, i) => (
            <g key={p.label} tabIndex={0} role="img" aria-label={`${p.label}: ${p.display}`}
              onMouseEnter={() => setActive(i)} onMouseLeave={() => setActive(null)} onFocus={() => setActive(i)} onBlur={() => setActive(null)}
              onClick={() => setActive(i)} className="cursor-pointer outline-none [&:focus-visible>circle]:stroke-[var(--focus)]">
              <rect x={xy[i]![0] - 20} y={top} width={40} height={H - top} fill="transparent" />
              <text x={xy[i]![0]} y={H - 10} textAnchor="middle" fontSize="11.5" fill="#5f6e88" aria-hidden="true">{p.label}</text>
              <circle cx={xy[i]![0]} cy={xy[i]![1]} r={active === i ? 6.5 : 5} fill="var(--chart-blue)" stroke="white" strokeWidth="2.5" />
            </g>
          ))}
        </svg>
        {a && active != null && (
          <div role="status" className="pointer-events-none absolute -translate-x-1/2 -translate-y-full rounded-lg bg-navy px-2.5 py-1.5 text-xs whitespace-nowrap text-white shadow-md"
            style={{ left: `${(xy[active]![0] / W) * 100}%`, top: `calc(${(xy[active]![1] / H) * 100}% - 10px)` }}>
            <span className="text-white/70">{a.label}</span> · <b className="tabular-nums">{a.display}</b>
          </div>
        )}
      </div>
      {children}
    </figure>
  );
}

function niceStep(raw: number) {
  if (raw <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(raw));
  const n = raw / p;
  return (n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10) * p;
}

export const SERIES = ["#2864f4", "#0aa890", "#df8b15", "#8856de", "#e0527a", "#5f6e88"];

/** Donut with its numbers in a legend, so the legend is the text equivalent. */
export function Donut({ segments, total, caption }: { segments: { label: string; value: number }[]; total: ReactNode; caption: string }) {
  const sum = segments.reduce((s, x) => s + x.value, 0);
  let acc = 0;
  const stops = segments.map((s, i) => {
    const from = sum ? (acc / sum) * 100 : 0;
    acc += s.value;
    const to = sum ? (acc / sum) * 100 : 0;
    return `${SERIES[i % SERIES.length]} ${from}% ${to}%`;
  });
  return (
    <div>
      <div aria-hidden="true" className="mx-auto mt-2 mb-5 grid aspect-square w-[156px] place-items-center rounded-full"
        style={{ background: sum ? `conic-gradient(${stops.join(",")})` : "#eef2f7" }}>
        <div className="grid aspect-square w-[77%] content-center rounded-full bg-white text-center">
          <span className="text-[26px] font-bold leading-none tracking-tight tabular-nums">{total}</span>
          <span className="mt-1 px-3 text-xs leading-tight text-slate-600">{caption}</span>
        </div>
      </div>
      <ul className="flex flex-col gap-2">
        {segments.map((s, i) => (
          <li key={s.label} className="flex items-center gap-2 text-sm">
            <span aria-hidden="true" className="size-2.5 flex-none rounded-full" style={{ background: SERIES[i % SERIES.length] }} />
            <span className="min-w-0 flex-1 truncate">{s.label}</span>
            <b className="tabular-nums">{s.value}</b>
            <span className="w-11 text-right text-xs text-slate-600 tabular-nums">{sum ? `${Math.round((s.value / sum) * 100)}%` : "—"}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
