import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS vault_runs (
  id TEXT PRIMARY KEY,
  vault_code TEXT NOT NULL,
  tier_id TEXT NOT NULL,
  tier_snapshot TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'overtime', 'celebrate', 'completed', 'archived')),
  is_simulated INTEGER NOT NULL DEFAULT 0 CHECK (is_simulated IN (0, 1)),
  run_mode TEXT NOT NULL DEFAULT 'real' CHECK (run_mode IN ('sandbox', 'beta', 'real')),
  target_hp INTEGER NOT NULL,
  damage_dealt INTEGER NOT NULL DEFAULT 0,
  overtime_coins INTEGER NOT NULL DEFAULT 0,
  mvp_handle TEXT,
  mvp_user_id TEXT,
  mvp_damage INTEGER NOT NULL DEFAULT 0,
  final_blow_handle TEXT,
  final_blow_user_id TEXT,
  final_blow_gift_name TEXT,
  final_blow_coins INTEGER,
  fx_nzd_per_usd_snapshot REAL NOT NULL,
  exchange_yield_snapshot REAL NOT NULL,
  tax_rate_snapshot REAL NOT NULL,
  started_at TEXT NOT NULL,
  cracked_at TEXT,
  finalized_at TEXT,
  archived_at TEXT
);

CREATE TABLE IF NOT EXISTS raider_totals (
  vault_run_id TEXT NOT NULL REFERENCES vault_runs(id) ON DELETE CASCADE,
  handle TEXT NOT NULL,
  tiktok_user_id TEXT NOT NULL,
  dmg INTEGER NOT NULL DEFAULT 0,
  first_reached_at TEXT NOT NULL,
  last_hit_at TEXT NOT NULL,
  PRIMARY KEY (vault_run_id, handle)
);

CREATE TABLE IF NOT EXISTS gift_events (
  id TEXT PRIMARY KEY,
  idempotency_key TEXT NOT NULL UNIQUE,
  vault_run_id TEXT NOT NULL REFERENCES vault_runs(id) ON DELETE CASCADE,
  tiktok_user_id TEXT NOT NULL,
  handle TEXT NOT NULL,
  gift_id INTEGER NOT NULL,
  gift_name TEXT NOT NULL,
  delta_count INTEGER NOT NULL,
  unit_coins INTEGER NOT NULL,
  total_coins INTEGER NOT NULL,
  phase TEXT NOT NULL CHECK (phase IN ('active', 'overtime')),
  is_simulated INTEGER NOT NULL DEFAULT 0 CHECK (is_simulated IN (0, 1)),
  source TEXT NOT NULL CHECK (source IN ('tiktok_connector', 'tikfinity', 'simulator')),
  fx_nzd_per_usd_snapshot REAL NOT NULL,
  occurred_at TEXT NOT NULL,
  synced_at TEXT
);

CREATE TABLE IF NOT EXISTS winner_payouts (
  id TEXT PRIMARY KEY,
  vault_run_id TEXT NOT NULL REFERENCES vault_runs(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('mvp', 'final_blow', 'network_bonus')),
  winner_handle TEXT NOT NULL,
  winner_tiktok_id TEXT,
  prize_gift_name TEXT NOT NULL,
  prize_coins INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'gifted', 'verified', 'void')),
  est_swap_usd REAL NOT NULL,
  est_swap_nzd REAL NOT NULL,
  actual_swap_usd REAL,
  actual_swap_nzd REAL,
  proof_note TEXT,
  created_at TEXT NOT NULL,
  gifted_at TEXT,
  verified_at TEXT,
  updated_by TEXT
);

CREATE TABLE IF NOT EXISTS local_settings (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  settings_json TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sync_outbox (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity_type TEXT NOT NULL CHECK (entity_type IN ('vault_run', 'gift_event', 'winner_payout', 'alert')),
  entity_id TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'synced')),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT,
  next_retry_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  synced_at TEXT
);

CREATE INDEX IF NOT EXISTS idx_sync_outbox_status_retry
  ON sync_outbox (status, next_retry_at);

CREATE INDEX IF NOT EXISTS idx_vault_runs_slot_status_started
  ON vault_runs (is_simulated, status, started_at DESC);

CREATE INDEX IF NOT EXISTS idx_gift_events_vault_run_occurred
  ON gift_events (vault_run_id, occurred_at);
`;

/**
 * Open (or initialize) the local SQLite database in WAL mode with foreign keys
 * and an idempotent schema suitable for durable local-first engine persistence.
 */
export function openVaultDb(dbPath: string): DatabaseSync {
  if (dbPath !== ':memory:') {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }

  const db = new DatabaseSync(dbPath);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    PRAGMA foreign_keys = ON;
    PRAGMA busy_timeout = 5000;
  `);
  db.exec(SCHEMA_SQL);

  // Idempotent migration for existing local SQLite DB files created before run_mode existed
  const cols = db.prepare('PRAGMA table_info(vault_runs)').all() as Array<{ name?: string }>;
  if (!cols.some((c) => c.name === 'run_mode')) {
    db.exec(
      "ALTER TABLE vault_runs ADD COLUMN run_mode TEXT NOT NULL DEFAULT 'real' CHECK (run_mode IN ('sandbox', 'beta', 'real'))",
    );
    db.exec("UPDATE vault_runs SET run_mode = 'sandbox' WHERE is_simulated = 1");
  }

  return db;
}
