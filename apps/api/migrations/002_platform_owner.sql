-- 002_platform_owner: platform owner console core (requirement 10).
-- Platform admins operate across tenants only through narrow SECURITY DEFINER
-- functions that re-check the caller. Access to a school's data requires an
-- explicit, time-limited grant approved by that school's administrator.

CREATE TABLE platform_admins (
  user_id    uuid PRIMARY KEY REFERENCES users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE organizations ADD COLUMN suspended_at timestamptz;
ALTER TABLE organizations ADD COLUMN suspension_reason text;

CREATE TABLE platform_audit_events (
  id            bigserial PRIMARY KEY,
  actor_user_id uuid REFERENCES users(id),
  action        text NOT NULL,
  org_id        uuid REFERENCES organizations(id),
  data          jsonb NOT NULL DEFAULT '{}',
  at            timestamptz NOT NULL DEFAULT now()
);

-- Support access grants live in the tenant (the school sees and controls them).
CREATE TABLE support_access_grants (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  platform_user_id uuid NOT NULL REFERENCES users(id),
  reason           text NOT NULL,
  requested_minutes int NOT NULL CHECK (requested_minutes BETWEEN 15 AND 480),
  status           text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','active','revoked')),
  approved_by      uuid REFERENCES users(id),
  approved_at      timestamptz,
  expires_at       timestamptz,
  revoked_at       timestamptz,
  created_at       timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE support_access_grants ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON support_access_grants
  USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid);

CREATE FUNCTION is_platform_admin() RETURNS boolean
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT EXISTS (SELECT 1 FROM platform_admins WHERE user_id = NULLIF(current_setting('app.user_id', true), '')::uuid) $$;

CREATE FUNCTION assert_platform_admin() RETURNS void
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public
  AS $$ BEGIN IF NOT is_platform_admin() THEN RAISE EXCEPTION 'platform admin required' USING ERRCODE = '42501'; END IF; END $$;

-- Aggregate metrics only: counts, never names or records of students.
CREATE FUNCTION platform_list_orgs() RETURNS TABLE (
  id uuid, slug text, name text, code text, status text, template text, default_locale text, currency char(3),
  created_at timestamptz, suspended_at timestamptz, campuses int, active_students int, active_enrollments int, staff int
) LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM assert_platform_admin();
  RETURN QUERY
  SELECT o.id, o.slug, o.name, o.code, o.status, o.template, o.default_locale, o.currency, o.created_at, o.suspended_at,
         (SELECT count(*)::int FROM campuses c WHERE c.org_id = o.id),
         (SELECT count(*)::int FROM students s WHERE s.org_id = o.id AND s.status = 'active'),
         (SELECT count(*)::int FROM enrollments e WHERE e.org_id = o.id AND e.status = 'active'),
         (SELECT count(DISTINCT m.user_id)::int FROM memberships m WHERE m.org_id = o.id AND m.status = 'active'
            AND m.role IN ('org_admin','manager','teacher','finance'))
  FROM organizations o ORDER BY o.created_at;
END $$;

CREATE FUNCTION platform_onboard_org(
  p_slug text, p_name text, p_code text, p_campus text, p_timezone text,
  p_admin_email text, p_admin_name text, p_admin_password_hash text
) RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_org uuid; v_user uuid;
BEGIN
  PERFORM assert_platform_admin();
  INSERT INTO organizations (slug, name, code) VALUES (p_slug, p_name, p_code) RETURNING id INTO v_org;
  INSERT INTO campuses (org_id, name, timezone) VALUES (v_org, p_campus, p_timezone);
  SELECT id INTO v_user FROM users WHERE lower(email) = lower(p_admin_email);
  IF v_user IS NULL THEN
    INSERT INTO users (email, full_name, password_hash) VALUES (p_admin_email, p_admin_name, p_admin_password_hash) RETURNING id INTO v_user;
  END IF;
  INSERT INTO memberships (org_id, user_id, role) VALUES (v_org, v_user, 'org_admin');
  INSERT INTO platform_audit_events (actor_user_id, action, org_id, data)
    VALUES (NULLIF(current_setting('app.user_id', true), '')::uuid, 'org.onboarded', v_org, jsonb_build_object('slug', p_slug));
  RETURN v_org;
END $$;

CREATE FUNCTION platform_set_org_status(p_org uuid, p_status text, p_reason text) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM assert_platform_admin();
  IF p_status NOT IN ('active','suspended') THEN RAISE EXCEPTION 'invalid status'; END IF;
  UPDATE organizations SET status = p_status,
    suspended_at = CASE WHEN p_status = 'suspended' THEN now() ELSE NULL END,
    suspension_reason = CASE WHEN p_status = 'suspended' THEN p_reason ELSE NULL END
  WHERE id = p_org;
  IF NOT FOUND THEN RAISE EXCEPTION 'organization not found' USING ERRCODE = 'P0002'; END IF;
  INSERT INTO platform_audit_events (actor_user_id, action, org_id, data)
    VALUES (NULLIF(current_setting('app.user_id', true), '')::uuid, 'org.' || p_status, p_org, jsonb_build_object('reason', p_reason));
END $$;

CREATE FUNCTION platform_request_support(p_org uuid, p_reason text, p_minutes int) RETURNS uuid
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE v_id uuid;
BEGIN
  PERFORM assert_platform_admin();
  INSERT INTO support_access_grants (org_id, platform_user_id, reason, requested_minutes)
    VALUES (p_org, NULLIF(current_setting('app.user_id', true), '')::uuid, p_reason, p_minutes) RETURNING id INTO v_id;
  INSERT INTO platform_audit_events (actor_user_id, action, org_id, data)
    VALUES (NULLIF(current_setting('app.user_id', true), '')::uuid, 'support.requested', p_org, jsonb_build_object('grantId', v_id, 'minutes', p_minutes));
  RETURN v_id;
END $$;

-- Used during authentication: is there an approved, unexpired grant for this user and org?
CREATE FUNCTION active_support_grant(p_user uuid, p_org uuid, p_now timestamptz) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public AS $$
  SELECT g.id FROM support_access_grants g JOIN organizations o ON o.id = g.org_id
  WHERE g.platform_user_id = p_user AND g.org_id = p_org AND g.status = 'active'
    AND g.expires_at > p_now AND o.status = 'active'
    AND EXISTS (SELECT 1 FROM platform_admins pa WHERE pa.user_id = p_user)
  ORDER BY g.expires_at DESC LIMIT 1 $$;

CREATE FUNCTION platform_audit(p_limit int) RETURNS SETOF platform_audit_events
  LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = public AS $$
BEGIN
  PERFORM assert_platform_admin();
  RETURN QUERY SELECT * FROM platform_audit_events ORDER BY id DESC LIMIT p_limit;
END $$;
