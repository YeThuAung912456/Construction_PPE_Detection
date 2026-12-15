CREATE TABLE IF NOT EXISTS registry_customer (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    name text NOT NULL UNIQUE
);
CREATE TABLE IF NOT EXISTS registry_site (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id uuid NOT NULL REFERENCES registry_customer(id),
    name text NOT NULL,
    UNIQUE (customer_id, id),
    UNIQUE (customer_id, name)
);
CREATE TABLE IF NOT EXISTS registry_device (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id uuid NOT NULL REFERENCES registry_customer(id),
    site_id uuid NOT NULL,
    unit_id text NOT NULL CHECK (unit_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'),
    name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('CCTV', 'NVR')),
    manufacturer text NOT NULL,
    model text NOT NULL,
    firmware text NOT NULL,
    FOREIGN KEY (customer_id, site_id) REFERENCES registry_site(customer_id, id),
    UNIQUE (customer_id, id),
    UNIQUE (customer_id, unit_id)
);
CREATE TABLE IF NOT EXISTS registry_channel (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    customer_id uuid NOT NULL REFERENCES registry_customer(id),
    device_id uuid NOT NULL,
    number integer NOT NULL CHECK (number BETWEEN 1 AND 256),
    unit_id text NOT NULL CHECK (unit_id ~ '^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$'),
    name text NOT NULL,
    protocol text NOT NULL CHECK (protocol IN ('rtsp', 'rtmp', 'srt')),
    FOREIGN KEY (customer_id, device_id) REFERENCES registry_device(customer_id, id),
    UNIQUE (customer_id, unit_id),
    UNIQUE (device_id, number)
);
ALTER TABLE registry_device ADD COLUMN IF NOT EXISTS platform_account_id uuid;
ALTER TABLE registry_device ADD COLUMN IF NOT EXISTS provisioning_request_id uuid;
CREATE UNIQUE INDEX IF NOT EXISTS registry_provisioning_request
    ON registry_device(provisioning_request_id);
CREATE TABLE IF NOT EXISTS registry_credential (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    channel_id uuid NOT NULL REFERENCES registry_channel(id),
    secret_hash bytea NOT NULL CHECK (length(secret_hash) = 32),
    created_at timestamptz NOT NULL DEFAULT now(),
    revoked_at timestamptz
);
ALTER TABLE registry_channel ADD COLUMN IF NOT EXISTS ingest_enabled_at timestamptz;
CREATE INDEX IF NOT EXISTS registry_ingest_queue
    ON registry_channel(ingest_enabled_at, id) WHERE ingest_enabled_at IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS registry_active_credential ON registry_credential(channel_id) WHERE revoked_at IS NULL;
CREATE TABLE IF NOT EXISTS registry_audit (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    customer_id uuid NOT NULL REFERENCES registry_customer(id),
    channel_id uuid NOT NULL REFERENCES registry_channel(id),
    operation text NOT NULL,
    previous_unit_id text,
    current_unit_id text,
    occurred_at timestamptz NOT NULL DEFAULT now()
);
