-- Chopline D1 schema. Safe to run more than once.
-- Packs hold recipes only: never audio bytes.
CREATE TABLE IF NOT EXISTS packs (
  pack_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  content_hash TEXT NOT NULL UNIQUE,
  duration REAL NOT NULL,
  slice_points TEXT NOT NULL,
  slices TEXT NOT NULL,
  pattern TEXT NOT NULL,
  settings TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_packs_content_hash ON packs(content_hash);
CREATE INDEX IF NOT EXISTS idx_packs_created_at ON packs(created_at DESC);

-- The registry is the one-row-per-audio-hash guard.
CREATE TABLE IF NOT EXISTS pack_registry (
  content_hash TEXT PRIMARY KEY,
  pack_id TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  FOREIGN KEY (pack_id) REFERENCES packs(pack_id)
);

CREATE TRIGGER IF NOT EXISTS packs_register_hash
AFTER INSERT ON packs
BEGIN
  INSERT OR IGNORE INTO pack_registry(content_hash, pack_id, created_at)
  VALUES (NEW.content_hash, NEW.pack_id, NEW.created_at);
END;

CREATE TABLE IF NOT EXISTS counters (
  name TEXT PRIMARY KEY,
  value INTEGER NOT NULL DEFAULT 0
);

INSERT OR IGNORE INTO counters(name, value) VALUES
  ('packs_saved', 0),
  ('share_views', 0),
  ('picks_views', 0),
  ('wav_exports', 0),
  ('slice_pack_exports', 0);

-- Static app files served by the Worker. Seeded from the app's public/ files at deploy time.
CREATE TABLE IF NOT EXISTS site_assets (
  name TEXT PRIMARY KEY,
  content_type TEXT NOT NULL,
  body TEXT NOT NULL,
  build_id TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
