/**
 * Read-only assistant (requirement 11): answers with the figures, period,
 * method and source records of scoped queries; logs every question; exports
 * results as CSV. It has no tools that change data.
 */
import { toCsv, type AssistantAnswer, type AssistantResult } from '@edu/shared';
import { many, maybeOne, one, type Db } from '../../db';
import { notFound } from '../../errors';
import type { Principal } from '../../auth';
import { audit } from '../audit';
import { runTool } from './tools';
import { EXAMPLES, plan, summarize } from './rules';
import { askClaude, claudeEnabled } from './claude';

export { EXAMPLES };

/** Questions that ask the assistant to decide a personnel matter. */
const PERSONNEL = /(a duhet|duhet ta|mirato|refuzo|pushoje|largoje|should i|should we|approve|decline|fire |dismiss)/;

const ACTION = /\b(krijo|fshi|anulo|dërgo|dergo|ndrysho|regjistro|paguaj|create|delete|cancel the|send|change|update|enroll|pay)\b/;

export async function ask(db: Db, p: Principal, question: string, now: Date, today: string): Promise<AssistantAnswer> {
  const sq = p.locale !== 'en';
  let provider: AssistantAnswer['provider'] = 'rules';
  let answer: string;
  let results: AssistantResult[] = [];
  let needsDetails = false;
  let claudeFailed = false;

  if (claudeEnabled()) {
    try {
      ({ answer, results } = await askClaude(db, p, question, today, sq, now));
      provider = 'claude';
    } catch (err) {
      // The model is optional: if it cannot be reached, the offline planner answers instead.
      console.error('assistant model unavailable', (err as Error).message);
      claudeFailed = true;
      answer = '';
    }
  } else {
    answer = '';
  }

  if (provider === 'rules') {
    const lower = question.toLowerCase();
    const planned = plan(question, today);
    if (ACTION.test(lower) && !/(sa |cil|kush|how|which|who|what)/.test(lower)) {
      answer = sq ? 'Ky asistent vetëm lexon të dhëna. Veprimet (regjistrime, anulime, pagesa, mesazhe) bëhen nga ju në platformë.'
        : 'This assistant only reads data. Actions (enrollments, cancellations, payments, messages) are done by you in the platform.';
      needsDetails = true;
    } else if (!planned) {
      answer = sq ? 'Nuk e kuptova pyetjen. Mund të pyesni për arkëtimet mujore, borxhet mbi 30 ditë, regjistrimet, anulimet, sallat e lira ose mungesat e përsëritura.'
        : 'I did not understand the question. You can ask about monthly collections, debts over 30 days, enrollments, cancellations, free rooms or repeated absences.';
      needsDetails = true;
    } else if (planned.tool === 'leave_impact' && !planned.input.person) {
      answer = sq ? 'Për kë dhe për cilat data? Shkruani p.sh. "Çfarë ndodh nëse Vesa merr leje 2027-03-01 deri 2027-03-05?"'
        : 'For whom and which dates? For example: "What happens if Vesa takes leave 2027-03-01 to 2027-03-05?"';
      needsDetails = true;
    } else if (planned.tool === 'room_availability' && !planned.input.start) {
      answer = sq ? 'Për cilën orë? Shkruani p.sh. "Cilat salla janë të lira nesër 17:00-19:00?"' : 'For what time? For example: "Which rooms are free tomorrow 17:00-19:00?"';
      needsDetails = true;
    } else {
      const r = await runTool(db, p, planned.tool, planned.input, today, now);
      results = [r];
      answer = summarize(r, sq);
      if (PERSONNEL.test(lower)) {
        answer = `${sq ? 'Këtë vendim e merr një person, jo asistenti.' : 'A person makes this decision, not the assistant.'} ${answer}`;
      }
    }
    if (claudeFailed) answer = `${answer} ${sq ? '(Përgjigje pa modelin gjuhësor, i cili nuk ishte i arritshëm.)' : '(Answered without the language model, which was unreachable.)'}`;
  }

  const row = await one<{ id: string }>(
    db,
    `INSERT INTO assistant_queries (org_id, user_id, question, provider, answer, results, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING id`,
    [p.orgId, p.userId, question, provider, answer, JSON.stringify(results), now],
  );
  await audit(db, p.orgId, p.userId, 'assistant.query', 'assistant_query', row.id, {
    provider, tools: results.map((r) => r.tool), denied: results.filter((r) => r.unavailable).map((r) => r.tool),
  });
  return { id: row.id, question, provider, answer, results, needsDetails: needsDetails || undefined, createdAt: now.toISOString() };
}

export async function history(db: Db, p: Principal) {
  return (await many(
    db,
    `SELECT id, question, provider, answer, results, created_at AS "createdAt" FROM assistant_queries WHERE user_id = $1 ORDER BY created_at DESC LIMIT 20`,
    [p.userId],
  )).map((r) => ({ ...r, createdAt: r.createdAt.toISOString() })) as AssistantAnswer[];
}

/** CSV of one stored answer (spreadsheet export). Only the person who asked can export it. */
export async function exportCsv(db: Db, p: Principal, id: string, index: number, sq: boolean) {
  const q = await maybeOne(db, `SELECT question, results, created_at FROM assistant_queries WHERE id = $1 AND user_id = $2`, [id, p.userId]);
  if (!q) throw notFound('Answer');
  const r = (q.results as AssistantResult[])[index];
  if (!r || r.unavailable) throw notFound('Result');
  await audit(db, p.orgId, p.userId, 'assistant.export', 'assistant_query', id, { tool: r.tool, rows: r.rows.length });
  const head = r.columns.map((c) => (sq ? c.label.sq : c.label.en));
  const body = r.rows.map((row) => r.columns.map((c) => {
    const v = row[c.key];
    if (v === null || v === undefined) return '';
    return c.type === 'money' ? (Number(v) / 100).toFixed(2) : String(v);
  }));
  const meta = [
    [sq ? 'Pyetja' : 'Question', q.question],
    [sq ? 'Periudha' : 'Period', r.range.from ? `${r.range.from} – ${r.range.to}` : r.range.to],
    [sq ? 'Metoda' : 'Method', sq ? r.method.sq : r.method.en],
    [sq ? 'Krijuar' : 'Generated', q.created_at.toISOString()],
    [],
  ];
  return { filename: `${r.tool}-${q.created_at.toISOString().slice(0, 10)}.csv`, csv: toCsv([...meta, head, ...body]) };
}
