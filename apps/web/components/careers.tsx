"use client";

import type { CareerSnapshot, MessageKey } from "@edu/shared";
import { useSession } from "@/lib/session";
import { Badge, useFormat } from "@/components/ui";

export const APP_TONE: Record<string, "slate" | "amber" | "blue" | "green" | "red" | "purple"> = {
  awaiting_guardian: "amber", consent_declined: "red", submitted: "blue", reviewing: "blue", interview: "purple", offered: "purple", hired: "green", rejected: "slate", withdrawn: "slate",
};
export function AppStatus({ status }: { status: string }) {
  const { t } = useSession();
  return <Badge tone={APP_TONE[status] ?? "slate"}>{t(`car.status.${status}` as MessageKey)}</Badge>;
}

export interface Vacancy {
  id: string; kind: "job" | "internship"; title: string; description: string; location: string; skills: string[]; minAge: number; paid: boolean;
  hoursPerWeek: number | null; status: "open" | "closed"; closesOn: string; employerName: string; employerId: string; applications?: number;
}

export function VacancyFacts({ v }: { v: Vacancy }) {
  const { t } = useSession();
  const f = useFormat();
  return (
    <p className="flex flex-wrap items-center gap-2 text-sm text-slate-700">
      <Badge tone={v.kind === "internship" ? "purple" : "blue"}>{t(`car.kind.${v.kind}` as MessageKey)}</Badge>
      <span>{v.employerName}</span>·<span>{v.location}</span>·<span>{t("car.minAge")} {v.minAge}+</span>
      {v.hoursPerWeek && <>·<span>{v.hoursPerWeek} {t("car.hoursWeek")}</span></>}
      ·<span>{v.paid ? t("car.paid") : t("car.unpaid")}</span>·<span>{t("car.closes")} {f.date(v.closesOn)}</span>
    </p>
  );
}

/** What an employer receives: the snapshot the student (and for minors, a guardian) agreed to send. */
export function SnapshotView({ s }: { s: CareerSnapshot }) {
  const { t } = useSession();
  const f = useFormat();
  return (
    <div className="flex flex-col gap-2 text-sm">
      <p className="font-semibold">{s.name} {s.minor && <Badge tone="amber">{t("car.minorConsented")}</Badge>}</p>
      {s.headline && <p>{s.headline}</p>}
      {s.summary && <p className="text-slate-700">{s.summary}</p>}
      {s.skills?.length > 0 && <p><span className="text-slate-600">{t("car.skills")}:</span> {s.skills.join(", ")}</p>}
      {s.languages?.length > 0 && <p><span className="text-slate-600">{t("car.languages")}:</span> {s.languages.join(", ")}</p>}
      {s.experience?.length > 0 && <ul className="list-disc pl-5">{s.experience.map((e, i) => <li key={i}>{e.title}, {e.organization} ({e.from}{e.to ? `–${e.to}` : ""})</li>)}</ul>}
      {s.credentials?.length > 0 && (
        <div><span className="text-slate-600">{t("car.sharedCredentials")}:</span>
          <ul className="list-disc pl-5">{s.credentials.map((c) => <li key={c.serial}>{c.title} · {c.serial} · {f.date(c.issuedOn)} · <a className="text-blue-700 underline" href={c.verifyUrl} target="_blank" rel="noreferrer">{t("car.verify")}</a></li>)}</ul>
        </div>
      )}
      {s.coverNote && <blockquote className="border-l-4 border-slate-200 pl-3 italic">{s.coverNote}</blockquote>}
      <p className="text-slate-600">{t("car.contact")}: {s.contactEmail ?? t("car.contactNone")}</p>
    </div>
  );
}
