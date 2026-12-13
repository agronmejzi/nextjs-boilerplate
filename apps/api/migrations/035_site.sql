-- 035_site: school website builder and white label (requirement 47) plus platform demo requests.
-- One draft document per school; publishing copies it into `published` and appends to site_publications.
CREATE TABLE site_content (
  org_id uuid PRIMARY KEY REFERENCES organizations(id),
  draft jsonb NOT NULL, draft_updated_at timestamptz NOT NULL, draft_updated_by uuid REFERENCES users(id),
  published jsonb, published_version int NOT NULL DEFAULT 0, published_at timestamptz, published_by uuid REFERENCES users(id),
  -- Assets the published document references: the only ones served publicly.
  published_assets uuid[] NOT NULL DEFAULT '{}'
);
CREATE TABLE site_publications (
  id bigserial PRIMARY KEY, org_id uuid NOT NULL REFERENCES organizations(id), version int NOT NULL, action text NOT NULL CHECK (action IN ('publish','unpublish')),
  snapshot jsonb, actor_user_id uuid NOT NULL REFERENCES users(id), at timestamptz NOT NULL, UNIQUE (org_id, version, action)
);
CREATE TABLE site_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  mime text NOT NULL CHECK (mime IN ('image/png','image/jpeg','image/webp')), bytes bytea NOT NULL, size int NOT NULL, sha256 text NOT NULL,
  alt text NOT NULL DEFAULT '', created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL, UNIQUE (org_id, sha256)
);
-- A domain belongs to one school across the whole platform (global unique index).
CREATE TABLE site_domains (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id), domain text NOT NULL UNIQUE,
  token text NOT NULL, status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified')),
  verified_at timestamptz, last_checked_at timestamptz, last_error text, created_by uuid NOT NULL REFERENCES users(id), created_at timestamptz NOT NULL
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['site_content','site_publications','site_assets','site_domains'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;

-- Public sites: resolve a school by slug, or by a verified domain written as '~domain'. Only published sites of active
-- schools whose subscription includes the site builder. Returns only the org id.
CREATE FUNCTION site_org(p_ref text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT o.id FROM organizations o JOIN site_content c ON c.org_id = o.id AND c.published IS NOT NULL
        JOIN subscriptions s ON s.org_id = o.id AND 'site_builder' = ANY(s.enabled_modules)
        WHERE o.status = 'active' AND o.suspended_at IS NULL
          AND (CASE WHEN left(p_ref, 1) = '~' THEN EXISTS (SELECT 1 FROM site_domains d WHERE d.org_id = o.id AND d.domain = substr(p_ref, 2) AND d.status = 'verified')
               ELSE o.slug = p_ref END) $$;

-- Demo requests from the public marketing site; only the platform owner reads them.
CREATE TABLE platform_demo_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), school_name text NOT NULL, contact_name text NOT NULL, email text NOT NULL, phone text,
  country text NOT NULL, students int, institution_type text, message text NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'new' CHECK (status IN ('new','contacted','onboarded','declined')), note text,
  created_at timestamptz NOT NULL, updated_at timestamptz NOT NULL
);
CREATE FUNCTION platform_add_demo_request(p jsonb, p_now timestamptz) RETURNS uuid
  LANGUAGE sql SECURITY DEFINER SET search_path = public
  AS $$ INSERT INTO platform_demo_requests (school_name, contact_name, email, phone, country, students, institution_type, message, created_at, updated_at)
        VALUES (p->>'schoolName', p->>'contactName', p->>'email', p->>'phone', p->>'country', (p->>'students')::int, p->>'institutionType', coalesce(p->>'message', ''), p_now, p_now)
        RETURNING id $$;
CREATE FUNCTION platform_demo_requests_list(p_user uuid) RETURNS SETOF platform_demo_requests
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT r.* FROM platform_demo_requests r WHERE EXISTS (SELECT 1 FROM platform_admins a WHERE a.user_id = p_user) ORDER BY r.created_at DESC LIMIT 200 $$;
CREATE FUNCTION platform_demo_request_status(p_user uuid, p_id uuid, p_status text, p_note text, p_now timestamptz) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = public
  AS $$ UPDATE platform_demo_requests SET status = p_status, note = coalesce(p_note, note), updated_at = p_now
        WHERE id = p_id AND EXISTS (SELECT 1 FROM platform_admins a WHERE a.user_id = p_user) RETURNING true $$;
