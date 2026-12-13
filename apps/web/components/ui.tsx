"use client";

import type { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes } from "react";
import { formatMoney } from "@edu/shared";
import { useSession } from "@/lib/session";

export function Button({ variant = "primary", className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "primary" | "secondary" | "danger" | "ghost" }) {
  const styles = {
    primary: "bg-blue-700 text-white hover:bg-blue-800 disabled:bg-blue-300",
    secondary: "bg-white text-slate-900 border border-slate-300 hover:bg-slate-50 disabled:text-slate-400",
    danger: "bg-red-700 text-white hover:bg-red-800 disabled:bg-red-300",
    ghost: "text-blue-800 hover:underline",
  }[variant];
  return (
    <button
      {...props}
      className={`inline-flex items-center justify-center gap-2 rounded-md px-3 py-2 text-sm font-medium focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2 disabled:cursor-not-allowed ${styles} ${className}`}
    />
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: string }) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-medium text-slate-800">{label}</span>
      {children}
      {hint && <span className="text-xs text-slate-600">{hint}</span>}
    </label>
  );
}

const inputCls = "rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-blue-600 focus:outline-none focus:ring-1 focus:ring-blue-600";

export function Input(props: InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={`${inputCls} ${props.className ?? ""}`} />;
}

export function Select(props: SelectHTMLAttributes<HTMLSelectElement>) {
  return <select {...props} className={`${inputCls} ${props.className ?? ""}`} />;
}

export function Card({ title, children, actions }: { title?: ReactNode; children: ReactNode; actions?: ReactNode }) {
  return (
    <section className="rounded-lg border border-slate-200 bg-white p-4 shadow-sm">
      {(title || actions) && (
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          {title && <h2 className="text-base font-semibold text-slate-900">{title}</h2>}
          {actions}
        </div>
      )}
      {children}
    </section>
  );
}

export function Badge({ tone = "slate", children }: { tone?: "slate" | "green" | "amber" | "red" | "blue" | "purple"; children: ReactNode }) {
  const map = {
    slate: "bg-slate-100 text-slate-800",
    green: "bg-green-100 text-green-900",
    amber: "bg-amber-100 text-amber-900",
    red: "bg-red-100 text-red-900",
    blue: "bg-blue-100 text-blue-900",
    purple: "bg-purple-100 text-purple-900",
  };
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${map[tone]}`}>{children}</span>;
}

export function Loading() {
  const { t } = useSession();
  return <p role="status" className="text-sm text-slate-600">{t("common.loading")}</p>;
}

export function ErrorBox({ message, onRetry }: { message: string; onRetry?: () => void }) {
  const { t } = useSession();
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-red-200 bg-red-50 p-3 text-sm text-red-900">
      <span>{message}</span>
      {onRetry && <Button variant="secondary" onClick={onRetry}>{t("common.retry")}</Button>}
    </div>
  );
}

export function Empty({ children }: { children?: ReactNode }) {
  const { t } = useSession();
  return <p className="text-sm text-slate-600">{children ?? t("common.empty")}</p>;
}

export function Money({ cents, currency = "EUR" }: { cents: number; currency?: string }) {
  const { locale } = useSession();
  return <span className="tabular-nums">{formatMoney(cents, currency, locale === "en" ? "en-GB" : "de-DE")}</span>;
}

export function Table({ head, children }: { head: ReactNode[]; children: ReactNode }) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[560px] text-left text-sm">
        <thead className="border-b border-slate-200 text-xs uppercase tracking-wide text-slate-600">
          <tr>{head.map((h, i) => <th key={i} scope="col" className="px-2 py-2 font-semibold">{h}</th>)}</tr>
        </thead>
        <tbody className="divide-y divide-slate-100">{children}</tbody>
      </table>
    </div>
  );
}

export function PageTitle({ children, sub }: { children: ReactNode; sub?: ReactNode }) {
  return (
    <div className="mb-4">
      <h1 className="text-xl font-bold text-slate-900">{children}</h1>
      {sub && <p className="text-sm text-slate-600">{sub}</p>}
    </div>
  );
}

/**
 * Albanian month names. Chrome ships trimmed ICU data without Albanian, so
 * "sq" dates are formatted here instead of relying on Intl in the browser.
 */
const SQ_MONTHS = ["jan", "shk", "mar", "pri", "maj", "qer", "korr", "gush", "sht", "tet", "nën", "dhj"];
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
    /** "2027-01" -> "janar 2027" / "January 2027". */
    month: (ym: string) => {
      const [y, m] = ym.split("-");
      if (locale === "sq") return `${SQ_MONTHS_LONG[Number(m) - 1]} ${y}`;
      return new Intl.DateTimeFormat(loc, { month: "long", year: "numeric", timeZone: "UTC" }).format(new Date(`${ym}-01T00:00:00Z`));
    },
  };
}
