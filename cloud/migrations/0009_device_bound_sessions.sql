ALTER TABLE devices ADD COLUMN device_secret_hash TEXT;

CREATE INDEX IF NOT EXISTS idx_devices_secret_hash ON devices(device_secret_hash);
