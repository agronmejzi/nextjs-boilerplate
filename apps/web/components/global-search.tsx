"use client";

/**
 * Header search (brief v2 section 6). Ctrl/Cmd+K opens it. It searches the pages this user can open (the same
 * list as the sidebar) and, only with students.read, students through the existing tenant-scoped /v1/students?q=
 * endpoint (typed query, at least 2 characters, first 6 rows, name and number only). Nothing is preloaded.
 */
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import type { MessageKey, StudentSummary } from "@edu/shared";
import { api } from "@/lib/api";
import { useSession } from "@/lib/session";
import { Icon, type IconName } from "./icons";

export interface SearchPage { href: string; label: string; group: string; icon: IconName }
interface Hit { id: string; href: string; title: string; sub: string; icon: IconName; kind: "page" | "student" }

const norm = (s: string) => s.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");

export function GlobalSearch({ pages }: { pages: SearchPage[] }) {
  const { t, can } = useSession();
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [students, setStudents] = useState<{ q: string; rows: StudentSummary[] } | null>(null);
  const [state, setState] = useState<"idle" | "loading" | "error">("idle");
  const trigger = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const listId = useId();
  const canStudents = can("students.read");
  const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

  const close = useCallback(() => { setOpen(false); setQ(""); setStudents(null); setState("idle"); trigger.current?.focus(); }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen(true); }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  useEffect(() => { if (open) input.current?.focus(); }, [open]);

  // Students: debounced, typed query only.
  const needle = q.trim();
  useEffect(() => {
    if (!open || !canStudents || needle.length < 2) { setStudents(null); setState("idle"); return; }
    setState("loading");
    const h = setTimeout(() => {
      api<{ items: StudentSummary[] } | StudentSummary[]>(`/v1/students?page=1&pageSize=6&q=${encodeURIComponent(needle)}`)
        // An API older than V2.1 returns a plain array.
        .then((r) => { setStudents({ q: needle, rows: Array.isArray(r) ? r.slice(0, 6) : r.items }); setState("idle"); })
        .catch(() => setState("error"));
    }, 250);
    return () => clearTimeout(h);
  }, [open, canStudents, needle]);

  const hits = useMemo<Hit[]>(() => {
    const n = norm(needle);
    const pageHits = pages
      .filter((p) => !n || norm(`${p.label} ${p.group}`).includes(n))
      .slice(0, n ? 8 : 6)
      .map((p) => ({ id: `p:${p.href}`, href: p.href, title: p.label, sub: p.group, icon: p.icon, kind: "page" as const }));
    const studentHits = (students && students.q === needle ? students.rows : []).map((s) => ({
      id: `s:${s.id}`, href: `/app/students/${s.id}`, title: `${s.firstName} ${s.lastName}`, sub: s.studentNumber, icon: "cap" as IconName, kind: "student" as const,
    }));
    return [...pageHits, ...studentHits];
  }, [pages, needle, students]);
  useEffect(() => { setActive(0); }, [needle, hits.length]);

  const go = (h: Hit | undefined) => { if (!h) return; close(); router.push(h.href); };
  const optionId = (i: number) => `${listId}-o${i}`;
  const pageHits = hits.filter((h) => h.kind === "page");
  const studentHits = hits.filter((h) => h.kind === "student");
  const shortcut = isMac ? "⌘K" : "Ctrl K";

  const row = (h: Hit) => {
    const i = hits.indexOf(h);
    return (
      <li key={h.id} id={optionId(i)} role="option" aria-selected={i === active}
        onMouseEnter={() => setActive(i)} onMouseDown={(e) => e.preventDefault()} onClick={() => go(h)}
        className={`flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2.5 ${i === active ? "bg-blue-50 text-blue-900" : "text-slate-800"}`}>
        <span aria-hidden="true" className="grid size-8 flex-none place-items-center rounded-lg bg-slate-100 text-slate-600"><Icon name={h.icon} size={17} /></span>
        <span className="min-w-0 flex-1">
          <span className="block truncate text-sm font-medium">{h.title}</span>
          <span className="block truncate text-xs text-slate-600">{h.sub}</span>
        </span>
        {i === active && <Icon name="chevronRight" size={16} className="text-slate-400" />}
      </li>
    );
  };

  return (
    <>
      <button ref={trigger} type="button" onClick={() => setOpen(true)} aria-label={`${t("search.open")} (${shortcut})`} aria-haspopup="dialog"
        className="grid size-10 flex-none place-items-center rounded-lg text-slate-700 hover:bg-slate-100 lg:flex lg:min-h-10 lg:w-full lg:max-w-[440px] lg:items-center lg:gap-2.5 lg:border lg:border-line lg:bg-slate-50 lg:px-3 lg:text-left lg:text-sm lg:text-slate-500 lg:hover:border-slate-300 lg:hover:bg-white">
        <Icon name="search" size={18} />
        <span className="hidden min-w-0 flex-1 truncate lg:inline">{canStudents ? t("search.placeholder") : t("search.placeholderModules")}</span>
        <kbd className="hidden rounded border border-line bg-white px-1.5 py-0.5 font-sans text-[11px] text-slate-500 lg:inline">{shortcut}</kbd>
      </button>
      {open && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-navy/40 p-2 pt-[8vh] sm:p-4 sm:pt-[12vh]" onMouseDown={(e) => { if (e.target === e.currentTarget) close(); }}>
          <div role="dialog" aria-modal="true" aria-label={canStudents ? t("search.title") : t("search.titleModules")}
            className="flex max-h-[80vh] w-full max-w-[600px] flex-col overflow-hidden rounded-2xl border border-line bg-white shadow-2xl"
            onKeyDown={(e) => {
              if (e.key === "Escape") { e.preventDefault(); close(); }
              else if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => (hits.length ? (a + 1) % hits.length : 0)); }
              else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => (hits.length ? (a - 1 + hits.length) % hits.length : 0)); }
              else if (e.key === "Enter") { e.preventDefault(); go(hits[active]); }
              else if (e.key === "Tab") e.preventDefault(); // focus stays in the field; arrows move through results
            }}>
            <div className="flex items-center gap-2 border-b border-line px-3">
              <Icon name="search" size={18} className="flex-none text-slate-500" />
              <input ref={input} role="combobox" aria-expanded="true" aria-controls={listId} aria-autocomplete="list"
                aria-activedescendant={hits[active] ? optionId(active) : undefined}
                aria-label={canStudents ? t("search.title") : t("search.titleModules")}
                value={q} onChange={(e) => setQ(e.target.value)} placeholder={canStudents ? t("search.placeholder") : t("search.placeholderModules")}
                className="min-h-14 min-w-0 flex-1 bg-transparent text-[15px] text-slate-900 outline-none placeholder:text-slate-400 focus-visible:outline-none" style={{ outline: "none", boxShadow: "none" }} />
              <button type="button" onClick={close} className="rounded-md border border-line px-2 py-1 text-xs text-slate-600 hover:bg-slate-50">Esc</button>
            </div>
            <div className="overflow-y-auto p-2">
              <ul id={listId} role="listbox" aria-label={t("search.results")} className="flex flex-col">
                {pageHits.length > 0 && <li role="presentation" className="px-3 pt-1 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{t("search.pages")}</li>}
                {pageHits.map(row)}
                {studentHits.length > 0 && <li role="presentation" className="px-3 pt-3 pb-1 text-[11px] font-semibold uppercase tracking-wide text-slate-500">{t("nav.students" as MessageKey)}</li>}
                {studentHits.map(row)}
              </ul>
              <p role="status" className="px-3 py-2 text-xs text-slate-600">
                {state === "loading" ? t("search.loading")
                  : state === "error" ? t("search.error")
                  : !hits.length ? t("search.none")
                  : canStudents && needle.length < 2 ? t("search.hintStudents")
                  : !canStudents ? t("search.modulesOnly") : ""}
              </p>
            </div>
            <div className="hidden items-center gap-4 border-t border-line px-4 py-2 text-[11.5px] text-slate-500 sm:flex">
              <span><kbd className="font-sans">↑ ↓</kbd> {t("search.kMove")}</span><span><kbd className="font-sans">Enter</kbd> {t("search.kOpen")}</span><span><kbd className="font-sans">Esc</kbd> {t("search.kClose")}</span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
