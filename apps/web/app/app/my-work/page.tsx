"use client";

import { useState } from "react";
import { useSession } from "@/lib/session";
import { PageTitle } from "@/components/ui";
import { MonthAttendance, MyShiftCard } from "@/components/shift";
import { CaseList, NewCaseForm } from "@/components/hr-cases";

export default function MyWorkPage() {
  const { t, me } = useSession();
  const [v, setV] = useState(0);
  const [shift, setShift] = useState(0);
  if (!me) return null;
  return (
    <div className="grid gap-4">
      <PageTitle sub={t("work.sub")}>{t("work.title")}</PageTitle>
      <MyShiftCard onChange={() => setShift((x) => x + 1)} />
      <MonthAttendance key={`s${shift}`} userId={me.userId} />
      <CaseList key={`a${v}`} scope="assigned" title={t("case.assigned")} emptyHidden />
      <NewCaseForm onDone={() => setV((x) => x + 1)} />
      <CaseList key={`m${v}`} scope="mine" title={t("case.mine")} />
    </div>
  );
}
