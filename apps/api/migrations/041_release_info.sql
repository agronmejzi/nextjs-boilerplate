-- 041_release_info: the API's public /version reports the newest applied migration so staging can confirm the web,
-- the API and the database run the same release. schema_migrations stays private; this returns only the newest name.
-- Additive.
CREATE FUNCTION latest_migration() RETURNS text
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT max(name) FROM schema_migrations $$;
