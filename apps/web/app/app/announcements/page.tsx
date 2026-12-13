"use client";

import { useState } from "react";
import { useSession } from "@/lib/session";
import { PageTitle } from "@/components/ui";
import { AnnouncementForm, AnnouncementList } from "@/components/announcements";

export default function AnnouncementsPage() {
  const { t } = useSession();
  const [version, setVersion] = useState(0);
  return (
    <div className="flex flex-col gap-4">
      <PageTitle>{t("ann.title")}</PageTitle>
      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <AnnouncementList key={version} all />
        <AnnouncementForm onDone={() => setVersion((v) => v + 1)} />
      </div>
    </div>
  );
}
