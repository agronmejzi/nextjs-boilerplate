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

/** Capitalised words after the first one: candidate staff names ("Arbenit" is matched by its stem later). */
export function nameHint(question: string): string | undefined {
  const words = question.replace(/[?.,!]/g, ' ').split(/\s+/).filter(Boolean).slice(1);
  const caps = words.filter((w) => /^\p{Lu}\p{Ll}{2,}/u.test(w));
  return caps.length ? caps.join(' ') : undefined;
}

/** HR questions (requirement 33). Checked before the student and finance rules. */
function planHr(q: string, question: string, today: string, period: { from?: string; to?: string }): Plan | null {
  const person = nameHint(question);
  const leave = /(leje|lejen|lejes|pushim|leave|vacation|holiday)/.test(q);
  if (leave && /(nëse|nese|if |ndikim|pasoj|consequen|impact|what happens|çfarë ndodh|cfare ndodh)/.test(q)) {
    if (!person || !period.from || !period.to) return { tool: 'leave_impact', input: {} };
    return { tool: 'leave_impact', input: { person, from: period.from, to: period.to } };
  }
  if (leave && /(mbet|mbetur|sa dit|remaining|left|balance|bilanc)/.test(q)) return { tool: 'leave_balances', input: person ? { person } : {} };
  if (/(kush mungon|kush do të mungoj|kush do te mungoj|mungesat e stafit|who is away|who will be away|upcoming absences|staff absences)/.test(q) || (leave && /(kush|who|ardhshme|upcoming|next)/.test(q))) {
    const n = q.match(/(\d+)\s*(dit|day)/);
    return { tool: 'upcoming_absences', input: n ? { days: Number(n[1]) } : {} };
  }
  if (/(kontrat|contract|provues|probation|certifikat|certificate)/.test(q)) {
    const n = q.match(/(\d+)\s*(dit|day)/);
    return { tool: 'expiring_contracts', input: n ? { days: Number(n[1]) } : {} };
  }
  if (/(orë shtesë|ore shtese|orët shtesë|jashtë orarit|overtime)/.test(q)) return { tool: 'staff_overtime', input: period };
  if (/(kosto.*mësim|kosto.*mesim|kushton.*mësim|pagat e mësuesve|teaching cost|cost of teaching|teacher pay)/.test(q)) return { tool: 'teaching_costs', input: period };
  if (/(zëvendës|zevendes|mbulim|pa mësues|pa mesues|cover|substitut)/.test(q)) {
    const n = q.match(/(\d+)\s*(dit|day)/);
    return { tool: 'coverage', input: n ? { days: Number(n[1]) } : {} };
  }
  return null;
}

export function plan(question: string, today: string): Plan | null {
  const q = question.toLowerCase();
  const period = parsePeriod(q, today);
  const hr = planHr(q, question, today, period);
  if (hr) return hr;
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
    case 'leave_balances': {
      if (!r.rows.length) return sq ? (r.method.sq || 'Nuk ka bilanc leje për këtë vit.') : (r.method.en || 'No leave balance for this year.');
      const first = r.rows[0]!;
      return sq ? `${first.person} ka ${r.rows.map((x) => `${x.available} ditë ${String(x.type).toLowerCase()}`).join(', ')} në dispozicion (${period}).`
        : `${first.person} has ${r.rows.map((x) => `${x.available} days of ${String(x.type).toLowerCase()}`).join(', ')} available (${period}).`;
    }
    case 'upcoming_absences':
      return sq ? `${period}: ${t.people} punonjës kanë leje të miratuar ose në pritje (${t.requests} kërkesa).` : `${period}: ${t.people} staff members have approved or pending leave (${t.requests} requests).`;
    case 'expiring_contracts':
      return sq ? `${period}: ${t.items} kontrata, periudha provuese ose certifikata mbarojnë.` : `${period}: ${t.items} contracts, probation periods or certificates end.`;
    case 'staff_overtime':
      return sq ? `${period}: ${t.minutes} minuta orë shtesë në turne, prej tyre ${t.waiting} presin vendim.` : `${period}: ${t.minutes} minutes of shift overtime, ${t.waiting} of them waiting for a decision.`;
    case 'teaching_costs':
      return sq ? `${period}: pagesa bruto e miratuar për mësimdhënie ${money(t.gross ?? 0, sq)}.` : `${period}: approved gross teaching pay ${money(t.gross ?? 0, sq)}.`;
    case 'coverage':
      return sq ? `${period}: ${t.classes} orë me mësues që mungon; ${t.covered} të mbuluara, ${t.uncovered} pa mbulim.` : `${period}: ${t.classes} classes with an absent teacher; ${t.covered} covered, ${t.uncovered} without cover.`;
    case 'leave_impact':
      if (!r.rows.length && !t.classes) return sq ? (r.method.sq.split('.')[0] + '.') : (r.method.en.split('.')[0] + '.');
      return sq ? `Nëse merr leje ${period}: preken ${t.classes} orë në ${t.groups} grupe (${t.students} studentë); ${t.withoutCover} orë nuk kanë zëvendësues të kualifikuar të lirë; ${t.colleaguesAway} kolegë të departamentit mungojnë njëkohësisht. Vendimin e merr menaxheri ose HR.`
        : `If the leave is taken ${period}: ${t.classes} classes in ${t.groups} groups (${t.students} students) are affected; ${t.withoutCover} classes have no free qualified substitute; ${t.colleaguesAway} department colleagues are away at the same time. The manager or HR decides.`;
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
    'Sa ditë leje më kanë mbetur?',
    'Kush mungon në 14 ditët e ardhshme?',
    'Cilat kontrata mbarojnë në 60 ditë?',
    'Çfarë ndodh nëse Vesa merr leje 2027-03-01 deri 2027-03-05?',
  ],
  en: [
    'How much did we collect in recent months?',
    'Which debts are older than 30 days?',
    'How are enrollments trending this year?',
    'How many classes were cancelled last month?',
    'Which rooms are free tomorrow 17:00-19:00?',
    'Who has repeated absences in the last 30 days?',
    'How many days of leave do I have left?',
    'Who is away in the next 14 days?',
    'Which contracts end in 60 days?',
    'What happens if Vesa takes leave 2027-03-01 to 2027-03-05?',
  ],
};
