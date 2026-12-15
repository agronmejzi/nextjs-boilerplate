#!/usr/bin/env bash
# DEF-20: backup and restore drill. Dumps the source database and the private file folder, restores both into a
# NEW disposable destination, then reconciles row counts per table, money totals and file checksums, and prints
# the measured durations. It never writes to the source. The target database name must start with restore_drill_.
#
#   SOURCE_URL=postgres://owner@host/edu_dev TARGET_DB=restore_drill_1 [STORAGE_DIR=.local-storage] \
#     bash scripts/backup-restore-drill.sh
#
# Hosted databases (Neon, Render, RDS): use the provider's point-in-time restore into a new branch/instance as the
# target, then run only the reconciliation part (RECONCILE_ONLY=1 TARGET_URL=...).
set -euo pipefail
: "${SOURCE_URL:?SOURCE_URL is required (owner connection to the source database)}"
TARGET_DB=${TARGET_DB:-restore_drill_$(date +%s)}
[[ "$TARGET_DB" == restore_drill_* ]] || { echo "TARGET_DB must start with restore_drill_ (refusing to touch $TARGET_DB)"; exit 2; }
WORK=$(mktemp -d /tmp/edu-drill-XXXXXX)
STORAGE_DIR=${STORAGE_DIR:-}
base_url=${SOURCE_URL%/*}
TARGET_URL=${TARGET_URL:-$base_url/$TARGET_DB}
ms() { date +%s%3N; }

if [[ "${RECONCILE_ONLY:-}" != 1 ]]; then
  t0=$(ms)
  pg_dump --format=custom --no-password "$SOURCE_URL" -f "$WORK/db.dump"
  t1=$(ms)
  [[ -n "$STORAGE_DIR" && -d "$STORAGE_DIR" ]] && tar -C "$STORAGE_DIR" -cf "$WORK/files.tar" .
  t2=$(ms)
  psql "$SOURCE_URL" -qtAc "CREATE DATABASE $TARGET_DB" >/dev/null
  pg_restore --no-password --exit-on-error -d "$TARGET_URL" "$WORK/db.dump"
  t3=$(ms)
  if [[ -f "$WORK/files.tar" ]]; then mkdir -p "$WORK/files"; tar -C "$WORK/files" -xf "$WORK/files.tar"; fi
  t4=$(ms)
  echo "dump_ms=$((t1-t0)) files_backup_ms=$((t2-t1)) restore_ms=$((t3-t2)) files_restore_ms=$((t4-t3)) total_ms=$((t4-t0))"
  echo "dump_bytes=$(stat -c %s "$WORK/db.dump") files_bytes=$( [[ -f $WORK/files.tar ]] && stat -c %s "$WORK/files.tar" || echo 0)"
fi

# Reconciliation: exact row count of every table, money totals, and the last applied migration.
q_counts="SELECT string_agg(format('%s=%s', c.relname, (xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', n.nspname, c.relname), false, true, '')))[1]::text), ' ' ORDER BY c.relname)
  FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relkind IN ('r','p')"
q_money="SELECT format('invoices=%s payments=%s allocations=%s pay_disbursements=%s wallet=%s',
  (SELECT coalesce(sum(total_cents),0) FROM invoices), (SELECT coalesce(sum(amount_cents),0) FROM payments),
  (SELECT coalesce(sum(amount_cents),0) FROM payment_allocations),
  (SELECT coalesce(sum(gross_cents),0) FROM pay_disbursements),
  (SELECT coalesce(sum(amount_cents),0) FROM wallet_entries))"
q_mig="SELECT max(name) FROM schema_migrations"
for name in counts money mig; do
  var="q_$name"
  a=$(psql "$SOURCE_URL" -qtAc "${!var}" 2>&1 || true); b=$(psql "$TARGET_URL" -qtAc "${!var}" 2>&1 || true)
  if [[ "$a" == "$b" ]]; then echo "reconcile_$name=MATCH"; else echo "reconcile_$name=DIFFERENT"; diff <(tr ' ' '\n' <<<"$a") <(tr ' ' '\n' <<<"$b") | head -20; fi
  [[ "$name" == money || "$name" == mig ]] && echo "  $name: $a"
done
echo "  tables: $(psql "$TARGET_URL" -qtAc "SELECT count(*) FROM pg_tables WHERE schemaname='public'")"
if [[ -n "$STORAGE_DIR" && -d "$WORK/files" ]]; then
  a=$(cd "$STORAGE_DIR" && find . -type f -print0 | sort -z | xargs -0 -r sha256sum | sha256sum)
  b=$(cd "$WORK/files" && find . -type f -print0 | sort -z | xargs -0 -r sha256sum | sha256sum)
  echo "files=$(cd "$WORK/files" && find . -type f | wc -l) reconcile_files=$([[ "$a" == "$b" ]] && echo MATCH || echo DIFFERENT)"
fi
echo "target=$TARGET_DB work=$WORK (drop with: DROP DATABASE $TARGET_DB; rm -rf $WORK)"
