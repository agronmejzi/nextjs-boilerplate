-- 038_login_security (DEF-21, DEF-17): account-level sign-in throttling.
-- One row per account key (sha256 of the lower-cased email, or of the user id for second-factor codes), so guessing
-- from many IP addresses still locks the targeted account for a short time. Unknown emails get a row too, so the
-- response does not reveal whether an account exists. Holds no personal data in clear text.
CREATE TABLE login_throttle (
  key_hash     text PRIMARY KEY,
  failures     int NOT NULL DEFAULT 0,
  window_start timestamptz NOT NULL,
  locked_until timestamptz
);
CREATE INDEX login_throttle_window ON login_throttle (window_start);
