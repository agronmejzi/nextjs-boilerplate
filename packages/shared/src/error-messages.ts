/**
 * DEF-11: API errors shown in the user's language. The API keeps a stable `error.code` (and English `message` for
 * logs and integrations); the clients translate by code. Codes without a specific text get a generic text for their
 * HTTP status, and the code itself is always shown so support can identify the exact error.
 */
import type { Locale } from './i18n';

type T3 = { sq: string; en: string; de: string };

const SPECIFIC: Record<string, T3> = {
  forbidden: { sq: 'Nuk keni leje për këtë veprim.', en: 'You do not have permission for this action.', de: 'Sie haben keine Berechtigung für diese Aktion.' },
  not_found: { sq: 'Nuk u gjet, ose nuk keni qasje në të.', en: 'Not found, or you do not have access to it.', de: 'Nicht gefunden oder kein Zugriff.' },
  unauthenticated: { sq: 'Seanca ka përfunduar. Hyni përsëri.', en: 'Your session has ended. Please sign in again.', de: 'Ihre Sitzung ist abgelaufen. Bitte erneut anmelden.' },
  invalid_credentials: { sq: 'Email-i ose fjalëkalimi është i pasaktë.', en: 'Email or password is incorrect.', de: 'E-Mail oder Passwort ist falsch.' },
  account_locked: { sq: 'Shumë tentativa të gabuara për këtë llogari. Provoni përsëri pas 15 minutash.', en: 'Too many failed attempts for this account. Try again in 15 minutes.', de: 'Zu viele Fehlversuche für dieses Konto. In 15 Minuten erneut versuchen.' },
  rate_limited: { sq: 'Shumë tentativa. Provoni përsëri pas pak.', en: 'Too many attempts. Try again shortly.', de: 'Zu viele Versuche. Bitte gleich erneut versuchen.' },
  demo_account_disabled: { sq: 'Llogaritë demo janë të çaktivizuara në këtë mjedis.', en: 'Demo accounts are disabled in this environment.', de: 'Demo-Konten sind in dieser Umgebung deaktiviert.' },
  mfa_required: { sq: 'Shkruani kodin nga aplikacioni i verifikimit.', en: 'Enter the code from your authenticator app.', de: 'Geben Sie den Code aus Ihrer Authenticator-App ein.' },
  mfa_enrollment_required: { sq: 'Aktivizoni verifikimin me dy hapa para se të vazhdoni.', en: 'Set up two-step sign-in before continuing.', de: 'Richten Sie die Zwei-Faktor-Anmeldung ein, bevor Sie fortfahren.' },
  mfa_required_outside_demo: { sq: 'Verifikimi me dy hapa nuk mund të fiket jashtë demos.', en: 'Two-step sign-in cannot be turned off outside a demo.', de: 'Die Zwei-Faktor-Anmeldung kann außerhalb einer Demo nicht abgeschaltet werden.' },
  invalid_code: { sq: 'Kodi nuk është i vlefshëm.', en: 'The code is not valid.', de: 'Der Code ist ungültig.' },
  invalid_or_expired_link: { sq: 'Lidhja është e pavlefshme, e përdorur ose e skaduar. Kërkoni një të re nga shkolla.', en: 'This link is invalid, already used or expired. Ask the school for a new one.', de: 'Dieser Link ist ungültig, bereits benutzt oder abgelaufen. Bitten Sie die Schule um einen neuen.' },
  validation_failed: { sq: 'Disa fusha nuk janë të vlefshme.', en: 'Some fields are invalid.', de: 'Einige Felder sind ungültig.' },
  invalid_json: { sq: 'Kërkesa nuk është e vlefshme.', en: 'The request is not valid.', de: 'Die Anfrage ist ungültig.' },
  duplicate: { sq: 'Ky regjistrim ekziston tashmë.', en: 'This record already exists.', de: 'Dieser Eintrag existiert bereits.' },
  duplicate_name: { sq: 'Ky emër ekziston tashmë.', en: 'This name already exists.', de: 'Dieser Name existiert bereits.' },
  duplicate_code: { sq: 'Ky kod ekziston tashmë.', en: 'This code already exists.', de: 'Dieses Kürzel existiert bereits.' },
  possible_duplicate: { sq: 'Mund të ekzistojë një student me të njëjtat të dhëna. Konfirmoni për ta krijuar.', en: 'A student with the same details may already exist. Confirm to create anyway.', de: 'Möglicherweise existiert bereits ein Lernender mit diesen Angaben. Zum Anlegen bestätigen.' },
  already_enrolled: { sq: 'Studenti është tashmë i regjistruar në këtë grup.', en: 'The student is already enrolled in this group.', de: 'Bereits in dieser Gruppe eingeschrieben.' },
  already_member: { sq: 'Ky person e ka tashmë këtë rol në shkollë.', en: 'This person already has this role in the school.', de: 'Diese Person hat diese Rolle bereits.' },
  campus_required: { sq: 'Zgjidhni të paktën një kampus ose “të gjitha kampuset”.', en: 'Choose at least one campus or “all campuses”.', de: 'Wählen Sie mindestens einen Standort oder „alle Standorte“.' },
  invalid_timezone: { sq: 'Zonë kohore e panjohur.', en: 'Unknown time zone.', de: 'Unbekannte Zeitzone.' },
  group_full: { sq: 'Grupi është plot.', en: 'The group is full.', de: 'Die Gruppe ist voll.' },
  schedule_conflict: { sq: 'Salla ose mësuesi është i zënë në atë kohë.', en: 'The room or teacher is already booked at that time.', de: 'Raum oder Lehrkraft ist zu dieser Zeit belegt.' },
  overlapping_request: { sq: 'Kjo kërkesë mbivendoset me një kërkesë tjetër.', en: 'This request overlaps another request.', de: 'Dieser Antrag überschneidet sich mit einem anderen.' },
  spans_years: { sq: 'Kjo kërkesë kalon vitin e ri.', en: 'This request crosses the new year.', de: 'Dieser Antrag reicht über den Jahreswechsel.' },
  insufficient_balance: { sq: 'Bilanci nuk mjafton.', en: 'The balance is not sufficient.', de: 'Das Guthaben reicht nicht aus.' },
  overpayment: { sq: 'Shuma është më e madhe se borxhi i mbetur.', en: 'The amount is more than the remaining balance.', de: 'Der Betrag übersteigt den offenen Saldo.' },
  period_locked: { sq: 'Ky muaj është i mbyllur.', en: 'This month is locked.', de: 'Dieser Monat ist gesperrt.' },
  plan_limit: { sq: 'Plani aktual nuk e lejon këtë. Kërkoni ndryshimin e planit.', en: 'The current plan does not allow this. Ask for a plan change.', de: 'Der aktuelle Tarif erlaubt das nicht. Bitte Tarifwechsel anfragen.' },
  module_not_enabled: { sq: 'Ky modul nuk është pjesë e abonimit të shkollës.', en: 'This module is not part of the school\'s subscription.', de: 'Dieses Modul ist nicht im Abonnement der Schule enthalten.' },
  org_required: { sq: 'Zgjidhni institucionin.', en: 'Select an institution.', de: 'Wählen Sie eine Einrichtung.' },
  employer_scope: { sq: 'Llogaritë e punëdhënësve përdorin vetëm qendrën e karrierës.', en: 'Employer accounts can use only the career center.', de: 'Arbeitgeberkonten können nur das Karrierezentrum nutzen.' },
  draft_stale: { sq: 'Të dhënat kanë ndryshuar që nga gjenerimi i draftit. Gjeneroni përsëri ose rishikoni ndryshimet.', en: 'The inputs changed after this draft was generated. Generate again or review the changes.', de: 'Die Eingaben haben sich seit der Erstellung des Entwurfs geändert. Neu erstellen oder Änderungen prüfen.' },
  review_required: { sq: 'Rishikoni draftin para publikimit.', en: 'Review the draft before publishing.', de: 'Prüfen Sie den Entwurf vor der Veröffentlichung.' },
  leave_conflict: { sq: 'Mësuesi ka leje të miratuar në këtë kohë.', en: 'The teacher has approved leave at this time.', de: 'Die Lehrkraft hat zu dieser Zeit genehmigten Urlaub.' },
  network: { sq: 'Serveri nuk arrihet. Kontrolloni lidhjen dhe provoni përsëri.', en: 'Cannot reach the server. Check your connection and try again.', de: 'Server nicht erreichbar. Verbindung prüfen und erneut versuchen.' },
  internal: { sq: 'Ndodhi një gabim i papritur.', en: 'Unexpected error.', de: 'Unerwarteter Fehler.' },
};

const BY_STATUS: Record<number, T3> = {
  400: { sq: 'Kërkesa nuk mund të pranohet: kontrolloni të dhënat.', en: 'The request cannot be accepted: check the details.', de: 'Die Anfrage kann nicht angenommen werden: Angaben prüfen.' },
  401: SPECIFIC.unauthenticated!,
  403: SPECIFIC.forbidden!,
  404: SPECIFIC.not_found!,
  409: { sq: 'Veprimi bie ndesh me gjendjen aktuale të të dhënave.', en: 'The action conflicts with the current state of the data.', de: 'Die Aktion widerspricht dem aktuellen Datenstand.' },
  429: SPECIFIC.rate_limited!,
  500: SPECIFIC.internal!,
};

/**
 * The text for an API error in the given language. English keeps the server's (more detailed) message when there is no
 * specific text; other languages never show the English server text. The code is appended for support.
 */
export function errorText(locale: Locale, code: string, status: number, serverMessage?: string): string {
  const specific = SPECIFIC[code];
  const base = specific?.[locale]
    ?? (locale === 'en' && serverMessage ? serverMessage : (BY_STATUS[status] ?? BY_STATUS[status >= 500 ? 500 : 400]!)[locale]);
  return code && code !== 'http_error' ? `${base} (${code})` : base;
}

export const ERROR_CODES_TRANSLATED = Object.keys(SPECIFIC);
