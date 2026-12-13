/**
 * Institution templates (requirement 50): the school's template, its overrides and what applying one changes.
 * Applying a template never rewrites existing records: it changes vocabulary, the default grading scale for new
 * assessments, the guardianship rule and the stored year/billing model.
 */
import * as S from '@edu/shared';
import { many, maybeOne, one, type Db } from '../db';
import type { Principal } from '../auth';
import { audit } from './audit';
import { ensureScales } from './learning';

export async function currentTemplate(db: Db): Promise<S.EffectiveTemplate & { settings: S.TemplateSettingsT }> {
  const o = await one(db, `SELECT template, template_settings FROM organizations WHERE id = current_setting('app.org_id')::uuid`);
  const settings = S.TemplateSettings.parse(o.template_settings ?? {});
  return { ...S.effectiveTemplate(o.template, settings), settings };
}

const SCALE_FOR: Record<Exclude<S.GradingKind, 'none'>, { kind: string; min: number; max: number }> = {
  numeric_1_5: { kind: 'numeric', min: 1, max: 5 },
  numeric_5_10: { kind: 'numeric', min: 5, max: 10 },
  percentage: { kind: 'percentage', min: 0, max: 100 },
  pass_fail: { kind: 'pass_fail', min: 0, max: 1 },
};

export async function applyTemplate(db: Db, p: Principal, input: { template: S.TemplateCode; settings: S.TemplateSettingsT; applyGrading: boolean }) {
  const before = await currentTemplate(db);
  await db.query(`UPDATE organizations SET template = $1, template_settings = $2 WHERE id = $3`, [input.template, JSON.stringify(input.settings), p.orgId]);
  const after = await currentTemplate(db);
  let gradingScale: string | null = null;
  if (input.applyGrading && after.grading !== 'none') {
    await ensureScales(db, p.orgId);
    const want = SCALE_FOR[after.grading];
    let scale = await maybeOne(db, `SELECT id, name FROM grading_scales WHERE kind = $1 AND min_value = $2 AND max_value = $3 AND archived_at IS NULL ORDER BY is_default DESC LIMIT 1`,
      [want.kind, want.min, want.max]);
    if (!scale && after.grading === 'numeric_5_10') {
      // University scale used in Kosovo and the region: 5 fails, 6 to 10 pass.
      scale = await one(db,
        `INSERT INTO grading_scales (org_id, name, kind, min_value, max_value, pass_value, step, bands, is_default) VALUES ($1, 'Notat 5–10', 'numeric', 5, 10, 6, 1, $2, false) RETURNING id, name`,
        [p.orgId, JSON.stringify([{ min: 10, label: '10' }, { min: 9, label: '9' }, { min: 8, label: '8' }, { min: 7, label: '7' }, { min: 6, label: '6' }, { min: 5, label: '5 (nuk kaloi)' }])]);
    }
    if (scale) {
      await db.query(`UPDATE grading_scales SET is_default = false WHERE is_default AND id <> $1`, [scale.id]);
      await db.query(`UPDATE grading_scales SET is_default = true WHERE id = $1`, [scale.id]);
      gradingScale = scale.name;
    }
  }
  await audit(db, p.orgId, p.userId, 'organization.template_applied', 'organization', p.orgId, { from: before.code, to: input.template, settings: input.settings, gradingScale });
  return { template: after, gradingScale };
}

/** Students for whom the school's rule expects a guardian link but none is active. */
export async function studentsMissingGuardian(db: Db, today: string): Promise<Set<string>> {
  const t = await currentTemplate(db);
  if (t.guardianship === 'none') return new Set();
  const rows = await many(db, `SELECT s.id, to_char(s.date_of_birth, 'YYYY-MM-DD') AS dob FROM students s
    WHERE s.status = 'active' AND NOT EXISTS (SELECT 1 FROM guardian_links g WHERE g.student_id = s.id AND g.status <> 'revoked')`);
  return new Set(rows.filter((r) => S.guardianExpected(t.guardianship, r.dob, today)).map((r) => r.id as string));
}
