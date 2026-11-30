CREATE TABLE IF NOT EXISTS app_user (
    username text PRIMARY KEY,
    salt bytea NOT NULL,
    password_hash bytea NOT NULL
);

CREATE TABLE IF NOT EXISTS app_session (
    token_hash bytea PRIMARY KEY,
    username text NOT NULL REFERENCES app_user(username) ON DELETE CASCADE,
    expires_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS device (
    unit_id text PRIMARY KEY CHECK (unit_id ~ '^CCTV-[0-9]{6}$'),
    name text NOT NULL,
    publisher_hash bytea NOT NULL,
    enabled boolean NOT NULL DEFAULT true
);
