"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";
import { useSession } from "@/lib/session";
import { Loading } from "@/components/ui";

/** Sends each role to its next action. */
export default function AppHome() {
  const { can } = useSession();
  const router = useRouter();
  useEffect(() => {
    const target = can("sessions.operate_own") ? "/app/teacher"
      : can("teaching.approve") && !can("students.write") ? "/app/approvals"
      : can("finance.write") ? "/app/finance"
      : can("students.write") ? "/app/students"
      : can("timeline.read_linked") ? "/app/guardian"
      : "/app/inbox";
    router.replace(target);
  }, [can, router]);
  return <Loading />;
}
