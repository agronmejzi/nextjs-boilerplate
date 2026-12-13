"use client";

import { useApi, useSession } from "@/lib/session";
import { MyCertificates } from "@/components/certificates";
import { Empty, ErrorBox, Loading, PageTitle } from "@/components/ui";
import { StudentInfoCenter } from "@/components/infocenter";
import { LearningRecord } from "@/components/learning";
import { AnnouncementList } from "@/components/announcements";

/** Student portal: today's classes, assignments, quizzes, grades and materials. */
export default function StudentPage() {
  const { t, me } = useSession();
  const mine = useApi<{ studentId: string | null }>("/v1/me/student");
  return (
    <div>
      <PageTitle sub={me?.fullName}>{t("my.title")}</PageTitle>
      {mine.loading && <Loading />}
      {mine.error && <ErrorBox message={mine.error} onRetry={mine.reload} />}
      {mine.data && !mine.data.studentId && <Empty>{t("my.notStudent")}</Empty>}
      {mine.data?.studentId && (
        <div className="grid gap-4 lg:grid-cols-[1fr_380px]">
          <LearningRecord studentId={mine.data.studentId} canSubmit />
          <div className="flex flex-col gap-4">
            <StudentInfoCenter studentId={mine.data.studentId} />
            <MyCertificates studentId={mine.data.studentId} />
            <AnnouncementList />
          </div>
        </div>
      )}
    </div>
  );
}
