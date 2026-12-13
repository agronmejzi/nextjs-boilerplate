/**
 * Offline planner: maps a question in Albanian or English to one scoped query
 * with keyword rules and simple date phrases. Used when no language model is
 * configured, and as the fallback when the model is unavailable. It never
 * guesses missing details for actions; for room availability it asks.
 */
import type { AssistantResult, AssistantTool } from '@edu/shared';
import { addDays, monthStart } from './tools';

export interface Plan { tool: AssistantTool; input: Record<string, unknown> }

const MONTHS: Record<string, number> = {
  janar: 1, shkurt: 2, mars: 3, prill: 4, maj: 5, qershor: 6, korrik: 7, gusht: 8, shtator: 9, tetor: 10, nëntor: 11, nentor: 11, dhjetor: 12,
  january: 1, february: 2, march: 3, april: 4, may: 5, june: 6, july: 7, august: 8, september: 9, october: 10, november: 11, december: 12,
};

function monthEnd(start: string) {
  return addDays(monthStart(addDays(start, 32)), -1);
}

/** Period phrases: explicit dates, "this/last month", a month name, "last N months/days". */
export function parsePeriod(q: string, today: string): { from?: string; to?: string } {
  const dates = q.match(/\d{4}-\d{2}-\d{2}/g);
  if (dates && dates.length >= 2) return { from: dates[0], to: dates[1] };
  if (/(muajin e kaluar|muaji i kaluar|last month|previous month)/.test(q)) {
    const from = monthStart(today, 1);
    return { from, to: monthEnd(from) };
  }
  if (/(këtë muaj|kete muaj|ky muaj|this month)/.test(q)) return { from: monthStart(today), to: today };
  const lastN = q.match(/(\d+)\s*(muajt?|muaj|months?)/);
  if (lastN) return { from: monthStart(today, Number(lastN[1]) - 1), to: today };
  const lastDays = q.match(/(?:(?:e fundit|last|past)\s*)?(\d+)\s*(dit[ëe]t?|days)/);
  if (lastDays && /(fundit|last|past)/.test(q)) return { from: addDays(today, -Number(lastDays[1]) + 1), to: today };
  if (/(këtë vit|kete vit|this year|sivjet)/.test(q)) return { from: `${today.slice(0, 4)}-01-01`, to: today };
  for (const [name, m] of Object.entries(MONTHS)) {
    if (new RegExp(`\\b${name}\\w*`).test(q)) {
      const y = Number(today.slice(0, 4)) - (m > Number(today.slice(5, 7)) ? 1 : 0);
      const from = `${y}-${String(m).padStart(2, '0')}-01`;
      return { from, to: monthEnd(from) };
    }
  }
  return {};
}

export function plan(question: string, today: string): Plan | null {
  const q = question.toLowerCase();
  const period = parsePeriod(q, today);
  if (/(borxh|detyrim|papaguar|vonuar|debt|overdue|owe|unpaid|arrears)/.test(q)) {
    const days = q.match(/(\d+)\s*(dit|day)/);
    return { tool: 'overdue_debts', input: { olderThanDays: days ? Number(days[1]) : 30 } };
  }
  if (/(arkët|arket|pagesa|të hyra|te hyra|mbledh|collect|payments|revenue|income)/.test(q)) return { tool: 'monthly_collections', input: period };
  if (/(regjistrim|enrol|enroll|student[ëe] t[ëe] rinj|new students)/.test(q)) return { tool: 'enrollment_trend', input: period };
  if (/(anul|cancel)/.test(q)) return { tool: 'cancellations', input: period };
  if (/(munges|mungoj|absen|missed class)/.test(q)) {
    const n = q.match(/(\d+)\s*(\+|ose më shumë|or more|mungesa|absences|times|herë)/);
    return { tool: 'repeated_absences', input: { ...period, ...(n ? { minAbsences: Number(n[1]) } : {}) } };
  }
  if (/(sall|room|klas[ëe] e lir|e lir[ëe]|free room|available)/.test(q)) {
    const times = q.match(/([01]?\d|2[0-3])[:.](\d{2})\s*(?:-|–|deri|to|until)\s*([01]?\d|2[0-3])[:.](\d{2})/);
    const date = q.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? (/(nesër|neser|tomorrow)/.test(q) ? addDays(today, 1) : today);
    const pad = (h: string) => h.padStart(2, '0');
    if (!times) return { tool: 'room_availability', input: { date } };
    return { tool: 'room_availability', input: { date, start: `${pad(times[1]!)}:${times[2]}`, end: `${pad(times[3]!)}:${times[4]}` } };
  }
  return null;
}

const money = (c: number, sq: boolean) => new Intl.NumberFormat(sq ? 'de-DE' : 'en-GB', { style: 'currency', currency: 'EUR' }).format(c / 100);

/** One-paragraph answer written from the figures (never more than what the rows say). */
export function summarize(r: AssistantResult, sq: boolean): string {
  if (r.unavailable) return sq ? 'Nuk keni leje për këto të dhëna.' : 'You do not have permission for this data.';
  const d = (iso: string) => (sq ? iso.split('-').reverse().join('.') : iso);
  const period = r.range.from ? `${d(r.range.from)} – ${d(r.range.to)}` : d(r.range.to);
  const t = r.totals ?? {};
  switch (r.tool) {
    case 'monthly_collections':
      return sq ? `Arkëtimet neto ${period}: ${money(t.net ?? 0, sq)} në ${r.rows.length} muaj me pagesa.` : `Net collections ${period}: ${money(t.net ?? 0, sq)} across ${r.rows.length} months with payments.`;
    case 'overdue_debts':
      return sq ? `${t.invoices} fatura kanë borxh më të vjetër se ${String(r.input.olderThanDays)} ditë më ${period}, gjithsej ${money(t.overdue ?? 0, sq)}.`
        : `${t.invoices} invoices have debt older than ${String(r.input.olderThanDays)} days as of ${period}, ${money(t.overdue ?? 0, sq)} in total.`;
    case 'enrollment_trend':
      return sq ? `${period}: ${t.new} regjistrime të reja dhe ${t.withdrawn} tërheqje.` : `${period}: ${t.new} new enrollments and ${t.withdrawn} withdrawals.`;
    case 'cancellations':
      return sq ? `${period}: ${t.cancelled} orë të anuluara nga ${t.planned} të planifikuara.` : `${period}: ${t.cancelled} cancelled classes out of ${t.planned} planned.`;
    case 'room_availability':
      return sq ? `${d(String(r.input.date))}, ${String(r.input.start)}–${String(r.input.end)}: ${t.free} nga ${t.rooms} salla janë të lira.`
        : `${String(r.input.date)}, ${String(r.input.start)}–${String(r.input.end)}: ${t.free} of ${t.rooms} rooms are free.`;
    case 'repeated_absences':
      return sq ? `${period}: ${t.students} studentë kanë të paktën ${String(r.input.minAbsences)} mungesa të konfirmuara.`
        : `${period}: ${t.students} students have at least ${String(r.input.minAbsences)} confirmed absences.`;
  }
}

export const EXAMPLES = {
  sq: [
    'Sa kemi arkëtuar në muajt e fundit?',
    'Cilat borxhe janë më të vjetra se 30 ditë?',
    'Si ka ecur regjistrimi këtë vit?',
    'Sa orë u anuluan muajin e kaluar?',
    'Cilat salla janë të lira nesër 17:00-19:00?',
    'Kush ka mungesa të përsëritura në 30 ditët e fundit?',
  ],
  en: [
    'How much did we collect in recent months?',
    'Which debts are older than 30 days?',
    'How are enrollments trending this year?',
    'How many classes were cancelled last month?',
    'Which rooms are free tomorrow 17:00-19:00?',
    'Who has repeated absences in the last 30 days?',
  ],
};
