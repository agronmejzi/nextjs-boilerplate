import { many, type Database } from './db';
import { flagForgottenStop } from './services/teaching';
import { deliverQueued, drainOutbox, runNotificationScans } from './services/notifications';
import type { MessagingProvider } from './messaging';
import { runUnconfirmedScan } from './services/campus';
import { runDailyReports } from './services/infocenter';
import { runHrReminders } from './services/hr-automation';
import { runLeadReminders } from './services/admissions';
import { runSupportScans } from './services/support';
import { runCertificateReminders } from './services/certificates';
import { runInventoryDigests } from './services/assets';
import { runTaskReminders, runWeeklyTaskReports } from './services/tasks';
import { runQualityScan } from './services/quality';
import { runMorningReports } from './services/morning-report';
import { runSubscriptionBilling } from './services/billing';

/** Flags forgotten stops across tenants; each session is updated inside its own tenant context. */
export async function runExceptionScan(database: Database, now: Date): Promise<number> {
  const open = await database.withUser(null, (db) => many<{ id: string; org_id: string }>(db, `SELECT * FROM open_teaching_sessions()`));
  let flagged = 0;
  for (const s of open) {
    const hit = await database.withTenant({ orgId: s.org_id, userId: null }, (db) => flagForgottenStop(db, s.id, now));
    if (hit) flagged++;
  }
  return flagged;
}

/** One worker tick: exception scan, missed-session and escalation scans, outbox fan-out, then delivery. */
export async function workerTick(database: Database, now: Date, provider?: MessagingProvider) {
  const flagged = await runExceptionScan(database, now);
  const scans = await runNotificationScans(database, now);
  const unconfirmed = await runUnconfirmedScan(database, now);
  const dailyReports = await runDailyReports(database, now);
  const hrReminders = await runHrReminders(database, now);
  const leadReminders = await runLeadReminders(database, now);
  const supportScans = await runSupportScans(database, now);
  const certificateReminders = await runCertificateReminders(database, now);
  const inventoryDigests = await runInventoryDigests(database, now);
  const taskReminders = await runTaskReminders(database, now);
  const taskReports = await runWeeklyTaskReports(database, now);
  const qualitySurveys = await runQualityScan(database, now);
  const morningReports = await runMorningReports(database, now);
  const subscriptions = await runSubscriptionBilling(database, now);
  const processed = await drainOutbox(database, now);
  const delivered = await deliverQueued(database, now, provider);
  return { flagged, ...scans, unconfirmed, dailyReports, hrReminders, leadReminders, supportScans, certificateReminders, inventoryDigests, taskReminders, taskReports, qualitySurveys, morningReports, subscriptions, processed, delivered };
}
