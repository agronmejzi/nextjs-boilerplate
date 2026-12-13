-- Requirement 19: optional verification of teaching sessions (room QR, location at start/end, school network).
-- Only results are stored: method, pass/fail, distance rounded to 10 m. No coordinates, no tracking.
ALTER TABLE organizations
  ADD COLUMN verify_mode text NOT NULL DEFAULT 'off' CHECK (verify_mode IN ('off','flag','require')),
  ADD COLUMN verify_methods text[] NOT NULL DEFAULT '{}',
  ADD COLUMN verify_at text[] NOT NULL DEFAULT '{start}';

ALTER TABLE campuses
  ADD COLUMN latitude double precision CHECK (latitude BETWEEN -90 AND 90),
  ADD COLUMN longitude double precision CHECK (longitude BETWEEN -180 AND 180),
  ADD COLUMN radius_m int NOT NULL DEFAULT 150 CHECK (radius_m BETWEEN 20 AND 5000),
  ADD COLUMN allowed_networks text[] NOT NULL DEFAULT '{}';

-- Short code printed on the room's QR sticker. Rotating it invalidates old stickers.
ALTER TABLE rooms ADD COLUMN qr_code text;
CREATE UNIQUE INDEX rooms_qr_code ON rooms (org_id, qr_code) WHERE qr_code IS NOT NULL;

ALTER TABLE teaching_session_events ADD COLUMN verification jsonb;
