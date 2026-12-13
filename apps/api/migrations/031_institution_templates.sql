-- 031_institution_templates: per-school settings on top of the institution template (requirement 50).
-- organizations.template already exists (default professional_academy).
ALTER TABLE organizations ADD COLUMN template_settings jsonb NOT NULL DEFAULT '{}';
ALTER TABLE organizations ADD CONSTRAINT organizations_template_known CHECK (template IN (
  'professional_academy','training_center','language_school','preschool','primary_school','secondary_school','private_school',
  'university','driving_school','sports_academy','music_academy','certification_center','online_provider'));
