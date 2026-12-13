"use client";

import { useState } from "react";
import { api } from "@/lib/api";
import { useApi, useSession } from "@/lib/session";
import { Badge, Button, Card, ErrorBox, useFormat } from "@/components/ui";

interface Offer { id: string; status: string; localDate: string; startsAt: string; endsAt: string; groupName: string; roomName: string; originalTeacher: string }

/** Classes a teacher is asked to cover (requirement 28). Shows the class only, never why the colleague is away. */
export function SubstitutionOffers() {
  const { t } = useSession();
  const fmt = useFormat();
  const offers = useApi<Offer[]>("/v1/me/substitution-offers");
  const [error, setError] = useState<string | null>(null);
  const respond = async (id: string, accept: boolean) => {
    setError(null);
    try { await api(`/v1/substitutions/${id}/respond`, { body: { accept } }); offers.reload(); } catch (e) { setError((e as Error).message); }
  };
  if (!offers.data || offers.data.length === 0) return null;
  return (
    <div className="mb-4">
      <Card title={t("sub.offersTitle")}>
        <ul className="divide-y divide-slate-200 text-sm">
          {offers.data.map((o) => (
            <li key={o.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
              <span><span className="font-semibold">{o.groupName}</span> · {fmt.date(o.localDate)} {fmt.time(o.startsAt)}–{fmt.time(o.endsAt)} · {o.roomName} · {t("sub.insteadOf")} {o.originalTeacher}</span>
              {o.status === "proposed" ? (
                <span className="flex gap-2">
                  <Button onClick={() => void respond(o.id, true)}>{t("sub.accept")}</Button>
                  <Button variant="secondary" onClick={() => void respond(o.id, false)}>{t("sub.decline")}</Button>
                </span>
              ) : <Badge tone="green">{t("sub.status.confirmed")}</Badge>}
            </li>
          ))}
        </ul>
        {error && <ErrorBox message={error} />}
      </Card>
    </div>
  );
}
