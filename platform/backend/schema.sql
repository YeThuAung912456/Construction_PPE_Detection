CREATE TABLE IF NOT EXISTS models (
  id text PRIMARY KEY, name text NOT NULL, version text NOT NULL,
  status text NOT NULL CHECK (status IN ('Production', 'Available')),
  classes text[] NOT NULL, precision double precision
);
CREATE TABLE IF NOT EXISTS cameras (
  id text PRIMARY KEY, name text NOT NULL, zone text NOT NULL,
  status text NOT NULL DEFAULT 'Online' CHECK (status IN ('Online','Offline','Maintenance')),
  model_id text REFERENCES models(id), media_path text, last_seen timestamptz
);
CREATE TABLE IF NOT EXISTS platform_accounts (
  username text PRIMARY KEY, password_hash bytea NOT NULL,
  role text NOT NULL CHECK (role IN ('Owner', 'Admin', 'User'))
);
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conrelid = 'platform_accounts'::regclass AND conname = 'platform_accounts_role_check'
      AND position('Owner' IN pg_get_constraintdef(oid)) > 0
  ) THEN
    ALTER TABLE platform_accounts DROP CONSTRAINT IF EXISTS platform_accounts_role_check;
    ALTER TABLE platform_accounts ADD CONSTRAINT platform_accounts_role_check CHECK (role IN ('Owner', 'Admin', 'User'));
  END IF;
END $$;
CREATE UNIQUE INDEX IF NOT EXISTS platform_single_owner ON platform_accounts (role) WHERE role = 'Owner';
CREATE TABLE IF NOT EXISTS platform_sessions (
  token_hash bytea PRIMARY KEY, username text NOT NULL REFERENCES platform_accounts(username) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
CREATE TABLE IF NOT EXISTS platform_model (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  model_id text NOT NULL REFERENCES models(id)
);
CREATE TABLE IF NOT EXISTS incidents (
  id text PRIMARY KEY, camera_id text NOT NULL REFERENCES cameras(id),
  violation text NOT NULL, severity text NOT NULL CHECK (severity IN ('High','Medium','Low')),
  occurred_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'Open' CHECK (status IN ('Open','Resolved'))
);
CREATE INDEX IF NOT EXISTS incidents_occurred ON incidents (occurred_at DESC);
CREATE TABLE IF NOT EXISTS frame_samples (
  id text PRIMARY KEY, camera_id text NOT NULL REFERENCES cameras(id),
  observed_at timestamptz NOT NULL, workers integer NOT NULL CHECK (workers >= 0),
  compliant integer NOT NULL CHECK (compliant BETWEEN 0 AND workers)
);
CREATE INDEX IF NOT EXISTS frame_samples_observed ON frame_samples (observed_at);
CREATE TABLE IF NOT EXISTS settings (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  site_name text NOT NULL, timezone text NOT NULL, email_alerts boolean NOT NULL, offline_alerts boolean NOT NULL
);
INSERT INTO settings VALUES (true, 'Construction site', 'Asia/Yangon', false, true) ON CONFLICT DO NOTHING;
