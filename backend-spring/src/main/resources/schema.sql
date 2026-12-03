CREATE TABLE IF NOT EXISTS accounts (
  id VARCHAR(36) PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  salt VARCHAR(64) NOT NULL,
  password_hash VARCHAR(128) NOT NULL,
  created_at VARCHAR(40) NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash VARCHAR(64) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_id_idx ON sessions(user_id);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS auth_provider VARCHAR(16) NOT NULL DEFAULT 'password';
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS persistent_expires_at BIGINT;
CREATE TABLE IF NOT EXISTS google_identities (
  subject VARCHAR(255) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL UNIQUE REFERENCES accounts(id) ON DELETE CASCADE,
  email VARCHAR(254) NOT NULL,
  name VARCHAR(200),
  given_name VARCHAR(100),
  family_name VARCHAR(100),
  picture VARCHAR(2048)
);
CREATE TABLE IF NOT EXISTS google_login_attempts (
  ticket_hash VARCHAR(64) PRIMARY KEY,
  state_hash VARCHAR(64) NOT NULL UNIQUE,
  verifier TEXT NOT NULL,
  nonce TEXT NOT NULL,
  expires_at BIGINT NOT NULL,
  status VARCHAR(16) NOT NULL,
  target_user_id VARCHAR(36) REFERENCES accounts(id) ON DELETE CASCADE,
  target_session_hash VARCHAR(64),
  user_id VARCHAR(36) REFERENCES accounts(id) ON DELETE CASCADE,
  calendar_connected BOOLEAN NOT NULL DEFAULT FALSE,
  error_code VARCHAR(80),
  error_message VARCHAR(500)
);
ALTER TABLE google_login_attempts ADD COLUMN IF NOT EXISTS platform VARCHAR(16) NOT NULL DEFAULT 'web';
ALTER TABLE google_login_attempts ADD COLUMN IF NOT EXISTS browser_binding_hash VARCHAR(64);
ALTER TABLE google_login_attempts ADD COLUMN IF NOT EXISTS return_code_hash VARCHAR(64);
CREATE INDEX IF NOT EXISTS google_login_expiry_idx ON google_login_attempts(expires_at);
CREATE TABLE IF NOT EXISTS hyundai_owner_sessions (
  user_id VARCHAR(36) PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  state_hash VARCHAR(64) NOT NULL UNIQUE,
  phase VARCHAR(12) NOT NULL,
  access_cipher TEXT,
  confirm_hash VARCHAR(64),
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS hyundai_owner_sessions_expiry_idx ON hyundai_owner_sessions(expires_at);
CREATE TABLE IF NOT EXISTS snapshots (
  user_id VARCHAR(36) PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  revision BIGINT NOT NULL,
  body TEXT NOT NULL,
  updated_at VARCHAR(40) NOT NULL
);
CREATE TABLE IF NOT EXISTS rate_limits (
  bucket VARCHAR(150) PRIMARY KEY,
  attempts INTEGER NOT NULL,
  reset_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS rate_limits_reset_idx ON rate_limits(reset_at);

CREATE TABLE IF NOT EXISTS vehicle_catalog (
  id VARCHAR(80) PRIMARY KEY,
  manufacturer VARCHAR(80) NOT NULL,
  model VARCHAR(100) NOT NULL,
  generation VARCHAR(100) NOT NULL,
  year_from INTEGER NOT NULL,
  year_to INTEGER,
  powertrains VARCHAR(64) NOT NULL,
  image_object_key VARCHAR(200) NOT NULL,
  image_source_url VARCHAR(1500) NOT NULL,
  image_author VARCHAR(300) NOT NULL,
  image_license VARCHAR(100) NOT NULL,
  image_license_url VARCHAR(500) NOT NULL,
  representative BOOLEAN NOT NULL,
  note VARCHAR(1000) NOT NULL
);
CREATE INDEX IF NOT EXISTS vehicle_catalog_manufacturer_idx ON vehicle_catalog(manufacturer);
CREATE TABLE IF NOT EXISTS vehicle_launch_specs (
  catalog_id VARCHAR(80) PRIMARY KEY REFERENCES vehicle_catalog(id),
  content_hash VARCHAR(64) NOT NULL,
  spec_body TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS registered_vehicles (
  user_id VARCHAR(36) NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  vehicle_id VARCHAR(100) NOT NULL,
  catalog_id VARCHAR(80) REFERENCES vehicle_catalog(id),
  name VARCHAR(60) NOT NULL,
  model VARCHAR(100) NOT NULL,
  powertrain VARCHAR(3) NOT NULL,
  odometer_km DOUBLE PRECISION NOT NULL,
  created_at VARCHAR(40) NOT NULL,
  updated_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (user_id, vehicle_id)
);
ALTER TABLE registered_vehicles ADD COLUMN IF NOT EXISTS manufacturer VARCHAR(60);
ALTER TABLE registered_vehicles ADD COLUMN IF NOT EXISTS model_name VARCHAR(100);
ALTER TABLE registered_vehicles ADD COLUMN IF NOT EXISTS model_year INTEGER;
ALTER TABLE registered_vehicles ADD COLUMN IF NOT EXISTS fuel VARCHAR(60);


CREATE TABLE IF NOT EXISTS vehicle_sample_status (
  user_id VARCHAR(36) NOT NULL,
  vehicle_id VARCHAR(100) NOT NULL,
  source VARCHAR(40) NOT NULL,
  body TEXT NOT NULL,
  saved_at VARCHAR(40) NOT NULL,
  PRIMARY KEY (user_id, vehicle_id),
  UNIQUE (user_id, source),
  FOREIGN KEY (user_id, vehicle_id) REFERENCES registered_vehicles(user_id, vehicle_id) ON DELETE CASCADE
);


CREATE TABLE IF NOT EXISTS paid_budget_lock (id INTEGER PRIMARY KEY);
INSERT INTO paid_budget_lock (id) SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM paid_budget_lock WHERE id=1);
CREATE TABLE IF NOT EXISTS paid_api_calls (
  id VARCHAR(36) PRIMARY KEY,
  utc_day VARCHAR(10) NOT NULL,
  subject_hash VARCHAR(64) NOT NULL,
  feature VARCHAR(16) NOT NULL,
  amount_microusd BIGINT NOT NULL,
  lease_until BIGINT NOT NULL,
  status VARCHAR(12) NOT NULL
);
CREATE INDEX IF NOT EXISTS paid_api_calls_utc_idx ON paid_api_calls(utc_day);
CREATE INDEX IF NOT EXISTS paid_api_calls_lease_idx ON paid_api_calls(lease_until);

CREATE TABLE IF NOT EXISTS web_push_identity (
  id INTEGER PRIMARY KEY, public_key VARCHAR(100) NOT NULL, private_key VARCHAR(64) NOT NULL
);
CREATE TABLE IF NOT EXISTS web_drive_reminders (
  token VARCHAR(36) PRIMARY KEY,
  user_id VARCHAR(36) NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  device VARCHAR(36) NOT NULL, reminder_id VARCHAR(400) NOT NULL,
  kind VARCHAR(12) NOT NULL, title VARCHAR(200) NOT NULL, destination VARCHAR(160) NOT NULL,
  event_at BIGINT NOT NULL, due_at BIGINT NOT NULL,
  endpoint VARCHAR(2048) NOT NULL, public_key VARCHAR(100) NOT NULL, auth_key VARCHAR(32) NOT NULL,
  UNIQUE (user_id,device,reminder_id)
);
ALTER TABLE web_drive_reminders ADD COLUMN IF NOT EXISTS route_plan TEXT;
CREATE INDEX IF NOT EXISTS web_drive_due_idx ON web_drive_reminders(due_at);
