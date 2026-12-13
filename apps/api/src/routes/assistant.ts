import { assertWithinLimit } from '../services/billing';
/** Read-only assistant routes (requirement 11). */
import type { FastifyInstance } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database } from '../db';
import { authenticate, hasPermission, requirePermission, tenantOf, type Principal } from '../auth';
import * as assistant from '../services/assistant';
import { claudeEnabled } from '../services/assistant/claude';

/** The assistant is for staff with assistant access, and for every staff member's own HR questions (requirement 33). */
function useAssistant(p: Principal) {
  if (!hasPermission(p, 'assistant.use') && !hasPermission(p, 'leave.request')) requirePermission(p, 'assistant.use');
}

export function registerAssistantRoutes(app: FastifyInstance, deps: { database: Database; clock: Clock; today: () => string }) {
  const { database, clock, today } = deps;

  app.get('/v1/assistant', async (req) => {
    const p = await authenticate(req, database, clock);
    useAssistant(p);
    const history = await database.withTenant(tenantOf(p), (db) => assistant.history(db, p));
    return { provider: claudeEnabled() ? 'claude' : 'rules', examples: assistant.EXAMPLES[p.locale === 'en' ? 'en' : 'sq'], history };
  });

  // Each question can run several database queries (and a model call): keep the rate modest.
  app.post('/v1/assistant/questions', { config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const p = await authenticate(req, database, clock);
    useAssistant(p);
    const { question } = S.AssistantQuestionInput.parse(req.body ?? {});
    return database.withTenant(tenantOf(p), async (db) => {
      await assertWithinLimit(db, 'aiQueriesPerMonth', clock.now());
      return assistant.ask(db, p, question, clock.now(), today());
    });
  });

  app.get('/v1/assistant/questions/:id/results/:index/csv', async (req, reply) => {
    const p = await authenticate(req, database, clock);
    useAssistant(p);
    const params = req.params as { id: string; index: string };
    const id = S.uuid.parse(params.id);
    const index = Number.parseInt(params.index, 10);
    const { filename, csv } = await database.withTenant(tenantOf(p), (db) => assistant.exportCsv(db, p, id, Number.isFinite(index) ? index : -1, p.locale !== 'en'));
    return reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="${filename}"`)
      .header('cache-control', 'private, no-store')
      // BOM so spreadsheet programs read Albanian letters correctly.
      .send(`﻿${csv}`);
  });
}
