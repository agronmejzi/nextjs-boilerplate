-- 007_notification_center: rule matrix, templates, preferences, delivery states, retries,
-- failed-delivery queue, corrections, provider status and simulated cost (requirements 09, 12, 18).

CREATE TABLE notification_rules (
  org_id        uuid NOT NULL REFERENCES organizations(id),
  event_type    text NOT NULL,
  channels      text[] NOT NULL,
  urgency       text NOT NULL CHECK (urgency IN ('normal','high','emergency')),
  enabled       boolean NOT NULL DEFAULT true,
  escalate_after_minutes int CHECK (escalate_after_minutes BETWEEN 5 AND 1440),
  updated_by    uuid REFERENCES users(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, event_type),
  CHECK (channels <@ ARRAY['in_app','email','whatsapp','sms']::text[])
);

CREATE TABLE notification_templates (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id        uuid NOT NULL REFERENCES organizations(id),
  event_type    text NOT NULL,
  locale        text NOT NULL CHECK (locale IN ('sq','en')),
  subject       text NOT NULL,
  body          text NOT NULL,
  whatsapp_template text,
  version       int NOT NULL DEFAULT 1,
  updated_by    uuid REFERENCES users(id),
  updated_at    timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, event_type, locale)
);

CREATE TABLE notification_preferences (
  org_id     uuid NOT NULL REFERENCES organizations(id),
  user_id    uuid NOT NULL REFERENCES users(id),
  email      boolean NOT NULL DEFAULT true,
  whatsapp   boolean NOT NULL DEFAULT true,
  sms        boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (org_id, user_id)
);

ALTER TABLE notifications DROP CONSTRAINT notifications_channel_check;
ALTER TABLE notifications ADD CONSTRAINT notifications_channel_check CHECK (channel IN ('in_app','email','whatsapp','sms'));
ALTER TABLE notifications DROP CONSTRAINT notifications_status_check;
UPDATE notifications SET status = 'sent' WHERE status = 'simulated_sent';
ALTER TABLE notifications ADD CONSTRAINT notifications_status_check
  CHECK (status IN ('queued','sent','delivered','read','failed','suppressed'));
ALTER TABLE notifications
  ADD COLUMN urgency text NOT NULL DEFAULT 'normal',
  ADD COLUMN address text,
  ADD COLUMN attempts int NOT NULL DEFAULT 0,
  ADD COLUMN next_attempt_at timestamptz,
  ADD COLUMN last_error text,
  ADD COLUMN provider text,
  ADD COLUMN provider_message_id text UNIQUE,
  ADD COLUMN cost_cents int NOT NULL DEFAULT 0,
  ADD COLUMN sent_at timestamptz,
  ADD COLUMN delivered_at timestamptz,
  ADD COLUMN read_at timestamptz,
  ADD COLUMN failed_at timestamptz,
  ADD COLUMN correction_of uuid REFERENCES notifications(id),
  ADD COLUMN escalate_after_minutes int,
  ADD COLUMN escalated_at timestamptz;
CREATE INDEX notifications_queued ON notifications (next_attempt_at) WHERE status = 'queued';
CREATE INDEX notifications_failed ON notifications (org_id, created_at) WHERE status = 'failed';

-- Provider status callbacks, deduplicated (retries of the same callback change nothing).
CREATE TABLE messaging_status_events (
  id                  bigserial PRIMARY KEY,
  org_id              uuid NOT NULL REFERENCES organizations(id),
  provider_message_id text NOT NULL,
  status              text NOT NULL,
  occurred_at         timestamptz NOT NULL,
  received_at         timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider_message_id, status)
);

-- Missed-session alerts are sent once per occurrence.
ALTER TABLE occurrences ADD COLUMN missed_alerted_at timestamptz;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['notification_rules','notification_templates','notification_preferences','messaging_status_events'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I USING (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid) '
      'WITH CHECK (org_id = NULLIF(current_setting(''app.org_id'', true), '''')::uuid)', t);
  END LOOP;
END $$;

-- Cross-tenant work lists for the worker. Each returns only ids and the owning tenant; the
-- worker then opens that tenant's context for the actual work.
CREATE FUNCTION queued_notifications(p_now timestamptz, p_limit int) RETURNS TABLE (id uuid, org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT id, org_id FROM notifications WHERE status = 'queued' AND (next_attempt_at IS NULL OR next_attempt_at <= p_now)
        ORDER BY created_at LIMIT p_limit $$;

CREATE FUNCTION missed_occurrences(p_now timestamptz) RETURNS TABLE (id uuid, org_id uuid)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT o.id, o.org_id FROM occurrences o JOIN organizations org ON org.id = o.org_id
        WHERE o.status = 'scheduled' AND o.missed_alerted_at IS NULL AND org.suspended_at IS NULL
          AND o.starts_at + interval '15 minutes' < p_now AND o.starts_at > p_now - interval '2 days'
          AND NOT EXISTS (SELECT 1 FROM teaching_sessions ts WHERE ts.occurrence_id = o.id) $$;

CREATE FUNCTION escalation_candidates(p_now timestamptz) RETURNS TABLE (org_id uuid, event_key text)
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT DISTINCT n.org_id, n.event_key FROM notifications n
        WHERE n.escalate_after_minutes IS NOT NULL AND n.escalated_at IS NULL AND n.status IN ('sent','delivered','queued','failed')
          AND n.created_at + make_interval(mins => n.escalate_after_minutes) < p_now
          AND n.created_at > p_now - interval '2 days'
          AND NOT EXISTS (SELECT 1 FROM notifications x WHERE x.org_id = n.org_id AND x.event_key = n.event_key AND x.status = 'read') $$;

-- Provider callbacks carry only the provider's message id; the tenant is looked up here, never taken from the request.
CREATE FUNCTION notification_org_by_provider_id(p_id text) RETURNS uuid
  LANGUAGE sql STABLE SECURITY DEFINER SET search_path = public
  AS $$ SELECT org_id FROM notifications WHERE provider_message_id = p_id $$;
