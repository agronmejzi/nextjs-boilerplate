"use client";

import { createContext, useContext, type ButtonHTMLAttributes, type InputHTMLAttributes, type ReactNode, type SelectHTMLAttributes } from "react";
import Link from "next/link";
import { formatMoney } from "@edu/shared";
import { useSession } from "@/lib/session";
import { Icon, type IconName } from "./icons";

export function Button({ variant = "primary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  const styles = {
    primary: "bg-brand text-white shadow-[0_1px_2px_rgb(41_95_241/0.25)] hover:bg-brand-hover disabled:bg-blue-300 disabled:shadow-none",
    secondary: "bg-white text-slate-900 border border-line hover:bg-slate-50 hover:border-slate-300 disabled:text-slate-400",
    danger: "bg-red-700 text-white hover:bg-red-800 disabled:bg-red-300",
    ghost: "text-blue-800 hover:bg-blue-50 hover:text-blue-900",
  }[variant];
  return (
    <button
      {...props}
      className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg px-3.5 py-2 text-[13.5px] font-medium transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-brand focus-visible:ring-offset-2 disabled:cursor-not-allowed ${styles} ${className}`}
    />
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-sm">
      <span className="text-[13px] font-medium text-slate-800">{label}</span>
      {children}
      {hint && <span className="text-xs text-slate-600">{hint}</span>}
    </label>
  );
}

const inputCls = "min-h-10 rounded-lg border border-line bg-white px-3 py-2 text-sm text-slate-900 transition-colors placeholder:text-slate-400 hover:border-slate-300 focus:border-brand focus:outline-none focus:ring-2 focus:ring-brand/20 disabled:bg-slate-50 disabled:text-slate-500";

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${inputCls} ${props.className ?? ""}`} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${inputCls} pr-8 ${props.className ?? ""}`} />;
}

/** Inside a Disclosure a Card drops its own frame and title (the panel already has both), so cards never nest. */
const InPanel = createContext(false);

export function Card({ title, children, actions, className = "" }: { title?: ReactNode; children: ReactNode; actions?: ReactNode; className?: string }) {
  const inPanel = useContext(InPanel);
  if (inPanel) return <div className={`min-w-0 ${className}`}>{actions && <div className="mb-3 flex flex-wrap justify-end gap-2">{actions}</div>}{children}</div>;
  return (
    <section className={`min-w-0 rounded-[15px] border border-line bg-white p-4 shadow-sm sm:p-5 ${className}`}>
      {(title || actions) && (
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-slate-900">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

const TONES = {
  slate: "bg-slate-100 text-slate-700",
  green: "bg-[#e4f8ef] text-[#067a52]",
  amber: "bg-[#fff3df] text-[#9a5507]",
  red: "bg-red-50 text-red-800",
  blue: "bg-blue-50 text-blue-900",
  purple: "bg-[#f2ebfd] text-[#6a3cbc]",
};

export function Badge({ tone = "slate", children }: { tone?: keyof typeof TONES; children: ReactNode }) {
  return <span className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md px-2 py-0.5 text-xs font-medium ${TONES[tone]}`}>{children}</span>;
}

export function Loading() {
  const { t } = useSession();
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-slate-600">
      <span aria-hidden="true" className="size-3.5 animate-spin rounded-full border-2 border-slate-300 border-t-brand motion-reduce:animate-none" />
      {t("common.loading")}
    </p>
  );
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useSession();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-900">
      <Icon name="alert" size={18} className="text-red-700" />
      <span className="min-w-0 flex-1">{message}</span>
      {onRetry && <Button variant="secondary" onClick={onRetry}>{t("common.retry")}</Button>}
    </div>
  );
}

export function Empty({ children }: { children?: ReactNode }) {
  const { t } = useSession();
  return <p className="rounded-xl border border-dashed border-line bg-slate-50/60 px-4 py-6 text-center text-sm text-slate-600">{children ?? t("common.empty")}</p>;
}

export function Money({ cents, currency = "EUR" }: { cents: number; currency?: string }) {
  const { locale } = useSession();
  return <span className="tabular-nums">{formatMoney(cents, currency, locale === "en" ? "en-GB" : "de-DE")}</span>;
}

export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="-mx-1 overflow-x-auto px-1">
      <table className="w-full min-w-[560px] text-left text-sm">
        <thead className="border-b border-line text-[11.5px] uppercase tracking-[0.06em] text-slate-600">
          <tr>{head.map((h, i) => <th key={i} scope="col" className="px-2.5 py-2.5 font-semibold">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-line-soft [&>tr:hover]:bg-slate-50/70 [&_td]:px-2.5 [&_td]:py-2.5">{children}</tbody>
      </table>
    </div>
  );
}

export function PageTitle({ children, sub, actions }: { children: ReactNode; sub?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="mb-5 flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-[23px] font-bold leading-tight tracking-[-0.03em] text-slate-900 sm:text-[27px]">{children}</h1>
        {sub && <p className="mt-1 max-w-3xl text-[13px] text-slate-600">{sub}</p>}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/** Priority figure on a dashboard. Never shows a trend unless one is passed. */
export function KpiCard({ label, value, icon, color, footer, href, linkLabel }: {
  label: string; value: ReactNode; icon: IconName; color: string; footer?: ReactNode; href?: string | null; linkLabel?: string;
}) {
  return (
    <section className="flex min-w-0 flex-col rounded-[15px] border border-line bg-white p-4 shadow-sm sm:p-5">
      <div className="flex items-center gap-3 text-[13px] text-slate-600">
        <span className="hidden rounded-[11px] p-2 sm:flex" style={{ color, background: `${color}14` }}><Icon name={icon} /></span>
        <h2 className="min-w-0 font-medium leading-snug">{label}</h2>
      </div>
      <div className="mt-3 mb-2 text-[22px] font-bold leading-none tracking-[-0.03em] text-slate-900 tabular-nums sm:text-[27px]">{value}</div>
      <div className="mt-auto flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span className="min-w-0">{footer}</span>
        {href && <Link href={href} className="font-medium text-blue-800 hover:underline">{linkLabel}</Link>}
      </div>
    </section>
  );
}

/** Accessible tabs (arrow keys move between tabs). Panels stay mounted so unsaved input survives switching. */
export function Tabs({ tabs, value, onChange, label }: { tabs: { id: string; label: ReactNode; count?: number }[]; value: string; onChange: (id: string) => void; label: string }) {
  return (
    <div role="tablist" aria-label={label} className="flex max-w-full gap-1 overflow-x-auto rounded-xl border border-line bg-white p-1 shadow-sm"
      onKeyDown={(e) => {
        const i = tabs.findIndex((x) => x.id === value);
        const n = e.key === "ArrowRight" ? i + 1 : e.key === "ArrowLeft" ? i - 1 : null;
        if (n === null) return;
        e.preventDefault();
        const next = tabs[(n + tabs.length) % tabs.length]!;
        onChange(next.id);
        (e.currentTarget.querySelector(`#tab-${next.id}`) as HTMLElement | null)?.focus();
      }}>
      {tabs.map((x) => (
        <button key={x.id} id={`tab-${x.id}`} type="button" role="tab" aria-selected={value === x.id} aria-controls={`panel-${x.id}`} tabIndex={value === x.id ? 0 : -1}
          onClick={() => onChange(x.id)}
          className={`flex min-h-9 items-center gap-2 whitespace-nowrap rounded-lg px-3 text-[13.5px] font-medium transition-colors ${value === x.id ? "bg-brand text-white" : "text-slate-700 hover:bg-slate-100"}`}>
          {x.label}
          {x.count != null && <span className={`rounded-md px-1.5 text-xs tabular-nums ${value === x.id ? "bg-white/20" : "bg-slate-100 text-slate-700"}`}>{x.count}</span>}
        </button>
      ))}
    </div>
  );
}

export function TabPanel({ id, active, children }: { id: string; active: string; children: ReactNode }) {
  return <div role="tabpanel" id={`panel-${id}`} aria-labelledby={`tab-${id}`} hidden={active !== id} className={active === id ? "flex flex-col gap-4" : "hidden"}>{children}</div>;
}

/** A labelled panel that opens on demand (forms that are secondary to a list). Stays mounted while closed. */
export function Disclosure({ title, icon = "plus", children, defaultOpen = false }: { title: ReactNode; icon?: IconName; children: ReactNode; defaultOpen?: boolean }) {
  return (
    <details open={defaultOpen} className="group min-w-0 rounded-[15px] border border-line bg-white shadow-sm [&[open]>summary]:border-b [&[open]>summary]:border-line-soft">
      <summary className="flex min-h-12 cursor-pointer list-none items-center gap-3 rounded-[15px] px-4 py-3 text-[15px] font-semibold text-slate-900 hover:bg-slate-50 sm:px-5 [&::-webkit-details-marker]:hidden">
        <span className="grid size-8 place-items-center rounded-lg bg-blue-50 text-blue-800"><Icon name={icon} size={17} /></span>
        <span className="min-w-0 flex-1">{title}</span>
        <Icon name="chevronDown" size={18} className="text-slate-500 transition-transform group-open:rotate-180" />
      </summary>
      <div className="p-4 sm:p-5"><InPanel.Provider value={true}>{children}</InPanel.Provider></div>
    </details>
  );
}

/**
 * Albanian month names. Chrome ships trimmed ICU data without Albanian, so
 * "sq" dates are formatted here instead of relying on Intl in the browser.
 */
const SQ_MONTHS = ["jan", "shk", "mar", "pri", "maj", "qer", "korr", "gush", "sht", "tet", "nën", "dhj"];
const SQ_DAYS = ["e diel", "e hënë", "e martë", "e mërkurë", "e enjte", "e premte", "e shtunë"];
const SQ_MONTHS_LONG = ["janar", "shkurt", "mars", "prill", "maj", "qershor", "korrik", "gusht", "shtator", "tetor", "nëntor", "dhjetor"];

function zonedParts(iso: string, tz: string) {
  const p = Object.fromEntries(
    new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
      .formatToParts(new Date(iso)).map((x) => [x.type, x.value]),
  );
  return { y: p.year, m: Number(p.month), d: Number(p.day), hm: `${p.hour}:${p.minute}` };
}

export function useFormat() {
  const { locale } = useSession();
  const loc = locale === "de" ? "de-DE" : "en-GB";
  const sqDate = (y: string, m: number, d: number) => `${d} ${SQ_MONTHS[m - 1]} ${y}`;
  return {
    dateTime: (iso: string, tz = "Europe/Belgrade") => {
      if (locale === "sq") { const p = zonedParts(iso, tz); return `${sqDate(p.y, p.m, p.d)}, ${p.hm}`; }
      return new Intl.DateTimeFormat(loc, { timeZone: tz, dateStyle: "medium", timeStyle: "short" }).format(new Date(iso));
    },
    time: (iso: string, tz = "Europe/Belgrade") => {
      if (locale === "sq") return zonedParts(iso, tz).hm;
      return new Intl.DateTimeFormat(loc, { timeZone: tz, hour: "2-digit", minute: "2-digit" }).format(new Date(iso));
    },
    /** "2026-12" as a short month and year: "dhj 26" / "Dec 26". */
    shortMonth: (ym: string) => {
      const [y, m] = ym.split("-");
      if (locale === "sq") return `${SQ_MONTHS[Number(m) - 1]} ${y!.slice(2)}`;
      return new Intl.DateTimeFormat(loc, { month: "short", year: "2-digit", timeZone: "UTC" }).format(new Date(`${ym}-01T00:00:00Z`));
    },
    date: (isoDate: string) => {
      if (locale === "sq") { const [y, m, d] = isoDate.split("-"); return sqDate(y!, Number(m), Number(d)); }
      return new Intl.DateTimeFormat(loc, { dateStyle: "medium", timeZone: "UTC" }).format(new Date(`${isoDate}T00:00:00Z`));
    },
    minutes: (m: number) => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`,
    /** Minutes as decimal hours with the locale's separator: 165 -> "2,75" (sq) / "2.75" (en). */
    hours: (m: number) => { const v = (m / 60).toFixed(2); return locale === "en" ? v : v.replace(".", ","); },
    /** "2026-12-14" -> "E hënë, 14 dhjetor 2026" / "Monday, 14 December 2026". */
    longDate: (isoDate: string) => {
      const d = new Date(`${isoDate}T12:00:00Z`);
      if (locale === "sq") {
        const [y, m, day] = isoDate.split("-");
        const w = SQ_DAYS[d.getUTCDay()]!;
        return `${w[0]!.toUpperCase()}${w.slice(1)}, ${Number(day)} ${SQ_MONTHS_LONG[Number(m) - 1]} ${y}`;
      }
      return new Intl.DateTimeFormat(loc, { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "UTC" }).format(d);
    },
    /** "2026-12" -> "Dhj" / "Dec" (chart axes). */
    monthAbbr: (ym: string) => {
      const m = Number(ym.split("-")[1]);
      if (locale === "sq") { const s = SQ_MONTHS[m - 1]!; return s[0]!.toUpperCase() + s.slice(1); }
      return new Intl.DateTimeFormat(loc, { month: "short", timeZone: "UTC" }).format(new Date(`${ym}-01T00:00:00Z`));
    },
    /** "2027-01" -> "janar 2027" / "January 2027". */
    month: (ym: string) => {
      const [y, m] = ym.split("-");
      if (locale === "sq") return `${SQ_MONTHS_LONG[Number(m) - 1]} ${y}`;
      return new Intl.DateTimeFormat(loc, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${ym}-01T00:00:00Z`));
    },
  };
}
