-- 032_transport: school transport (requirement 40). Positions are stored only for trips, never for people, and
-- guardians see them only inside the trip's time window (enforced in the service).
CREATE TABLE transport_vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  plate text NOT NULL, capacity int NOT NULL CHECK (capacity > 0), notes text, active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL, UNIQUE (org_id, plate), UNIQUE (org_id, id)
);
CREATE TABLE transport_drivers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL, phone text, user_id uuid REFERENCES users(id), license_expires_on date, active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL, UNIQUE (org_id, id)
);
CREATE TABLE transport_routes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  name text NOT NULL, campus_id uuid NOT NULL, direction text NOT NULL CHECK (direction IN ('to_school','from_school')),
  vehicle_id uuid, driver_id uuid, departure_time time NOT NULL, weekdays int[] NOT NULL,
  monthly_fare_cents bigint NOT NULL CHECK (monthly_fare_cents >= 0), active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL, UNIQUE (org_id, id),
  FOREIGN KEY (org_id, campus_id) REFERENCES campuses(org_id, id),
  FOREIGN KEY (org_id, vehicle_id) REFERENCES transport_vehicles(org_id, id),
  FOREIGN KEY (org_id, driver_id) REFERENCES transport_drivers(org_id, id)
);
CREATE TABLE transport_stops (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  route_id uuid NOT NULL, position int NOT NULL, name text NOT NULL, offset_minutes int NOT NULL CHECK (offset_minutes >= 0),
  lat double precision, lng double precision, UNIQUE (route_id, position), UNIQUE (org_id, id),
  FOREIGN KEY (org_id, route_id) REFERENCES transport_routes(org_id, id)
);
CREATE TABLE transport_assignments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  student_id uuid NOT NULL, route_id uuid NOT NULL, stop_id uuid NOT NULL, valid_from date NOT NULL, valid_to date,
  fare_cents bigint NOT NULL CHECK (fare_cents >= 0), created_by uuid REFERENCES users(id), created_at timestamptz NOT NULL,
  UNIQUE (org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id),
  FOREIGN KEY (org_id, route_id) REFERENCES transport_routes(org_id, id),
  FOREIGN KEY (org_id, stop_id) REFERENCES transport_stops(org_id, id)
);
CREATE TABLE transport_trips (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  route_id uuid NOT NULL, local_date date NOT NULL, departure_at timestamptz NOT NULL,
  status text NOT NULL DEFAULT 'planned' CHECK (status IN ('planned','in_progress','completed','cancelled')),
  started_at timestamptz, ended_at timestamptz, cancel_reason text, stop_arrivals jsonb NOT NULL DEFAULT '{}',
  last_lat double precision, last_lng double precision, last_location_at timestamptz,
  UNIQUE (route_id, local_date), UNIQUE (org_id, id),
  FOREIGN KEY (org_id, route_id) REFERENCES transport_routes(org_id, id)
);
-- Append-only trip history: actions, positions and scans.
CREATE TABLE transport_trip_events (
  id bigserial PRIMARY KEY, org_id uuid NOT NULL REFERENCES organizations(id), trip_id uuid NOT NULL,
  type text NOT NULL, stop_id uuid, actor_user_id uuid REFERENCES users(id), lat double precision, lng double precision,
  at timestamptz NOT NULL, idempotency_key text, UNIQUE (org_id, idempotency_key),
  FOREIGN KEY (org_id, trip_id) REFERENCES transport_trips(org_id, id)
);
CREATE TABLE transport_scans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organizations(id),
  trip_id uuid NOT NULL, student_id uuid NOT NULL, stop_id uuid, kind text NOT NULL CHECK (kind IN ('board','alight')),
  source text NOT NULL CHECK (source IN ('qr','rfid','manual')), at timestamptz NOT NULL, recorded_by uuid REFERENCES users(id),
  idempotency_key text NOT NULL, UNIQUE (org_id, idempotency_key), UNIQUE (trip_id, student_id, kind),
  FOREIGN KEY (org_id, trip_id) REFERENCES transport_trips(org_id, id),
  FOREIGN KEY (org_id, student_id) REFERENCES students(org_id, id)
);
-- One fare invoice per assignment and month.
CREATE TABLE transport_fare_invoices (
  org_id uuid NOT NULL REFERENCES organizations(id), assignment_id uuid NOT NULL, month text NOT NULL, invoice_id uuid NOT NULL,
  PRIMARY KEY (assignment_id, month),
  FOREIGN KEY (org_id, assignment_id) REFERENCES transport_assignments(org_id, id),
  FOREIGN KEY (org_id, invoice_id) REFERENCES invoices(org_id, id)
);

DO $$ DECLARE t text; BEGIN
  FOREACH t IN ARRAY ARRAY['transport_vehicles','transport_drivers','transport_routes','transport_stops','transport_assignments',
                           'transport_trips','transport_trip_events','transport_scans','transport_fare_invoices'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I
      USING (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)
      WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), '')::uuid)$p$, t);
  END LOOP;
END $$;
