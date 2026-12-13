-- 012_payroll: pay periods, locked statements, documented adjustments, disbursements and
-- correction requests (requirements 20, 21, 22; acceptance scenario B).

-- Every earning counts in exactly one statement month. Normally the class month; a record approved
-- after its month was locked is posted to an open month through a documented adjustment instead.
ALTER TABLE teaching_earnings ADD COLUMN pay_month date;
UPDATE teaching_earnings te SET pay_month = date_trunc('month', o.local_date)::date
  FROM teaching_sessions ts JOIN occurrences o ON o.id = ts.occurrence_id
  WHERE ts.id = te.teaching_session_id;
ALTER TABLE teaching_earnings ALTER COLUMN pay_month SET NOT NULL;
ALTER TABLE teaching_earnings ADD CONSTRAINT teaching_earnings_pay_month_first CHECK (extract(day FROM pay_month) = 1);
CREATE INDEX teaching_earnings_month ON teaching_earnings (org_id, teacher_id, pay_month);

CREATE TABLE pay_periods (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id     uuid NOT NULL REFERENCES organizations(id),
  month      date NOT NULL CHECK (extract(day FROM month) = 1),
  status     text NOT NULL CHECK (status IN ('locked')),
  locked_by  uuid NOT NULL REFERENCES users(id),
  locked_at  timestamptz NOT NULL,
  note       text,
  UNIQUE (org_id, id),
  UNIQUE (org_id, month)
);

-- Snapshot taken when a month is locked. Never updated: a rate change or a late correction cannot alter it.
CREATE TABLE pay_statements (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id           uuid NOT NULL REFERENCES organizations(id),
  period_id        uuid NOT NULL,
  teacher_id       uuid NOT NULL,
  month            date NOT NULL,
  minutes          int NOT NULL,
  earnings_cents   bigint NOT NULL,
  adjustments_cents bigint NOT NULL,
  gross_cents      bigint NOT NULL,
  lines            jsonb NOT NULL,
  created_at       timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (period_id, teacher_id),
  FOREIGN KEY (org_id, period_id) REFERENCES pay_periods(org_id, id),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id)
);

-- Documented change to gross pay, always posted into an open month. relates_to_month names the
-- locked month it corrects, if any.
CREATE TABLE pay_adjustments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  teacher_id          uuid NOT NULL,
  pay_month           date NOT NULL CHECK (extract(day FROM pay_month) = 1),
  relates_to_month    date,
  teaching_session_id uuid,
  amount_cents        bigint NOT NULL CHECK (amount_cents <> 0),
  minutes             int NOT NULL DEFAULT 0,
  reason              text NOT NULL CHECK (length(reason) >= 5),
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id),
  FOREIGN KEY (org_id, teaching_session_id) REFERENCES teaching_sessions(org_id, id)
);
CREATE INDEX pay_adjustments_month ON pay_adjustments (org_id, teacher_id, pay_month);

-- Payment of gross pay, kept apart from approval. Amounts withheld (tax, contributions, other
-- deductions) are entered by finance; the platform does not calculate tax. Reversals are new rows.
CREATE TABLE pay_disbursements (
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id          uuid NOT NULL REFERENCES organizations(id),
  teacher_id      uuid NOT NULL,
  month           date NOT NULL CHECK (extract(day FROM month) = 1),
  gross_cents     bigint NOT NULL,
  withheld_cents  bigint NOT NULL DEFAULT 0,
  paid_on         date NOT NULL,
  method          text NOT NULL CHECK (method IN ('bank_transfer','cash','other')),
  reference       text,
  idempotency_key text NOT NULL,
  reverses_id     uuid UNIQUE,
  reason          text,
  created_by      uuid NOT NULL REFERENCES users(id),
  created_at      timestamptz NOT NULL,
  UNIQUE (org_id, id),
  UNIQUE (org_id, idempotency_key),
  CHECK ((reverses_id IS NULL AND gross_cents > 0 AND withheld_cents >= 0 AND withheld_cents <= gross_cents)
      OR (reverses_id IS NOT NULL AND gross_cents < 0 AND withheld_cents <= 0 AND reason IS NOT NULL)),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id),
  FOREIGN KEY (org_id, reverses_id) REFERENCES pay_disbursements(org_id, id)
);

-- A teacher's request to correct a record or a statement (requirement 21).
CREATE TABLE pay_correction_requests (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id              uuid NOT NULL REFERENCES organizations(id),
  teacher_id          uuid NOT NULL,
  month               date NOT NULL CHECK (extract(day FROM month) = 1),
  teaching_session_id uuid,
  message             text NOT NULL,
  status              text NOT NULL DEFAULT 'open' CHECK (status IN ('open','resolved','declined')),
  resolution          text,
  resolved_by         uuid REFERENCES users(id),
  resolved_at         timestamptz,
  created_by          uuid NOT NULL REFERENCES users(id),
  created_at          timestamptz NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, teacher_id) REFERENCES teachers(org_id, id),
  FOREIGN KEY (org_id, teaching_session_id) REFERENCES teaching_sessions(org_id, id)
);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['pay_periods','pay_statements','pay_adjustments','pay_disbursements','pay_correction_requests'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
