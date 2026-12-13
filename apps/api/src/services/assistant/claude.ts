/**
 * Optional language-model planner (Claude, Messages API with tools). The model
 * only chooses which scoped queries to run and writes the explanation; every
 * query runs through runTool, which checks the person's permissions and tenant
 * outside the model. Student names are removed from what the model sees: it
 * gets student numbers only, while the person sees the full rows.
 *
 * Enabled only when ASSISTANT_PROVIDER=anthropic and credentials are configured.
 */
import Anthropic from '@anthropic-ai/sdk';
import { ASSISTANT_TOOLS, type AssistantResult, type AssistantTool } from '@edu/shared';
import type { Db } from '../../db';
import type { Principal } from '../../auth';
import { TOOLS, runTool } from './tools';

export const ASSISTANT_MODEL = process.env.ASSISTANT_MODEL ?? 'claude-opus-5-5';
const MAX_TURNS = 6;

export function claudeEnabled(): boolean {
  return process.env.ASSISTANT_PROVIDER === 'anthropic' || client !== null;
}

type MessagesClient = { beta: { messages: { create: Anthropic['beta']['messages']['create'] } } };
let client: MessagesClient | null = null;
const getClient = () => (client ??= new Anthropic());

/** Tests replace the API client with a scripted one (no network, no cost). */
export function setAssistantClient(c: MessagesClient | null) {
  client = c;
}

const tools: Anthropic.Beta.BetaTool[] = ASSISTANT_TOOLS.map((name) => ({
  name,
  description: TOOLS[name].description,
  input_schema: TOOLS[name].jsonSchema as Anthropic.Beta.BetaTool['input_schema'],
}));

function systemPrompt(today: string, sq: boolean) {
  return [
    'You are the read-only data assistant of a school management platform. You answer staff questions about the school\'s own records.',
    `Today is ${today} (school time zone Europe/Belgrade). Dates are YYYY-MM-DD.`,
    'Use the tools to get figures; never estimate or invent numbers, and only state what the tool results contain.',
    'In the answer, name the period the figures cover and summarize how they were calculated (the tool result has a "method").',
    'If a tool result says no_permission, tell the person they do not have access to that data and stop.',
    'If the question needs details a tool requires (for example the time range for room availability), ask for them instead of guessing.',
    'You cannot change anything: if asked to create, send, cancel or edit something, say that this assistant only reads data and that the person must do it in the platform.',
    'Absence lists are for supportive follow-up; do not label or rank students.',
    'Personnel matters (approving or declining leave, overtime, contracts, discipline, hiring or dismissal) are always decided by a person: you may explain figures and consequences, never recommend or make the decision.',
    `Reply in ${sq ? 'Albanian' : 'English'}, in two to five plain sentences, without tables (the platform shows the rows).`,
  ].join('\n');
}

/** What the model may see of a result: figures and record numbers, no student names. */
function forModel(r: AssistantResult) {
  if (r.unavailable) return { tool: r.tool, unavailable: r.unavailable };
  return {
    tool: r.tool, range: r.range, method: r.method.en, totals: r.totals,
    rows: r.rows.slice(0, 100).map(({ student: _student, ...rest }) => rest), rowCount: r.rows.length,
  };
}

export async function askClaude(db: Db, p: Principal, question: string, today: string, sq: boolean, now: Date = new Date()): Promise<{ answer: string; results: AssistantResult[] }> {
  const results: AssistantResult[] = [];
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: question }];
  for (let turn = 0; turn < MAX_TURNS; turn++) {
    const response = await getClient().beta.messages.create({
      model: ASSISTANT_MODEL,
      max_tokens: 16000,
      system: systemPrompt(today, sq),
      output_config: { effort: 'medium' },
      // A policy decline is retried server-side on a fallback model chosen by refusal category.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      tools,
      messages,
    });
    if (response.stop_reason === 'refusal') {
      return { answer: sq ? 'Nuk mund ta përgjigjem këtë pyetje.' : 'I cannot answer this question.', results };
    }
    const toolUses = response.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (response.stop_reason !== 'tool_use' || toolUses.length === 0) {
      const text = response.content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();
      return { answer: text, results };
    }
    messages.push({ role: 'assistant', content: response.content });
    const toolResults: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const use of toolUses) {
      if (!(ASSISTANT_TOOLS as readonly string[]).includes(use.name)) {
        toolResults.push({ type: 'tool_result', tool_use_id: use.id, content: 'Unknown tool', is_error: true });
        continue;
      }
      try {
        const r = await runTool(db, p, use.name as AssistantTool, use.input, today, now);
        results.push(r);
        toolResults.push({ type: 'tool_result', tool_use_id: use.id, content: JSON.stringify(forModel(r)) });
      } catch (err) {
        // Invalid arguments come back to the model as an error it can correct.
        toolResults.push({ type: 'tool_result', tool_use_id: use.id, content: `Invalid input: ${(err as Error).message}`, is_error: true });
      }
    }
    messages.push({ role: 'user', content: toolResults });
  }
  return { answer: sq ? 'Pyetja kërkoi shumë hapa; provoni ta ndani në pyetje më të vogla.' : 'The question needed too many steps; try splitting it up.', results };
}
