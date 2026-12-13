# Architecture (phase 1)

```
apps/web (Next.js 15, client components) ─┐
apps/mobile (Expo SDK 58)  ───────────────┼──HTTPS/JSON──> apps/api (Fastify 5, modular monolith)
                                          │                  ├─ services/: students, schedule, teaching,
packages/shared (contract, domain, i18n) ─┘                  │   finance, compensation, notifications, audit
                                                             ├─ worker: outbox drain, exception scan
                                                             └─ PostgreSQL 16 (RLS, exclusion constraints)
```

- **Request path:** authenticate bearer token -> resolve the organization from an active membership ->
  permission check -> `withTenant` transaction sets `app.org_id`/`app.user_id` -> service -> audit + outbox
  rows in the same transaction.
- **Data model (phase 1):** organizations, campuses (IANA tz), users (global), auth_sessions, memberships
  (role scopes), students, guardian_links, teachers, rooms, programs, groups, enrollments, schedule_series,
  occurrences, teaching_sessions + events, attendance_records, timeline_events, rate_versions,
  teaching_earnings, invoices + installments, payments + allocations, outbox, notifications, audit_events.
  See `apps/api/migrations/001_foundation.sql`.
- **Integrity in the database:** composite tenant FKs, exclusion constraints against room/teacher double
  booking, one open teaching session per teacher, unique idempotency keys, append-only grants on ledgers.
- **Worker:** in development it runs inside the API process every 15 s (`src/server.ts`); production should
  run it as a separate process using `drainOutbox` and `runExceptionScan`.
- **Not yet built:** object storage for files, background job queue beyond the outbox poller, caching,
  AI retrieval. Each must receive the tenant context the same way (see D-004).
