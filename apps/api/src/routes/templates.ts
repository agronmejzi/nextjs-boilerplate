/** Institution templates (requirement 50). */
import type { FastifyInstance } from 'fastify';
import * as S from '@edu/shared';
import type { Clock } from '../clock';
import type { Database } from '../db';
import { authenticate, requirePermission, tenantOf } from '../auth';
import * as tpl from '../services/templates';

export function registerTemplateRoutes(app: FastifyInstance, deps: { database: Database; clock: Clock }) {
  const { database, clock } = deps;
  app.get('/v1/templates', async (req) => {
    await authenticate(req, database, clock);
    return S.TEMPLATES;
  });
  app.get('/v1/organization/template', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'organization.configure');
    return database.withTenant(tenantOf(p), (db) => tpl.currentTemplate(db));
  });
  app.put('/v1/organization/template', async (req) => {
    const p = await authenticate(req, database, clock);
    requirePermission(p, 'organization.configure');
    const input = S.ApplyTemplateInput.parse(req.body ?? {});
    return database.withTenant(tenantOf(p), (db) => tpl.applyTemplate(db, p, input));
  });
}
