#!/usr/bin/env bash
# Creates the local roles and databases used by .env.example (development only).
# Requires a running PostgreSQL 14+ and a superuser connection (default: sudo -u postgres psql).
set -euo pipefail
PSQL=${PSQL:-"sudo -u postgres psql -v ON_ERROR_STOP=1"}
$PSQL <<'SQL'
DO $$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'edu_owner') THEN CREATE ROLE edu_owner LOGIN PASSWORD 'edu_owner_dev' CREATEDB; END IF;
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'edu_app') THEN CREATE ROLE edu_app LOGIN PASSWORD 'edu_app_dev'; END IF;
END $$;
SQL
for db in edu_dev edu_test; do
  $PSQL -tc "SELECT 1 FROM pg_database WHERE datname = '$db'" | grep -q 1 || $PSQL -c "CREATE DATABASE $db OWNER edu_owner"
done
echo "Local databases ready (edu_dev, edu_test)."
