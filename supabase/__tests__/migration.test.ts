import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  DEFAULT_TIERS,
  DEFAULT_ADMIN_SETTINGS,
} from '../../packages/shared/src/index.js';

const MIGRATION_PATH = resolve(
  import.meta.dirname,
  '../migrations/20261207000000_vaultdrop_init.sql',
);

const ALL_TABLES = [
  'admin_users',
  'vault_tiers',
  'admin_settings',
  'vault_runs',
  'gift_events',
  'winner_payouts',
  'admin_commands',
  'engine_heartbeats',
  'engine_alerts',
] as const;

const ADMIN_ALL_POLICY_TABLES = [
  'vault_tiers',
  'admin_settings',
  'vault_runs',
  'gift_events',
  'winner_payouts',
  'admin_commands',
  'engine_heartbeats',
  'engine_alerts',
] as const;

function readMigrationSql(): string {
  expect(existsSync(MIGRATION_PATH)).toBe(true);
  return readFileSync(MIGRATION_PATH, 'utf8');
}

function stripSqlComments(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/--.*$/gm, '');
}

function getTableBody(sql: string, tableName: string): string {
  const regex = new RegExp(
    `CREATE\\s+TABLE\\s+(?:IF\\s+NOT\\s+EXISTS\\s+)?(?:public\\.)?${tableName}\\s*\\(([\\s\\S]*?)\\)\\s*;`,
    'i',
  );
  const match = sql.match(regex);
  expect(match, `Expected CREATE TABLE for ${tableName}`).not.toBeNull();
  return match![1];
}

describe('VaultDrop initial Supabase migration', () => {
  it('exists at supabase/migrations/20261207000000_vaultdrop_init.sql', () => {
    const sql = readMigrationSql();
    expect(sql.trim().length).toBeGreaterThan(0);
  });

  it('defines all 9 required tables', () => {
    const sql = stripSqlComments(readMigrationSql());
    for (const table of ALL_TABLES) {
      getTableBody(sql, table);
    }
  });

  it('defines exact columns, constraints, and checks for every table', () => {
    const sql = stripSqlComments(readMigrationSql());

    const adminUsers = getTableBody(sql, 'admin_users');
    expect(adminUsers).toMatch(/user_id\s+uuid\s+PRIMARY\s+KEY\s+REFERENCES\s+auth\.users\s*\(\s*id\s*\)\s+ON\s+DELETE\s+CASCADE/i);
    expect(adminUsers).toMatch(/email\s+text\s+NOT\s+NULL/i);
    expect(adminUsers).toMatch(/created_at\s+timestamptz\s+NOT\s+NULL\s+DEFAULT\s+now\(\)/i);

    const vaultTiers = getTableBody(sql, 'vault_tiers');
    for (const col of [
      'id\\s+text\\s+PRIMARY\\s+KEY',
      'sort_order\\s+integer\\s+NOT\\s+NULL',
      'name\\s+text\\s+NOT\\s+NULL',
      'prize_name\\s+text\\s+NOT\\s+NULL',
      'mvp_coins\\s+integer\\s+NOT\\s+NULL',
      'final_name\\s+text\\s+NOT\\s+NULL',
      'final_coins\\s+integer\\s+NOT\\s+NULL',
      'net_coins\\s+integer\\s+NOT\\s+NULL',
      'target_hp\\s+integer\\s+NOT\\s+NULL',
      'is_active\\s+boolean\\s+NOT\\s+NULL\\s+DEFAULT\\s+true',
      'updated_at\\s+timestamptz\\s+NOT\\s+NULL\\s+DEFAULT\\s+now\\(\\)',
    ]) {
      expect(vaultTiers).toMatch(new RegExp(col, 'i'));
    }

    const adminSettings = getTableBody(sql, 'admin_settings');
    expect(adminSettings).toMatch(/id\s+integer\s+PRIMARY\s+KEY\s+DEFAULT\s+1\s+CHECK\s*\(\s*id\s*=\s*1\s*\)/i);
    expect(adminSettings).toMatch(/nzd_per_usd\s+numeric\(10,\s*4\)\s+NOT\s+NULL\s+DEFAULT\s+1\.86/i);
    expect(adminSettings).toMatch(/exchange_yield_mode\s+text\s+NOT\s+NULL\s+DEFAULT\s+'inapp'\s+CHECK\s*\(\s*exchange_yield_mode\s+IN\s*\(\s*'inapp'\s*,\s*'cashout_gst'\s*\)\s*\)/i);
    expect(adminSettings).toMatch(/exchange_yield_rate\s+numeric\(6,\s*4\)\s+NOT\s+NULL\s+DEFAULT\s+0\.47/i);
    expect(adminSettings).toMatch(/nz_marginal_tax_rate\s+numeric\(6,\s*4\)\s+NOT\s+NULL\s+DEFAULT\s+0\.33/i);
    expect(adminSettings).toMatch(/nz_acc_levy_rate\s+numeric\(6,\s*4\)\s+NOT\s+NULL\s+DEFAULT\s+0\.016/i);
    expect(adminSettings).toMatch(/active_skin\s+text\s+NOT\s+NULL\s+DEFAULT\s+'christmas'\s+CHECK\s*\(\s*active_skin\s+IN\s*\(\s*'christmas'\s*,\s*'newyear'\s*,\s*'cyber'\s*\)\s*\)/i);
    expect(adminSettings).toMatch(/active_tier_id\s+text\s+NOT\s+NULL\s+DEFAULT\s+'galaxy'\s+REFERENCES\s+(?:public\.)?vault_tiers\s*\(\s*id\s*\)/i);
    expect(adminSettings).toMatch(/overtime_duration_sec\s+integer\s+NOT\s+NULL\s+DEFAULT\s+180/i);
    expect(adminSettings).toMatch(/celebrate_duration_sec\s+integer\s+NOT\s+NULL\s+DEFAULT\s+6/i);
    expect(adminSettings).toMatch(/auto_rollover_next_vault\s+boolean\s+NOT\s+NULL\s+DEFAULT\s+true/i);
    expect(adminSettings).toMatch(/allow_same_user_double_win\s+boolean\s+NOT\s+NULL\s+DEFAULT\s+true/i);
    expect(adminSettings).toMatch(/updated_at\s+timestamptz\s+NOT\s+NULL\s+DEFAULT\s+now\(\)/i);

    const vaultRuns = getTableBody(sql, 'vault_runs');
    expect(vaultRuns).toMatch(/id\s+uuid\s+PRIMARY\s+KEY/i);
    expect(vaultRuns).toMatch(/vault_code\s+text\s+NOT\s+NULL/i);
    expect(vaultRuns).toMatch(/tier_id\s+text\s+NOT\s+NULL\s+REFERENCES\s+(?:public\.)?vault_tiers\s*\(\s*id\s*\)/i);
    expect(vaultRuns).toMatch(/tier_snapshot\s+jsonb\s+NOT\s+NULL/i);
    expect(vaultRuns).toMatch(/status\s+text\s+NOT\s+NULL\s+CHECK\s*\(\s*status\s+IN\s*\(\s*'active'\s*,\s*'overtime'\s*,\s*'celebrate'\s*,\s*'completed'\s*,\s*'archived'\s*\)\s*\)/i);
    expect(vaultRuns).toMatch(/is_simulated\s+boolean\s+NOT\s+NULL\s+DEFAULT\s+false/i);
    expect(vaultRuns).toMatch(/fx_nzd_per_usd_snapshot\s+numeric\(10,\s*4\)/i);
    expect(vaultRuns).toMatch(/exchange_yield_snapshot\s+numeric\(6,\s*4\)/i);
    expect(vaultRuns).toMatch(/tax_rate_snapshot\s+numeric\(6,\s*4\)/i);

    const giftEvents = getTableBody(sql, 'gift_events');
    expect(giftEvents).toMatch(/id\s+uuid\s+PRIMARY\s+KEY/i);
    expect(giftEvents).toMatch(/idempotency_key\s+text\s+NOT\s+NULL\s+UNIQUE/i);
    expect(giftEvents).toMatch(/vault_run_id\s+uuid\s+NOT\s+NULL\s+REFERENCES\s+(?:public\.)?vault_runs\s*\(\s*id\s*\)\s+ON\s+DELETE\s+CASCADE/i);
    expect(giftEvents).toMatch(/phase\s+text\s+NOT\s+NULL\s+CHECK\s*\(\s*phase\s+IN\s*\(\s*'active'\s*,\s*'overtime'\s*\)\s*\)/i);
    expect(giftEvents).toMatch(/is_simulated\s+boolean\s+NOT\s+NULL\s+DEFAULT\s+false/i);
    expect(giftEvents).toMatch(/source\s+text\s+NOT\s+NULL\s+CHECK\s*\(\s*source\s+IN\s*\(\s*'tiktok_connector'\s*,\s*'tikfinity'\s*,\s*'simulator'\s*\)\s*\)/i);
    expect(giftEvents).toMatch(/fx_nzd_per_usd_snapshot\s+numeric\(10,\s*4\)\s+NOT\s+NULL/i);

    const winnerPayouts = getTableBody(sql, 'winner_payouts');
    expect(winnerPayouts).toMatch(/id\s+uuid\s+PRIMARY\s+KEY/i);
    expect(winnerPayouts).toMatch(/vault_run_id\s+uuid\s+NOT\s+NULL\s+REFERENCES\s+(?:public\.)?vault_runs\s*\(\s*id\s*\)\s+ON\s+DELETE\s+CASCADE/i);
    expect(winnerPayouts).toMatch(/role\s+text\s+NOT\s+NULL\s+CHECK\s*\(\s*role\s+IN\s*\(\s*'mvp'\s*,\s*'final_blow'\s*,\s*'network_bonus'\s*\)\s*\)/i);
    expect(winnerPayouts).toMatch(/status\s+text\s+NOT\s+NULL\s+DEFAULT\s+'pending'\s+CHECK\s*\(\s*status\s+IN\s*\(\s*'pending'\s*,\s*'gifted'\s*,\s*'verified'\s*,\s*'void'\s*\)\s*\)/i);
    expect(winnerPayouts).toMatch(/est_swap_usd\s+numeric\(12,\s*2\)\s+NOT\s+NULL/i);
    expect(winnerPayouts).toMatch(/est_swap_nzd\s+numeric\(12,\s*2\)\s+NOT\s+NULL/i);
    expect(winnerPayouts).toMatch(/updated_by\s+uuid\s+REFERENCES\s+auth\.users\s*\(\s*id\s*\)/i);

    const adminCommands = getTableBody(sql, 'admin_commands');
    expect(adminCommands).toMatch(/id\s+uuid\s+PRIMARY\s+KEY\s+DEFAULT\s+gen_random_uuid\(\)/i);
    expect(adminCommands).toMatch(/command_type\s+text\s+NOT\s+NULL\s+CHECK\s*\(\s*command_type\s+IN\s*\(\s*'swap_skin'\s*,\s*'queue_tier'\s*,\s*'reset_vault'\s*,\s*'start_next_vault'\s*,\s*'broadcast_verified_drop'\s*,\s*'switch_adapter'\s*,\s*'simulate_gift'\s*\)\s*\)/i);
    expect(adminCommands).toMatch(/payload\s+jsonb\s+NOT\s+NULL\s+DEFAULT\s+'\{\}'::jsonb/i);
    expect(adminCommands).toMatch(/status\s+text\s+NOT\s+NULL\s+DEFAULT\s+'pending'\s+CHECK\s*\(\s*status\s+IN\s*\(\s*'pending'\s*,\s*'applied'\s*,\s*'failed'\s*\)\s*\)/i);

    const engineHeartbeats = getTableBody(sql, 'engine_heartbeats');
    expect(engineHeartbeats).toMatch(/engine_id\s+text\s+PRIMARY\s+KEY/i);
    expect(engineHeartbeats).toMatch(/tiktok_status\s+text\s+NOT\s+NULL\s+CHECK\s*\(\s*tiktok_status\s+IN\s*\(\s*'connected'\s*,\s*'connecting'\s*,\s*'reconnecting'\s*,\s*'disconnected'\s*,\s*'simulator'\s*\)\s*\)/i);
    expect(engineHeartbeats).toMatch(/adapter_mode\s+text\s+NOT\s+NULL\s+CHECK\s*\(\s*adapter_mode\s+IN\s*\(\s*'tiktok_connector'\s*,\s*'tikfinity'\s*,\s*'simulator'\s*\)\s*\)/i);

    const engineAlerts = getTableBody(sql, 'engine_alerts');
    expect(engineAlerts).toMatch(/id\s+uuid\s+PRIMARY\s+KEY\s+DEFAULT\s+gen_random_uuid\(\)/i);
    expect(engineAlerts).toMatch(/severity\s+text\s+NOT\s+NULL\s+CHECK\s*\(\s*severity\s+IN\s*\(\s*'info'\s*,\s*'warn'\s*,\s*'error'\s*\)\s*\)/i);
    expect(engineAlerts).toMatch(/category\s+text\s+NOT\s+NULL\s+CHECK\s*\(\s*category\s+IN\s*\(\s*'tiktok'\s*,\s*'supabase'\s*,\s*'game'\s*,\s*'accounting'\s*\)\s*\)/i);
  });

  it('enables RLS on all 9 tables with zero anon policies and strict authenticated admin policies', () => {
    const sql = stripSqlComments(readMigrationSql());

    for (const table of ALL_TABLES) {
      const rlsRegex = new RegExp(
        `ALTER\\s+TABLE\\s+(?:public\\.)?${table}\\s+ENABLE\\s+ROW\\s+LEVEL\\s+SECURITY\\s*;`,
        'i',
      );
      expect(sql, `RLS must be enabled on ${table}`).toMatch(rlsRegex);
    }

    // Zero TO anon policies allowed anywhere
    expect(sql).not.toMatch(/CREATE\s+POLICY[\s\S]*?\bTO\s+anon\b/i);

    // public.is_admin() SECURITY DEFINER helper
    expect(sql).toMatch(
      /CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+public\.is_admin\s*\(\s*\)\s+RETURNS\s+boolean\s+LANGUAGE\s+sql\s+STABLE\s+SECURITY\s+DEFINER\s+SET\s+search_path\s*=\s*public\s+AS\s+\$\$[\s\S]*?SELECT\s+EXISTS\s*\(\s*SELECT\s+1\s+FROM\s+public\.admin_users\s+WHERE\s+user_id\s*=\s*auth\.uid\(\)\s*\)/i,
    );

    // admin_users restricted to SELECT own row only
    expect(sql).toMatch(
      /CREATE\s+POLICY\s+[^;]+\s+ON\s+(?:public\.)?admin_users\s+FOR\s+SELECT\s+TO\s+authenticated\s+USING\s*\(\s*user_id\s*=\s*auth\.uid\(\)\s*\)\s*;/i,
    );
    expect(sql).not.toMatch(
      /CREATE\s+POLICY\s+[^;]+\s+ON\s+(?:public\.)?admin_users\s+FOR\s+ALL\b/i,
    );

    // All other 8 tables require public.is_admin() for authenticated FOR ALL
    for (const table of ADMIN_ALL_POLICY_TABLES) {
      const policyRegex = new RegExp(
        `CREATE\\s+POLICY\\s+[^;]+\\s+ON\\s+(?:public\\.)?${table}\\s+FOR\\s+ALL\\s+TO\\s+authenticated\\s+USING\\s*\\(\\s*public\\.is_admin\\(\\)\\s*\\)\\s+WITH\\s+CHECK\\s*\\(\\s*public\\.is_admin\\(\\)\\s*\\)\\s*;`,
        'i',
      );
      expect(sql, `Admin RLS policy missing on ${table}`).toMatch(policyRegex);
    }
  });

  it('creates required indexes and guarded supabase_realtime publication for admin_commands', () => {
    const sql = stripSqlComments(readMigrationSql());

    const expectedIndexes = [
      /CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\w+\s+ON\s+(?:public\.)?gift_events\s*\(\s*vault_run_id\s*,\s*occurred_at\s*\)/i,
      /CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\w+\s+ON\s+(?:public\.)?gift_events\s*\(\s*occurred_at\s*\)/i,
      /CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\w+\s+ON\s+(?:public\.)?winner_payouts\s*\(\s*status\s*,\s*gifted_at\s*\)/i,
      /CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\w+\s+ON\s+(?:public\.)?winner_payouts\s*\(\s*vault_run_id\s*\)/i,
      /CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\w+\s+ON\s+(?:public\.)?admin_commands\s*\(\s*status\s*,\s*created_at\s*\)/i,
      /CREATE\s+INDEX\s+(?:IF\s+NOT\s+EXISTS\s+)?\w+\s+ON\s+(?:public\.)?engine_alerts\s*\(\s*acknowledged\s*,\s*created_at\s+DESC\s*\)/i,
    ];

    for (const idx of expectedIndexes) {
      expect(sql).toMatch(idx);
    }

    // Guarded realtime publication
    expect(sql).toMatch(/pg_publication/i);
    expect(sql).toMatch(/supabase_realtime/i);
    expect(sql).toMatch(
      /ALTER\s+PUBLICATION\s+supabase_realtime\s+ADD\s+TABLE\s+(?:public\.)?admin_commands\s*;/i,
    );
  });

  it('seeds all 5 default tiers with exact HP/coin figures and singleton admin_settings idempotently', () => {
    const sql = stripSqlComments(readMigrationSql());

    for (const tier of Object.values(DEFAULT_TIERS)) {
      const escapedName = tier.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedPrize = tier.prizeName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const escapedFinal = tier.finalName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const rowPattern = new RegExp(
        `\\(\\s*'${tier.id}'\\s*,\\s*${tier.sortOrder}\\s*,\\s*'${escapedName}'\\s*,\\s*'${escapedPrize}'\\s*,\\s*${tier.mvpCoins}\\s*,\\s*'${escapedFinal}'\\s*,\\s*${tier.finalCoins}\\s*,\\s*${tier.netCoins}\\s*,\\s*${tier.targetHp}\\s*,\\s*${tier.isActive}\\s*\\)`,
        'i',
      );
      expect(sql, `Missing exact seed tuple for tier ${tier.id}`).toMatch(rowPattern);
    }

    expect(sql).toMatch(/INSERT\s+INTO\s+(?:public\.)?vault_tiers[\s\S]*?ON\s+CONFLICT[\s\S]*?DO\s+NOTHING/i);

    const s = DEFAULT_ADMIN_SETTINGS;
    const settingsPattern = new RegExp(
      `INSERT\\s+INTO\\s+(?:public\\.)?admin_settings[\\s\\S]*?VALUES\\s*\\(\\s*${s.id}\\s*,\\s*${s.nzdPerUsd}\\s*,\\s*'${s.exchangeYieldMode}'\\s*,\\s*${s.exchangeYieldRate}\\s*,\\s*${s.nzMarginalTaxRate}\\s*,\\s*${s.nzAccLevyRate}\\s*,\\s*'${s.activeSkin}'\\s*,\\s*'${s.activeTierId}'\\s*,\\s*${s.overtimeDurationSec}\\s*,\\s*${s.celebrateDurationSec}\\s*,\\s*${s.autoRolloverNextVault}\\s*,\\s*${s.allowSameUserDoubleWin}\\s*\\)[\\s\\S]*?ON\\s+CONFLICT[\\s\\S]*?DO\\s+NOTHING`,
      'i',
    );
    expect(sql).toMatch(settingsPattern);
  });
});
