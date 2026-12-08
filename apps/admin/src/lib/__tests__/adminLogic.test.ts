import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import type { EngineHeartbeat, WinnerPayout } from '@vaultdrop/shared';
import {
  classifyHeartbeat,
  buildTikTokProfileUrl,
  buildVerifyBroadcastPayload,
  buildWinnerShoutoutMessage,
  validateVoidReason,
  validateNetworkBonusInput,
  validateOperatingExpenseInput,
  computeEstimatedSwapCost,
  formatUptime,
} from '../adminLogic.js';
import {
  fromSupabaseAdminCommand,
  fromSupabaseAdminSettings,
  fromSupabaseEngineAlert,
  fromSupabaseEngineHeartbeat,
  fromSupabaseGiftEvent,
  fromSupabaseOperatingExpense,
  fromSupabaseVaultRun,
  fromSupabaseVaultTier,
  fromSupabaseWinnerPayout,
  isSupabaseConfigured,
  toSupabaseAdminSettings,
  toSupabaseOperatingExpense,
  toSupabaseVaultRun,
  toSupabaseVaultTier,
  toSupabaseWinnerPayout,
} from '../supabase.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const adminRoot = path.resolve(__dirname, '..', '..', '..');

function makeHeartbeat(updatedAt: string): EngineHeartbeat {
  return {
    engineId: 'local-windows-1',
    tiktokStatus: 'connected',
    tiktokUsername: '@creator',
    adapterMode: 'tiktok_connector',
    activeVaultRunId: '11111111-1111-4111-8111-111111111111',
    unsyncedOutboxCount: 0,
    eventsLastMin: 12,
    reconnectCount: 0,
    lastGiftAt: updatedAt,
    localUptimeSec: 120,
    appVersion: '0.1.0',
    updatedAt,
  };
}

function makePayout(overrides: Partial<WinnerPayout> = {}): WinnerPayout {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    vaultRunId: '11111111-1111-4111-8111-111111111111',
    role: 'mvp',
    winnerHandle: '@KiwiRaider',
    winnerTiktokId: 'u-1',
    prizeGiftName: 'Galaxy',
    prizeCoins: 1000,
    status: 'gifted',
    estSwapUsd: 10.64,
    estSwapNzd: 19.79,
    actualSwapUsd: 10.64,
    actualSwapNzd: 19.79,
    proofNote: 'Sent live on TikTok',
    createdAt: '2026-12-06T12:00:00.000Z',
    giftedAt: '2026-12-06T12:05:00.000Z',
    verifiedAt: null,
    updatedBy: null,
    ...overrides,
  };
}

function collectFiles(dir: string): string[] {
  if (!fs.existsSync(dir)) return [];
  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectFiles(full));
    } else if (entry.isFile()) {
      files.push(full);
    }
  }
  return files;
}

describe('classifyHeartbeat (dead-man switch)', () => {
  const nowMs = Date.parse('2026-12-06T12:01:00.000Z');

  it('returns online when heartbeat age is strictly under 20s', () => {
    const hb = makeHeartbeat(new Date(nowMs - 19_000).toISOString());
    expect(classifyHeartbeat(hb, nowMs)).toEqual({
      status: 'online',
      ageSec: 19,
      bannerText: null,
    });
  });

  it('clamps minor forward clock skew to 0s online', () => {
    const hb = makeHeartbeat(new Date(nowMs + 2_000).toISOString());
    expect(classifyHeartbeat(hb, nowMs)).toEqual({
      status: 'online',
      ageSec: 0,
      bannerText: null,
    });
  });

  it('returns degraded when heartbeat age is between 20s and 45s inclusive', () => {
    const hbAt20 = makeHeartbeat(new Date(nowMs - 20_000).toISOString());
    expect(classifyHeartbeat(hbAt20, nowMs)).toEqual({
      status: 'degraded',
      ageSec: 20,
      bannerText: 'Local Engine Heartbeat Delayed',
    });

    const hbAt45 = makeHeartbeat(new Date(nowMs - 45_000).toISOString());
    expect(classifyHeartbeat(hbAt45, nowMs)).toEqual({
      status: 'degraded',
      ageSec: 45,
      bannerText: 'Local Engine Heartbeat Delayed',
    });
  });

  it('returns offline dead-man banner when heartbeat is >45s, null, or invalid timestamp', () => {
    const hbAt46 = makeHeartbeat(new Date(nowMs - 46_000).toISOString());
    expect(classifyHeartbeat(hbAt46, nowMs)).toEqual({
      status: 'offline',
      ageSec: 46,
      bannerText: 'Local Engine Offline — check Windows streaming PC',
    });

    expect(classifyHeartbeat(null, nowMs)).toEqual({
      status: 'offline',
      ageSec: null,
      bannerText: 'Local Engine Offline — check Windows streaming PC',
    });

    const hbInvalid = makeHeartbeat('not-a-date');
    expect(classifyHeartbeat(hbInvalid, nowMs)).toEqual({
      status: 'offline',
      ageSec: null,
      bannerText: 'Local Engine Offline — check Windows streaming PC',
    });
  });
});

describe('buildVerifyBroadcastPayload', () => {
  it('formats handle and comma-separated coin count cleanly', () => {
    const payout = makePayout({
      winnerHandle: '  @TopRaider  ',
      prizeGiftName: 'TTU Banner',
      prizeCoins: 44999,
    });
    expect(buildVerifyBroadcastPayload(payout)).toEqual({
      handle: '@TopRaider',
      prize: 'TTU Banner (44,999)',
    });
  });
});

describe('validateVoidReason', () => {
  it('rejects empty, whitespace-only, and <3 char reasons', () => {
    expect(validateVoidReason('')).toMatchObject({ ok: false });
    expect(validateVoidReason('   ')).toMatchObject({ ok: false });
    expect(validateVoidReason('no')).toMatchObject({ ok: false });
    expect(validateVoidReason('  ab  ')).toMatchObject({ ok: false });
  });

  it('accepts and trims valid reasons of >= 3 chars', () => {
    expect(validateVoidReason('  Duplicate winner entry  ')).toEqual({
      ok: true,
      reason: 'Duplicate winner entry',
    });
  });
});

describe('validateNetworkBonusInput', () => {
  it('rejects empty fields and non-positive or non-integer coin values', () => {
    expect(
      validateNetworkBonusInput({
        vaultRunId: '',
        winnerHandle: '@Helper',
        prizeGiftName: 'Rose',
        prizeCoins: 1,
      }),
    ).toMatchObject({ ok: false });

    expect(
      validateNetworkBonusInput({
        vaultRunId: 'run-1',
        winnerHandle: '   ',
        prizeGiftName: 'Rose',
        prizeCoins: 1,
      }),
    ).toMatchObject({ ok: false });

    expect(
      validateNetworkBonusInput({
        vaultRunId: 'run-1',
        winnerHandle: '@Helper',
        prizeGiftName: ' ',
        prizeCoins: 1,
      }),
    ).toMatchObject({ ok: false });

    expect(
      validateNetworkBonusInput({
        vaultRunId: 'run-1',
        winnerHandle: '@Helper',
        prizeGiftName: 'Rose',
        prizeCoins: 0,
      }),
    ).toMatchObject({ ok: false });

    expect(
      validateNetworkBonusInput({
        vaultRunId: 'run-1',
        winnerHandle: '@Helper',
        prizeGiftName: 'Rose',
        prizeCoins: -50,
      }),
    ).toMatchObject({ ok: false });

    expect(
      validateNetworkBonusInput({
        vaultRunId: 'run-1',
        winnerHandle: '@Helper',
        prizeGiftName: 'Rose',
        prizeCoins: 12.5,
      }),
    ).toMatchObject({ ok: false });
  });

  it('accepts valid network bonus payout inputs', () => {
    expect(
      validateNetworkBonusInput({
        vaultRunId: '11111111-1111-4111-8111-111111111111',
        winnerHandle: '@CoHostNZ',
        prizeGiftName: 'Cap',
        prizeCoins: 99,
      }),
    ).toEqual({ ok: true });
  });
});

describe('computeEstimatedSwapCost & formatUptime', () => {
  it('computes estimated swap USD and NZD using exchangeYieldRate * 200', () => {
    expect(
      computeEstimatedSwapCost(1000, {
        nzdPerUsd: 1.86,
        exchangeYieldRate: 0.47,
      }),
    ).toEqual({
      estSwapUsd: 10.64,
      estSwapNzd: 19.79,
    });
  });

  it('formats engine uptime seconds concisely', () => {
    expect(formatUptime(42)).toBe('42s');
    expect(formatUptime(125)).toBe('2m 05s');
    expect(formatUptime(3665)).toBe('1h 01m');
  });

  it('builds safe TikTok profile URLs and friendly winner shoutout messages', () => {
    expect(buildTikTokProfileUrl('@Kiwi_Raider.99')).toBe(
      'https://www.tiktok.com/@Kiwi_Raider.99',
    );
    expect(buildTikTokProfileUrl('KiwiRaider')).toBe(
      'https://www.tiktok.com/@KiwiRaider',
    );
    expect(buildTikTokProfileUrl('javascript:alert(1)')).toBeNull();
    expect(buildTikTokProfileUrl('   ')).toBeNull();

    const msg = buildWinnerShoutoutMessage({
      winnerHandle: 'KiwiRaider',
      role: 'mvp',
      vaultCode: 'VD-012',
    });
    expect(msg).toContain('@KiwiRaider');
    expect(msg).toContain('#1 MVP Crown');
    expect(msg).toContain('(VD-012)');
    expect(msg.toLowerCase()).not.toContain('coin');
  });
});

describe('supabase snake_case <-> camelCase mappers', () => {
  it('maps vault_tiers, admin_settings, vault_runs, gift_events, winner_payouts, admin_commands, engine_heartbeats, and engine_alerts 1:1', () => {
    const tierRow = {
      id: 'galaxy',
      sort_order: 1,
      name: 'Galaxy Vault',
      prize_name: 'Galaxy',
      mvp_coins: 1000,
      final_name: 'Cap',
      final_coins: 99,
      net_coins: 60,
      target_hp: 2600,
      damage_mode: 'all_gifts',
      is_active: true,
      updated_at: '2026-12-06T12:00:00.000Z',
    };
    const tier = fromSupabaseVaultTier(tierRow);
    expect(tier.prizeName).toBe('Galaxy');
    expect(toSupabaseVaultTier(tier)).toEqual(tierRow);

    const settingsRow = {
      id: 1,
      nzd_per_usd: '1.8600',
      exchange_yield_mode: 'inapp',
      exchange_yield_rate: '0.4700',
      nz_marginal_tax_rate: '0.3300',
      nz_acc_levy_rate: '0.0160',
      active_skin: 'christmas',
      active_tier_id: 'galaxy',
      overtime_duration_sec: 180,
      celebrate_duration_sec: 6,
      auto_rollover_next_vault: true,
      allow_same_user_double_win: true,
      updated_at: '2026-12-06T12:00:00.000Z',
    };
    const settings = fromSupabaseAdminSettings(settingsRow);
    expect(settings.nzdPerUsd).toBe(1.86);
    expect(settings.exchangeYieldRate).toBe(0.47);
    expect(toSupabaseAdminSettings(settings)).toMatchObject({
      id: 1,
      nzd_per_usd: 1.86,
      exchange_yield_mode: 'inapp',
      active_tier_id: 'galaxy',
    });

    const runRow = {
      id: '11111111-1111-4111-8111-111111111111',
      vault_code: 'VD-001',
      tier_id: 'galaxy',
      tier_snapshot: tier,
      status: 'overtime',
      is_simulated: false,
      target_hp: 2600,
      damage_dealt: 2600,
      overtime_coins: 450,
      mvp_handle: '@Kiwi',
      mvp_user_id: 'u-1',
      mvp_damage: 1500,
      final_blow_handle: '@Tui',
      final_blow_user_id: 'u-2',
      final_blow_gift_name: 'Cap',
      final_blow_coins: 99,
      fx_nzd_per_usd_snapshot: '1.8600',
      exchange_yield_snapshot: '0.4700',
      tax_rate_snapshot: '0.3460',
      started_at: '2026-12-06T12:00:00.000Z',
      cracked_at: '2026-12-06T12:03:00.000Z',
      finalized_at: null,
      archived_at: null,
    };
    const run = fromSupabaseVaultRun(runRow);
    expect(run.vaultCode).toBe('VD-001');
    expect(run.finalBlowGiftName).toBe('Cap');
    expect(toSupabaseVaultRun(run)).toMatchObject({
      id: run.id,
      vault_code: 'VD-001',
      overtime_coins: 450,
      final_blow_coins: 99,
    });

    const gift = fromSupabaseGiftEvent({
      id: '33333333-3333-4333-8333-333333333333',
      idempotency_key: 'idem-1',
      vault_run_id: run.id,
      tiktok_user_id: 'u-1',
      handle: '@Kiwi',
      gift_id: 6200,
      gift_name: 'Galaxy',
      delta_count: 1,
      unit_coins: 1000,
      total_coins: 1000,
      phase: 'active',
      is_simulated: false,
      source: 'tiktok_connector',
      fx_nzd_per_usd_snapshot: '1.8600',
      occurred_at: '2026-12-06T12:01:00.000Z',
      synced_at: '2026-12-06T12:01:02.000Z',
    });
    expect(gift.totalCoins).toBe(1000);
    expect(gift.fxNzdPerUsdSnapshot).toBe(1.86);

    const payoutRow = {
      id: '22222222-2222-4222-8222-222222222222',
      vault_run_id: run.id,
      role: 'mvp',
      winner_handle: '@Kiwi',
      winner_tiktok_id: 'u-1',
      prize_gift_name: 'Galaxy',
      prize_coins: 1000,
      status: 'gifted',
      est_swap_usd: '10.64',
      est_swap_nzd: '19.79',
      actual_swap_usd: '10.50',
      actual_swap_nzd: '19.53',
      proof_note: 'Sent on live',
      created_at: '2026-12-06T12:06:00.000Z',
      gifted_at: '2026-12-06T12:08:00.000Z',
      verified_at: null,
      updated_by: null,
    };
    const payout = fromSupabaseWinnerPayout(payoutRow);
    expect(payout.estSwapNzd).toBe(19.79);
    expect(payout.actualSwapNzd).toBe(19.53);
    expect(toSupabaseWinnerPayout(payout)).toMatchObject({
      id: payout.id,
      winner_handle: '@Kiwi',
      actual_swap_nzd: 19.53,
    });

    const cmd = fromSupabaseAdminCommand({
      id: '44444444-4444-4444-8444-444444444444',
      command_type: 'swap_skin',
      payload: { skin: 'cyber' },
      status: 'applied',
      error_message: null,
      created_at: '2026-12-06T12:00:00.000Z',
      applied_at: '2026-12-06T12:00:01.000Z',
    });
    expect(cmd.commandType).toBe('swap_skin');
    expect(cmd.payload).toEqual({ skin: 'cyber' });

    const hb = fromSupabaseEngineHeartbeat({
      engine_id: 'local-windows-1',
      tiktok_status: 'simulator',
      tiktok_username: '',
      adapter_mode: 'simulator',
      active_vault_run_id: run.id,
      unsynced_outbox_count: 3,
      events_last_min: 18,
      reconnect_count: 1,
      last_gift_at: null,
      local_uptime_sec: 400,
      app_version: '0.1.0',
      updated_at: '2026-12-06T12:05:00.000Z',
    });
    expect(hb.tiktokUsername).toBeNull();
    expect(hb.unsyncedOutboxCount).toBe(3);

    const alert = fromSupabaseEngineAlert({
      id: '55555555-5555-4555-8555-555555555555',
      severity: 'warn',
      category: 'supabase',
      message: 'Outbox depth > 10',
      context: { count: 12 },
      acknowledged: false,
      created_at: '2026-12-06T12:05:00.000Z',
    });
    expect(alert.severity).toBe('warn');
    expect(alert.acknowledged).toBe(false);

    const expenseRow = {
      id: '66666666-6666-4666-8666-666666666666',
      incurred_on: '2026-12-07',
      category: 'ai_api',
      vendor: 'Google Cloud / Gemini API',
      description: 'Pip monthly TTS & Flash usage',
      currency: 'USD',
      original_amount: '15.00',
      fx_nzd_per_usd: '1.8600',
      amount_nzd: '27.90',
      business_use_pct: '100.00',
      deductible_nzd: '27.90',
      gst_included: false,
      invoice_ref: 'GCP-2026-12',
      notes: 'Paid via NZ debit',
      created_by: null,
      created_at: '2026-12-07T02:00:00.000Z',
    };
    const expense = fromSupabaseOperatingExpense(expenseRow);
    expect(expense.vendor).toBe('Google Cloud / Gemini API');
    expect(expense.deductibleNzd).toBe(27.9);
    expect(toSupabaseOperatingExpense(expense)).toMatchObject({
      id: expense.id,
      incurred_on: '2026-12-07',
      category: 'ai_api',
      deductible_nzd: 27.9,
      invoice_ref: 'GCP-2026-12',
    });

    expect(
      validateOperatingExpenseInput({
        incurredOn: '2026-12-07',
        category: 'ai_api',
        vendor: 'Google Cloud',
        description: 'Gemini API',
        currency: 'USD',
        originalAmount: 10,
        fxNzdPerUsd: 1.86,
        businessUsePct: 100,
      }),
    ).toEqual({ ok: true });

    expect(
      validateOperatingExpenseInput({
        incurredOn: 'invalid',
        category: 'ai_api',
        vendor: 'Google Cloud',
        description: 'Gemini API',
        currency: 'USD',
        originalAmount: 10,
        fxNzdPerUsd: 1.86,
        businessUsePct: 100,
      }),
    ).toMatchObject({ ok: false });

    expect(
      validateOperatingExpenseInput({
        incurredOn: '2026-12-07',
        category: 'ai_api',
        vendor: 'Google Cloud',
        description: 'Gemini API',
        currency: 'NZD',
        originalAmount: 10,
        fxNzdPerUsd: 1,
        businessUsePct: 150,
      }),
    ).toMatchObject({ ok: false });

    expect(typeof isSupabaseConfigured).toBe('boolean');
  });
});

describe('apps/admin security guard', () => {
  it('contains zero service-role key or role references anywhere in apps/admin/src or static config', () => {
    const srcFiles = collectFiles(path.join(adminRoot, 'src')).filter(
      (filePath) => !filePath.includes(`${path.sep}__tests__${path.sep}`),
    );
    const configFiles = [
      path.join(adminRoot, 'index.html'),
      path.join(adminRoot, 'vite.config.ts'),
      path.join(adminRoot, '.env.example'),
    ].filter((filePath) => fs.existsSync(filePath));
    const allFiles = [...srcFiles, ...configFiles];
    expect(srcFiles.length).toBeGreaterThan(0);

    const forbiddenSnake = ['service', 'role'].join('_');
    const forbiddenEnv = ['SUPABASE', 'SERVICE', 'ROLE', 'KEY'].join('_');

    for (const filePath of allFiles) {
      const content = fs.readFileSync(filePath, 'utf8');
      expect(content.toLowerCase()).not.toContain(forbiddenSnake);
      expect(content.toUpperCase()).not.toContain(forbiddenEnv);
    }
  });
});
