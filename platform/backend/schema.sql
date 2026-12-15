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
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS location_group text NOT NULL DEFAULT '';
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS registry_unit_id text;
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS registry_managed boolean NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS platform_accounts (
  username text PRIMARY KEY, password_hash bytea NOT NULL,
  role text NOT NULL CHECK (role IN ('Owner', 'Admin', 'User'))
);
ALTER TABLE platform_accounts ADD COLUMN IF NOT EXISTS registry_account_id uuid NOT NULL DEFAULT gen_random_uuid();
CREATE UNIQUE INDEX IF NOT EXISTS platform_registry_account ON platform_accounts(registry_account_id);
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
ALTER TABLE platform_accounts ADD COLUMN IF NOT EXISTS features text[] NOT NULL
  DEFAULT ARRAY['live','overview','cameras','incidents','reports','models','settings'];
ALTER TABLE platform_accounts ADD COLUMN IF NOT EXISTS created_by text
  REFERENCES platform_accounts(username) ON UPDATE CASCADE ON DELETE SET NULL;
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS created_by text
  REFERENCES platform_accounts(username) ON UPDATE CASCADE ON DELETE SET NULL;
CREATE INDEX IF NOT EXISTS cameras_created_by ON cameras (created_by);
CREATE OR REPLACE FUNCTION camera_visible(creator text, viewer text, viewer_role text)
RETURNS boolean LANGUAGE sql STABLE AS $$
  SELECT viewer_role = 'Owner' OR creator = viewer OR (
    viewer_role = 'Admin' AND EXISTS (
      SELECT 1 FROM platform_accounts WHERE username = creator AND role = 'User' AND created_by = viewer
    )
  );
$$;
CREATE TABLE IF NOT EXISTS platform_sessions (
  token_hash bytea PRIMARY KEY, username text NOT NULL REFERENCES platform_accounts(username) ON UPDATE CASCADE ON DELETE CASCADE,
  expires_at timestamptz NOT NULL
);
DO $$
DECLARE
  fk record;
BEGIN
  FOR fk IN SELECT * FROM (VALUES
      ('platform_accounts', 'platform_accounts_created_by_fkey', 'created_by', 'SET NULL'),
      ('cameras', 'cameras_created_by_fkey', 'created_by', 'SET NULL'),
      ('platform_sessions', 'platform_sessions_username_fkey', 'username', 'CASCADE')
    ) AS references_to_accounts(table_name, constraint_name, column_name, delete_action)
  LOOP
    IF EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass(fk.table_name)
       AND conname = fk.constraint_name AND confupdtype <> 'c') THEN
      EXECUTE format('ALTER TABLE %I DROP CONSTRAINT %I, ADD CONSTRAINT %I FOREIGN KEY (%I)
        REFERENCES platform_accounts(username) ON UPDATE CASCADE ON DELETE %s',
        fk.table_name, fk.constraint_name, fk.constraint_name, fk.column_name, fk.delete_action);
    END IF;
  END LOOP;
END $$;
CREATE TABLE IF NOT EXISTS model_grants (
  username text NOT NULL REFERENCES platform_accounts(username) ON UPDATE CASCADE ON DELETE CASCADE,
  model_id text NOT NULL REFERENCES models(id) ON DELETE CASCADE,
  PRIMARY KEY (username, model_id)
);
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS detection_tools text[];
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS configured_by text REFERENCES platform_accounts(username) ON UPDATE CASCADE ON DELETE RESTRICT;
ALTER TABLE cameras ADD COLUMN IF NOT EXISTS sample_ms integer CHECK (sample_ms BETWEEN 100 AND 5000);
CREATE OR REPLACE FUNCTION model_allowed(actor text, selected text) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS(SELECT 1 FROM platform_accounts WHERE username=actor AND role='Owner')
 OR EXISTS(SELECT 1 FROM model_grants WHERE username=actor AND model_id=selected);
$$;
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
