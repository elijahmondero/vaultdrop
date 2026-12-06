import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_TIERS,
  type AdminCommand,
  type AdminSettings,
  type EngineAlert,
  type EngineHeartbeat,
  type GiftEvent,
  type VaultRun,
  type WinnerPayout,
} from '@vaultdrop/shared';
import { openVaultDb } from '../../storage/db.js';
import { VaultRepository } from '../../storage/repository.js';
import { VaultEngine } from '../../game/engine.js';
import { JsonlLogger } from '../../observability/logger.js';
import type { AdapterStatus } from '../../adapters/types.js';
import {
  SupabaseSyncWorker,
  fromSupabaseAdminCommand,
  fromSupabaseAdminSettings,
  toSupabaseAlert,
  toSupabaseGiftEvent,
  toSupabaseHeartbeat,
  toSupabaseVaultRun,
  toSupabaseWinnerPayout,
  type SupabaseTransport,
} from '../worker.js';

function makeVaultRun(overrides: Partial<VaultRun> = {}): VaultRun {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    vaultCode: 'VD-001',
    tierId: 'galaxy',
    tierSnapshot: DEFAULT_TIERS.galaxy,
    status: 'celebrate',
    isSimulated: false,
    targetHp: 2600,
    damageDealt: 2600,
    overtimeCoins: 300,
    mvpHandle: '@alpha',
    mvpUserId: 'u1',
    mvpDamage: 2000,
    finalBlowHandle: '@bravo',
    finalBlowUserId: 'u2',
    finalBlowGiftName: 'Galaxy',
    finalBlowCoins: 1000,
    fxNzdPerUsdSnapshot: 1.86,
    exchangeYieldSnapshot: 0.47,
    taxRateSnapshot: 0.346,
    startedAt: '2026-12-06T10:00:00.000Z',
    crackedAt: '2026-12-06T10:05:00.000Z',
    finalizedAt: '2026-12-06T10:08:00.000Z',
    archivedAt: null,
    ...overrides,
  };
}

function makeGiftEvent(overrides: Partial<GiftEvent> = {}): GiftEvent {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    idempotencyKey: 'gift:u1:5655:w1:0:1',
    vaultRunId: '11111111-1111-4111-8111-111111111111',
    tiktokUserId: 'u1',
    handle: '@alpha',
    giftId: 5655,
    giftName: 'Galaxy',
    deltaCount: 1,
    unitCoins: 1000,
    totalCoins: 1000,
    phase: 'active',
    isSimulated: false,
    source: 'tiktok_connector',
    fxNzdPerUsdSnapshot: 1.86,
    occurredAt: '2026-12-06T10:01:00.000Z',
    syncedAt: null,
    ...overrides,
  };
}

function makeWinnerPayout(overrides: Partial<WinnerPayout> = {}): WinnerPayout {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    vaultRunId: '11111111-1111-4111-8111-111111111111',
    role: 'mvp',
    winnerHandle: '@alpha',
    winnerTiktokId: 'u1',
    prizeGiftName: 'Galaxy',
    prizeCoins: 1000,
    status: 'pending',
    estSwapUsd: 10.64,
    estSwapNzd: 19.79,
    actualSwapUsd: null,
    actualSwapNzd: null,
    proofNote: null,
    createdAt: '2026-12-06T10:08:00.000Z',
    giftedAt: null,
    verifiedAt: null,
    updatedBy: null,
    ...overrides,
  };
}

class SpySupabaseTransport implements SupabaseTransport {
  public readonly callLog: string[] = [];
  public readonly upsertedRuns: Array<Record<string, unknown>> = [];
  public readonly insertedGifts: Array<Record<string, unknown>> = [];
  public readonly upsertedPayouts: Array<Record<string, unknown>> = [];
  public readonly insertedAlerts: Array<Record<string, unknown>> = [];
  public readonly heartbeats: Array<Record<string, unknown>> = [];
  public pendingCommands: AdminCommand[] = [];
  public readonly commandStatuses: Array<{
    id: string;
    status: 'applied' | 'failed';
    errorMessage?: string;
  }> = [];
  public realtimeListeners: Array<(cmd: AdminCommand) => void> = [];
  public unsubscribedCount = 0;
  public remoteSettings: AdminSettings | null = null;
  public readonly settingsPatches: Array<
    Partial<Pick<AdminSettings, 'activeSkin' | 'activeTierId'>>
  > = [];

  public failUpsertRunsWith: Error | null = null;
  public failInsertGiftsWith: Error | null = null;
  public failFetchSettingsWith: Error | null = null;
  public failPatchSettingsWith: Error | null = null;

  async upsertVaultRuns(rows: Record<string, unknown>[]): Promise<void> {
    this.callLog.push('upsertVaultRuns');
    if (this.failUpsertRunsWith) {
      throw this.failUpsertRunsWith;
    }
    this.upsertedRuns.push(...rows);
  }

  async insertGiftEvents(rows: Record<string, unknown>[]): Promise<void> {
    this.callLog.push('insertGiftEvents');
    if (this.failInsertGiftsWith) {
      throw this.failInsertGiftsWith;
    }
    this.insertedGifts.push(...rows);
  }

  async upsertWinnerPayouts(rows: Record<string, unknown>[]): Promise<void> {
    this.callLog.push('upsertWinnerPayouts');
    this.upsertedPayouts.push(...rows);
  }

  async insertAlerts(rows: Record<string, unknown>[]): Promise<void> {
    this.callLog.push('insertAlerts');
    this.insertedAlerts.push(...rows);
  }

  async upsertHeartbeat(row: Record<string, unknown>): Promise<void> {
    this.callLog.push('upsertHeartbeat');
    this.heartbeats.push(row);
  }

  async fetchPendingCommands(): Promise<AdminCommand[]> {
    this.callLog.push('fetchPendingCommands');
    return [...this.pendingCommands];
  }

  async markCommandStatus(
    id: string,
    status: 'applied' | 'failed',
    errorMessage?: string,
  ): Promise<void> {
    this.callLog.push('markCommandStatus');
    this.commandStatuses.push({ id, status, errorMessage });
  }

  subscribeAdminCommands(onCommand: (cmd: AdminCommand) => void): () => void {
    this.callLog.push('subscribeAdminCommands');
    this.realtimeListeners.push(onCommand);
    return () => {
      this.unsubscribedCount += 1;
    };
  }

  async fetchAdminSettings(): Promise<AdminSettings | null> {
    this.callLog.push('fetchAdminSettings');
    if (this.failFetchSettingsWith) {
      throw this.failFetchSettingsWith;
    }
    return this.remoteSettings ? { ...this.remoteSettings } : null;
  }

  async updateAdminSettingsPatch(
    patch: Partial<Pick<AdminSettings, 'activeSkin' | 'activeTierId'>>,
  ): Promise<void> {
    this.callLog.push('updateAdminSettingsPatch');
    if (this.failPatchSettingsWith) {
      throw this.failPatchSettingsWith;
    }
    this.settingsPatches.push({ ...patch });
  }
}

describe('SupabaseSyncWorker & Mappers', () => {
  const tempDirs: string[] = [];
  const openDbs: DatabaseSync[] = [];

  function createHarness(nowMs = Date.parse('2026-12-06T12:00:00.000Z')) {
    let clockMs = nowMs;
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultdrop-sync-'));
    tempDirs.push(logDir);
    const db = openVaultDb(':memory:');
    openDbs.push(db);
    const repo = new VaultRepository(db);
    const engine = new VaultEngine(
      repo,
      DEFAULT_TIERS,
      { ...DEFAULT_ADMIN_SETTINGS },
      { now: () => clockMs, adapterMode: 'tiktok_connector' },
    );
    engine.hydrate();
    const logger = new JsonlLogger({ logDir, now: () => new Date(clockMs) });
    const adapterStatus: AdapterStatus = {
      mode: 'tiktok_connector',
      state: 'connected',
      username: 'host_nz',
      reconnectCount: 2,
      lastEventAt: '2026-12-06T11:59:50.000Z',
      lastError: null,
    };

    return {
      db,
      repo,
      engine,
      logger,
      adapterStatus,
      getNowMs: () => clockMs,
      setNowMs: (ms: number) => {
        clockMs = ms;
      },
    };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    for (const db of openDbs.splice(0)) {
      try {
        db.close();
      } catch {
        // Ignore already-closed DB
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('maps camelCase entities 1:1 to exact Supabase snake_case columns', () => {
    const run = makeVaultRun();
    expect(toSupabaseVaultRun(run)).toEqual({
      id: '11111111-1111-4111-8111-111111111111',
      vault_code: 'VD-001',
      tier_id: 'galaxy',
      tier_snapshot: DEFAULT_TIERS.galaxy,
      status: 'celebrate',
      is_simulated: false,
      target_hp: 2600,
      damage_dealt: 2600,
      overtime_coins: 300,
      mvp_handle: '@alpha',
      mvp_user_id: 'u1',
      mvp_damage: 2000,
      final_blow_handle: '@bravo',
      final_blow_user_id: 'u2',
      final_blow_gift_name: 'Galaxy',
      final_blow_coins: 1000,
      fx_nzd_per_usd_snapshot: 1.86,
      exchange_yield_snapshot: 0.47,
      tax_rate_snapshot: 0.346,
      started_at: '2026-12-06T10:00:00.000Z',
      cracked_at: '2026-12-06T10:05:00.000Z',
      finalized_at: '2026-12-06T10:08:00.000Z',
      archived_at: null,
    });

    const gift = makeGiftEvent();
    expect(toSupabaseGiftEvent(gift, '2026-12-06T10:01:05.000Z')).toEqual({
      id: '22222222-2222-4222-8222-222222222222',
      idempotency_key: 'gift:u1:5655:w1:0:1',
      vault_run_id: '11111111-1111-4111-8111-111111111111',
      tiktok_user_id: 'u1',
      handle: '@alpha',
      gift_id: 5655,
      gift_name: 'Galaxy',
      delta_count: 1,
      unit_coins: 1000,
      total_coins: 1000,
      phase: 'active',
      is_simulated: false,
      source: 'tiktok_connector',
      fx_nzd_per_usd_snapshot: 1.86,
      occurred_at: '2026-12-06T10:01:00.000Z',
      synced_at: '2026-12-06T10:01:05.000Z',
    });

    const payout = makeWinnerPayout();
    expect(toSupabaseWinnerPayout(payout)).toEqual({
      id: '33333333-3333-4333-8333-333333333333',
      vault_run_id: '11111111-1111-4111-8111-111111111111',
      role: 'mvp',
      winner_handle: '@alpha',
      winner_tiktok_id: 'u1',
      prize_gift_name: 'Galaxy',
      prize_coins: 1000,
      status: 'pending',
      est_swap_usd: 10.64,
      est_swap_nzd: 19.79,
      actual_swap_usd: null,
      actual_swap_nzd: null,
      proof_note: null,
      created_at: '2026-12-06T10:08:00.000Z',
      gifted_at: null,
      verified_at: null,
      updated_by: null,
    });

    const hb: EngineHeartbeat = {
      engineId: 'engine-nz-1',
      tiktokStatus: 'connected',
      tiktokUsername: null,
      adapterMode: 'tiktok_connector',
      activeVaultRunId: '11111111-1111-4111-8111-111111111111',
      unsyncedOutboxCount: 3,
      eventsLastMin: 12,
      reconnectCount: 1,
      lastGiftAt: '2026-12-06T10:01:00.000Z',
      localUptimeSec: 45,
      appVersion: '0.1.0',
      updatedAt: '2026-12-06T10:02:00.000Z',
    };
    expect(toSupabaseHeartbeat(hb)).toEqual({
      engine_id: 'engine-nz-1',
      tiktok_status: 'connected',
      tiktok_username: '',
      adapter_mode: 'tiktok_connector',
      active_vault_run_id: '11111111-1111-4111-8111-111111111111',
      unsynced_outbox_count: 3,
      events_last_min: 12,
      reconnect_count: 1,
      last_gift_at: '2026-12-06T10:01:00.000Z',
      local_uptime_sec: 45,
      app_version: '0.1.0',
      updated_at: '2026-12-06T10:02:00.000Z',
    });

    const alert: EngineAlert = {
      id: '44444444-4444-4444-8444-444444444444',
      severity: 'warn',
      category: 'tiktok',
      message: 'Disconnected',
      context: null,
      acknowledged: false,
      createdAt: '2026-12-06T10:03:00.000Z',
    };
    expect(toSupabaseAlert(alert)).toEqual({
      id: '44444444-4444-4444-8444-444444444444',
      severity: 'warn',
      category: 'tiktok',
      message: 'Disconnected',
      context: {},
      acknowledged: false,
      created_at: '2026-12-06T10:03:00.000Z',
    });

    expect(
      fromSupabaseAdminCommand({
        id: 'cmd-1',
        command_type: 'swap_skin',
        payload: { skin: 'cyber' },
        status: 'pending',
        error_message: null,
        created_at: '2026-12-06T10:04:00.000Z',
        applied_at: null,
      }),
    ).toEqual({
      id: 'cmd-1',
      commandType: 'swap_skin',
      payload: { skin: 'cyber' },
      status: 'pending',
      errorMessage: null,
      createdAt: '2026-12-06T10:04:00.000Z',
      appliedAt: null,
    });

    expect(
      fromSupabaseAdminSettings({
        id: 1,
        nzd_per_usd: '1.9250',
        exchange_yield_mode: 'cashout_gst',
        exchange_yield_rate: '0.4000',
        nz_marginal_tax_rate: '0.3900',
        nz_acc_levy_rate: '0.0167',
        active_skin: 'cyber',
        active_tier_id: 'whale',
        overtime_duration_sec: 120,
        celebrate_duration_sec: 8,
        auto_rollover_next_vault: false,
        allow_same_user_double_win: false,
        updated_at: '2026-12-06T10:05:00.000Z',
      }),
    ).toEqual({
      id: 1,
      nzdPerUsd: 1.925,
      exchangeYieldMode: 'cashout_gst',
      exchangeYieldRate: 0.4,
      nzMarginalTaxRate: 0.39,
      nzAccLevyRate: 0.0167,
      activeSkin: 'cyber',
      activeTierId: 'whale',
      overtimeDurationSec: 120,
      celebrateDurationSec: 8,
      autoRolloverNextVault: false,
      allowSameUserDoubleWin: false,
      updatedAt: '2026-12-06T10:05:00.000Z',
    });
  });

  it('flushOnce() syncs vault_run BEFORE gift_event and winner_payout even when gift_event was queued earlier, deduplicates same-run updates, and marks outbox synced', async () => {
    const { db, repo, engine, logger, adapterStatus, getNowMs } = createHarness();
    const transport = new SpySupabaseTransport();

    // Clear initial hydrate vault_run outbox row so we control exact insertion order
    db.exec('DELETE FROM sync_outbox');

    const runInitial = makeVaultRun({ status: 'active', damageDealt: 1000, finalizedAt: null, crackedAt: null });
    const runFinal = makeVaultRun({ status: 'celebrate', damageDealt: 2600 });
    const gift = makeGiftEvent();
    const payout = makeWinnerPayout();
    const alert: EngineAlert = {
      id: '55555555-5555-4555-8555-555555555555',
      severity: 'info',
      category: 'game',
      message: 'Test alert',
      context: { ok: true },
      acknowledged: false,
      createdAt: '2026-12-06T11:59:00.000Z',
    };

    // Intentionally queue children/alert BEFORE parent vault_run, plus two snapshots of same vault_run
    repo.enqueueOutbox('alert', alert.id, alert, '2026-12-06T11:59:00.000Z');
    repo.enqueueOutbox('gift_event', gift.id, gift, '2026-12-06T11:59:01.000Z');
    repo.enqueueOutbox('winner_payout', payout.id, payout, '2026-12-06T11:59:02.000Z');
    repo.enqueueOutbox('vault_run', runInitial.id, runInitial, '2026-12-06T11:59:03.000Z');
    repo.enqueueOutbox('vault_run', runFinal.id, runFinal, '2026-12-06T11:59:04.000Z');

    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-nz',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 5,
      now: getNowMs,
    });

    const result = await worker.flushOnce();
    expect(result).toEqual({ synced: 5, failed: 0 });
    expect(repo.countPendingOutbox()).toBe(0);

    // Parent vault_runs MUST be called before child gift_events and winner_payouts
    expect(transport.callLog).toEqual([
      'upsertVaultRuns',
      'insertGiftEvents',
      'upsertWinnerPayouts',
      'insertAlerts',
    ]);

    // Deduplicated to the latest run state so Postgres ON CONFLICT never hits same row twice
    expect(transport.upsertedRuns).toHaveLength(1);
    expect(transport.upsertedRuns[0]).toMatchObject({
      id: runFinal.id,
      status: 'celebrate',
      damage_dealt: 2600,
    });
    expect(transport.insertedGifts).toHaveLength(1);
    expect(transport.upsertedPayouts).toHaveLength(1);
    expect(transport.insertedAlerts).toHaveLength(1);
  });

  it('on transport failure schedules exponential backoff, protects child FK order, throttles supabase error alerts, and warns when pending > 10', async () => {
    const { db, repo, engine, logger, adapterStatus, getNowMs, setNowMs } = createHarness();
    const transport = new SpySupabaseTransport();
    db.exec('DELETE FROM sync_outbox');

    const baseMs = getNowMs();
    const run = makeVaultRun();
    repo.enqueueOutbox('vault_run', run.id, run, new Date(baseMs).toISOString());
    // Queue 11 gifts so pending total is 12 (> 10)
    for (let i = 1; i <= 11; i += 1) {
      const g = makeGiftEvent({
        id: `22222222-2222-4222-8222-${String(i).padStart(12, '0')}`,
        idempotencyKey: `key-${i}`,
      });
      repo.enqueueOutbox('gift_event', g.id, g, new Date(baseMs).toISOString());
    }

    transport.failUpsertRunsWith = new Error('Supabase 503');

    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-nz',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 0,
      now: getNowMs,
    });

    const res1 = await worker.flushOnce();
    expect(res1.failed).toBe(1);
    // Child gift_events must NOT be attempted while parent vault_run failed
    expect(transport.callLog).toEqual(['upsertVaultRuns']);

    // Check backoff for vault_run row (attempts 0 -> 1, next_retry_at = baseMs + 1000ms)
    const runRow1 = db
      .prepare("SELECT attempts, last_error, next_retry_at FROM sync_outbox WHERE entity_type = 'vault_run'")
      .get() as { attempts: number; last_error: string; next_retry_at: string };
    expect(runRow1.attempts).toBe(1);
    expect(runRow1.last_error).toContain('Supabase 503');
    expect(Date.parse(runRow1.next_retry_at)).toBe(baseMs + 1000);

    // Expect 1 error alert + 1 queue-depth warn alert enqueued
    const alerts1 = db
      .prepare("SELECT payload_json FROM sync_outbox WHERE entity_type = 'alert'")
      .all()
      .map((r) => JSON.parse(String((r as { payload_json: string }).payload_json)) as EngineAlert);
    expect(alerts1.some((a) => a.category === 'supabase' && a.severity === 'error')).toBe(true);
    expect(
      alerts1.some(
        (a) =>
          a.category === 'supabase' &&
          a.severity === 'warn' &&
          a.message === 'Outbox queue depth exceeded 10 pending items',
      ),
    ).toBe(true);

    // Advance 1s -> vault_run retries and fails again -> backoff 2^1 = 2s, alerts throttled (no new alerts!)
    const retry2Ms = baseMs + 1000;
    setNowMs(retry2Ms);
    // Make gift_events not due or test that alerts don't spam within throttle window
    transport.callLog.length = 0;
    await worker.flushOnce();
    const runRow2 = db
      .prepare("SELECT attempts, next_retry_at FROM sync_outbox WHERE entity_type = 'vault_run'")
      .get() as { attempts: number; next_retry_at: string };
    expect(runRow2.attempts).toBe(2);
    expect(Date.parse(runRow2.next_retry_at)).toBe(retry2Ms + 2000);

    const alertCountAfterSecondFail = (
      db.prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE entity_type = 'alert'").get() as {
        cnt: number;
      }
    ).cnt;
    expect(alertCountAfterSecondFail).toBe(alerts1.length);
  });

  it('never syncs simulated runs or gifts even if present in outbox', async () => {
    const { db, repo, engine, logger, adapterStatus, getNowMs } = createHarness();
    const transport = new SpySupabaseTransport();
    db.exec('DELETE FROM sync_outbox');

    const simRun = makeVaultRun({ id: '99999999-9999-4999-8999-999999999999', isSimulated: true });
    const simGift = makeGiftEvent({
      id: '88888888-8888-4888-8888-888888888888',
      vaultRunId: simRun.id,
      isSimulated: true,
    });
    repo.enqueueOutbox('vault_run', simRun.id, simRun, '2026-12-06T12:00:00.000Z');
    repo.enqueueOutbox('gift_event', simGift.id, simGift, '2026-12-06T12:00:00.000Z');

    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-nz',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 0,
      now: getNowMs,
    });

    await worker.flushOnce();
    expect(transport.upsertedRuns).toHaveLength(0);
    expect(transport.insertedGifts).toHaveLength(0);
    expect(repo.countPendingOutbox()).toBe(0);
  });

  it('sendHeartbeatOnce() sends expected snake_case engine_heartbeats row', async () => {
    const { repo, engine, logger, adapterStatus, getNowMs, setNowMs } = createHarness();
    const transport = new SpySupabaseTransport();

    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-main',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 18,
      now: getNowMs,
    });

    setNowMs(getNowMs() + 42_000);
    await worker.sendHeartbeatOnce();

    expect(transport.heartbeats).toHaveLength(1);
    expect(transport.heartbeats[0]).toEqual({
      engine_id: 'engine-main',
      tiktok_status: 'connected',
      tiktok_username: 'host_nz',
      adapter_mode: 'tiktok_connector',
      active_vault_run_id: engine.getActiveRun().id,
      unsynced_outbox_count: repo.countPendingOutbox(),
      events_last_min: 18,
      reconnect_count: 2,
      last_gift_at: '2026-12-06T11:59:50.000Z',
      local_uptime_sec: 42,
      app_version: '0.1.0',
      updated_at: '2026-12-06T12:00:42.000Z',
    });
  });

  it('pollPendingCommandsOnce() applies valid commands, triggers onSwitchAdapter, rejects simulate_gift in live mode, and deduplicates Realtime + poll', async () => {
    const { repo, engine, logger, adapterStatus, getNowMs } = createHarness();
    const transport = new SpySupabaseTransport();
    const switchedModes: string[] = [];

    const cmdSkin: AdminCommand = {
      id: 'cmd-skin-1',
      commandType: 'swap_skin',
      payload: { skin: 'cyber' },
      status: 'pending',
      createdAt: '2026-12-06T12:00:00.000Z',
    };
    const cmdSimFail: AdminCommand = {
      id: 'cmd-sim-fail',
      commandType: 'simulate_gift',
      payload: { handle: '@hacker', giftName: 'Lion', unitCoins: 29999 },
      status: 'pending',
      createdAt: '2026-12-06T12:00:01.000Z',
    };
    const cmdSwitch: AdminCommand = {
      id: 'cmd-switch-1',
      commandType: 'switch_adapter',
      payload: { mode: 'tikfinity' },
      status: 'pending',
      createdAt: '2026-12-06T12:00:02.000Z',
    };

    transport.pendingCommands = [cmdSkin, cmdSimFail, cmdSwitch];

    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-main',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 0,
      now: getNowMs,
      onSwitchAdapter: (mode) => {
        switchedModes.push(mode);
      },
    });

    await worker.pollPendingCommandsOnce();

    expect(engine.getOverlaySnapshot().skin).toBe('cyber');
    expect(engine.getAdapterMode()).toBe('tikfinity');
    expect(switchedModes).toEqual(['tikfinity']);

    expect(transport.commandStatuses).toEqual([
      { id: 'cmd-skin-1', status: 'applied', errorMessage: undefined },
      {
        id: 'cmd-sim-fail',
        status: 'failed',
        errorMessage: 'simulate_gift is rejected while live adapter mode is active',
      },
      { id: 'cmd-switch-1', status: 'applied', errorMessage: undefined },
    ]);

    // Subsequent poll returning same pending IDs must deduplicate and not re-apply
    await worker.pollPendingCommandsOnce();
    expect(transport.commandStatuses).toHaveLength(3);
  });

  it('retries markCommandStatus(applied) without re-executing applyAdminCommand when ack fails transiently', async () => {
    const { repo, engine, logger, adapterStatus, getNowMs } = createHarness();
    const transport = new SpySupabaseTransport();

    const originalMark = transport.markCommandStatus.bind(transport);
    let failNextMark = true;
    transport.markCommandStatus = async (id, status, errorMessage) => {
      if (failNextMark) {
        failNextMark = false;
        throw new Error('temporary network glitch');
      }
      return originalMark(id, status, errorMessage);
    };

    const applySpy = vi.spyOn(engine, 'applyAdminCommand');
    const cmd: AdminCommand = {
      id: 'cmd-reset-ack-retry',
      commandType: 'reset_vault',
      payload: {},
      status: 'pending',
      createdAt: '2026-12-06T12:00:00.000Z',
    };
    transport.pendingCommands = [cmd];

    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-main',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 0,
      now: getNowMs,
    });

    await worker.pollPendingCommandsOnce();
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(transport.commandStatuses).toEqual([]);

    // Second poll still returns cmd as pending -> must ONLY retry markCommandStatus('applied')
    await worker.pollPendingCommandsOnce();
    expect(applySpy).toHaveBeenCalledTimes(1);
    expect(transport.commandStatuses).toEqual([
      { id: 'cmd-reset-ack-retry', status: 'applied', errorMessage: undefined },
    ]);
  });

  it('does not enqueue recursive meta-alerts when insertAlerts itself fails', async () => {
    const { db, repo, engine, logger, adapterStatus, getNowMs } = createHarness();
    const transport = new SpySupabaseTransport();
    db.exec('DELETE FROM sync_outbox');

    transport.insertAlerts = async () => {
      throw new Error('alerts table unreachable');
    };

    const alert: EngineAlert = {
      id: '66666666-6666-4666-8666-666666666666',
      severity: 'warn',
      category: 'tiktok',
      message: 'Initial warning',
      acknowledged: false,
      createdAt: '2026-12-06T12:00:00.000Z',
    };
    repo.enqueueOutbox('alert', alert.id, alert, '2026-12-06T12:00:00.000Z');

    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-main',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 0,
      now: getNowMs,
    });

    const result = await worker.flushOnce();
    expect(result).toEqual({ synced: 0, failed: 1 });

    const alertOutboxCount = (
      db.prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE entity_type = 'alert'").get() as {
        cnt: number;
      }
    ).cnt;
    expect(alertOutboxCount).toBe(1);
  });

  it('skips child gift_event and winner_payout across batches while parent vault_run is in retry backoff, then flushes them once parent succeeds', async () => {
    const { db, repo, engine, logger, adapterStatus, getNowMs, setNowMs } = createHarness();
    const transport = new SpySupabaseTransport();
    db.exec('DELETE FROM sync_outbox');

    const t0 = getNowMs();
    const run = makeVaultRun();
    const gift = makeGiftEvent();
    const payout = makeWinnerPayout();

    // Enqueue parent vault_run first, and gift + payout
    repo.enqueueOutbox('vault_run', run.id, run, new Date(t0).toISOString());
    repo.enqueueOutbox('gift_event', gift.id, gift, new Date(t0).toISOString());
    repo.enqueueOutbox('winner_payout', payout.id, payout, new Date(t0).toISOString());

    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-main',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 0,
      now: getNowMs,
    });

    // Fail upsertVaultRuns on attempts 0 -> 1s backoff (t0 + 1000) and 1 -> 2s backoff (t0 + 3000)
    // and 2 -> 4s backoff (t0 + 7000) so at t0 + 5000 (2s after tick at t0 + 3000) parent is still backed off
    transport.failUpsertRunsWith = new Error('transient vault_runs 503');

    await worker.flushOnce(); // t0: attempts 0->1, next_retry = t0 + 1000
    setNowMs(t0 + 1000);
    await worker.flushOnce(); // t0+1s: attempts 1->2, next_retry = t0 + 3000
    setNowMs(t0 + 3000);
    await worker.flushOnce(); // t0+3s: attempts 2->3, next_retry = t0 + 7000

    // Now transport recovers, and a 2s tick runs at t0 + 5000 while parent vault_run is still in 4s backoff (due at t0 + 7000)
    transport.failUpsertRunsWith = null;
    transport.callLog.length = 0;
    setNowMs(t0 + 5000);
    await worker.flushOnce();

    // Parent was NOT due yet, so child gift_event and winner_payout MUST NOT have been sent!
    expect(transport.callLog).not.toContain('insertGiftEvents');
    expect(transport.callLog).not.toContain('upsertWinnerPayouts');
    expect(transport.insertedGifts).toHaveLength(0);
    expect(transport.upsertedPayouts).toHaveLength(0);

    // Child rows must NOT have burned any retry attempts while waiting on parent
    const childAttempts = db
      .prepare("SELECT attempts FROM sync_outbox WHERE entity_type IN ('gift_event', 'winner_payout')")
      .all() as Array<{ attempts: number }>;
    expect(childAttempts.map((r) => r.attempts)).toEqual([0, 0]);

    // Advance to t0 + 7000: parent vault_run becomes due, succeeds first, then child gift_event & winner_payout flush immediately
    transport.callLog.length = 0;
    setNowMs(t0 + 7000);
    await worker.flushOnce();

    expect(transport.callLog.slice(0, 3)).toEqual([
      'upsertVaultRuns',
      'insertGiftEvents',
      'upsertWinnerPayouts',
    ]);
    expect(transport.upsertedRuns).toHaveLength(1);
    expect(transport.insertedGifts).toHaveLength(1);
    expect(transport.upsertedPayouts).toHaveLength(1);
    expect(repo.countPendingOutbox()).toBe(0);
  });

  it('runs outbox (2s), command poll (5s), heartbeat (10s), and Realtime loops via start()/stop(), and handles transport=null cleanly', async () => {
    const { repo, engine, logger, adapterStatus, getNowMs } = createHarness();

    // Dry-run mode with null transport
    const dryWorker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport: null,
      engineId: 'engine-dry',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 0,
      now: getNowMs,
    });
    dryWorker.start();
    expect(await dryWorker.flushOnce()).toEqual({ synced: 0, failed: 0 });
    await dryWorker.sendHeartbeatOnce();
    await dryWorker.pollPendingCommandsOnce();
    expect(repo.countPendingOutbox()).toBe(1); // initial hydrate live run remains untouched
    dryWorker.stop();

    // Active transport intervals + Realtime
    const transport = new SpySupabaseTransport();
    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-live',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 1,
      now: getNowMs,
    });

    worker.start();
    expect(transport.realtimeListeners).toHaveLength(1);

    // Realtime INSERT applies immediately
    transport.realtimeListeners[0]({
      id: 'cmd-rt-1',
      commandType: 'swap_skin',
      payload: { skin: 'newyear' },
      status: 'pending',
      createdAt: '2026-12-06T12:00:00.000Z',
    });
    await Promise.resolve();
    expect(engine.getOverlaySnapshot().skin).toBe('newyear');

    // 2s -> flush loop
    await vi.advanceTimersByTimeAsync(2000);
    expect(repo.countPendingOutbox()).toBe(0);

    // 5s -> command poll + settings sync loop
    await vi.advanceTimersByTimeAsync(3000);
    expect(transport.callLog).toContain('fetchPendingCommands');
    expect(transport.callLog).toContain('fetchAdminSettings');

    // 10s -> heartbeat loop
    await vi.advanceTimersByTimeAsync(5000);
    expect(transport.heartbeats).toHaveLength(1);

    worker.stop();
    expect(transport.unsubscribedCount).toBe(1);

    // After stop(), settings_changed listener is detached and timers do not fire
    const callsBefore = transport.callLog.length;
    engine.applyAdminCommand({
      id: 'cmd-after-stop',
      commandType: 'swap_skin',
      payload: { skin: 'cyber' },
      status: 'pending',
      createdAt: '2026-12-06T12:00:20.000Z',
    });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(transport.callLog.length).toBe(callsBefore);
  });

  it('syncSettingsOnce() pulls updated admin_settings from transport, applies them to VaultEngine, and ignores unchanged polls', async () => {
    const { repo, engine, logger, adapterStatus, getNowMs } = createHarness();
    const transport = new SpySupabaseTransport();

    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-settings-pull',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 0,
      now: getNowMs,
    });

    // Empty row returns false cleanly
    expect(await worker.syncSettingsOnce()).toBe(false);

    transport.remoteSettings = {
      ...DEFAULT_ADMIN_SETTINGS,
      nzdPerUsd: 1.98,
      exchangeYieldMode: 'cashout_gst',
      exchangeYieldRate: 0.4,
      nzMarginalTaxRate: 0.39,
      nzAccLevyRate: 0.0167,
      activeSkin: 'cyber',
      activeTierId: 'whale',
      overtimeDurationSec: 90,
      autoRolloverNextVault: false,
      allowSameUserDoubleWin: false,
      updatedAt: '2026-12-06T12:01:00.000Z',
    };

    const overlayEvents: string[] = [];
    engine.on('overlay_event', (ev: { type: string }) => overlayEvents.push(ev.type));

    const applied = await worker.syncSettingsOnce();
    expect(applied).toBe(true);
    expect(engine.getSettings()).toMatchObject({
      nzdPerUsd: 1.98,
      exchangeYieldMode: 'cashout_gst',
      exchangeYieldRate: 0.4,
      nzMarginalTaxRate: 0.39,
      nzAccLevyRate: 0.0167,
      activeSkin: 'cyber',
      activeTierId: 'whale',
      overtimeDurationSec: 90,
      autoRolloverNextVault: false,
      allowSameUserDoubleWin: false,
    });
    expect(engine.getOverlaySnapshot().skin).toBe('cyber');
    expect(overlayEvents).toContain('skin_changed');
    expect(transport.settingsPatches).toEqual([]);

    // Unchanged remote settings (even with a newer updatedAt timestamp) should be ignored
    transport.remoteSettings = {
      ...transport.remoteSettings,
      updatedAt: '2026-12-06T12:02:00.000Z',
    };
    expect(await worker.syncSettingsOnce()).toBe(false);

    // Fetch error is caught and logged cleanly without throwing
    transport.failFetchSettingsWith = new Error('Supabase read timeout');
    expect(await worker.syncSettingsOnce()).toBe(false);
  });

  it('pushes { activeSkin, activeTierId } on swap_skin/queue_tier and avoids clobbering in-flight pushes during syncSettingsOnce()', async () => {
    const { repo, engine, logger, adapterStatus, getNowMs } = createHarness();
    const transport = new SpySupabaseTransport();

    const worker = new SupabaseSyncWorker({
      repo,
      engine,
      logger,
      transport,
      engineId: 'engine-settings-push',
      appVersion: '0.1.0',
      getAdapterStatus: () => adapterStatus,
      getEventsLastMin: () => 0,
      now: getNowMs,
    });

    // 1. swap_skin + queue_tier push back to transport.updateAdminSettingsPatch
    engine.applyAdminCommand({
      id: 'cmd-skin',
      commandType: 'swap_skin',
      payload: { skin: 'cyber' },
      status: 'pending',
      createdAt: '2026-12-06T12:00:00.000Z',
    });
    await Promise.resolve();
    await Promise.resolve();

    engine.applyAdminCommand({
      id: 'cmd-tier',
      commandType: 'queue_tier',
      payload: { tierId: 'whale' },
      status: 'pending',
      createdAt: '2026-12-06T12:00:01.000Z',
    });
    await Promise.resolve();
    await Promise.resolve();

    expect(transport.settingsPatches).toEqual([
      { activeSkin: 'cyber', activeTierId: 'galaxy' },
      { activeSkin: 'cyber', activeTierId: 'whale' },
    ]);

    // 2. While a new push is in flight, syncSettingsOnce() must NOT clobber local activeSkin/activeTierId with stale remote
    let resolvePatch!: () => void;
    const originalPatch = transport.updateAdminSettingsPatch.bind(transport);
    transport.updateAdminSettingsPatch = (patch) => {
      transport.callLog.push('updateAdminSettingsPatch');
      transport.settingsPatches.push({ ...patch });
      return new Promise<void>((resolve) => {
        resolvePatch = resolve;
      });
    };

    engine.applyAdminCommand({
      id: 'cmd-skin-inflight',
      commandType: 'swap_skin',
      payload: { skin: 'newyear' },
      status: 'pending',
      createdAt: '2026-12-06T12:00:02.000Z',
    });

    // Stale remote still has old skin/tier, plus updated accounting FX rate 2.04
    transport.remoteSettings = {
      ...DEFAULT_ADMIN_SETTINGS,
      nzdPerUsd: 2.04,
      activeSkin: 'christmas',
      activeTierId: 'galaxy',
      updatedAt: '2026-12-06T12:00:02.500Z',
    };

    const syncedDuringInflight = await worker.syncSettingsOnce();
    expect(syncedDuringInflight).toBe(true);
    expect(engine.getSettings()).toMatchObject({
      nzdPerUsd: 2.04,
      activeSkin: 'newyear',
      activeTierId: 'whale',
    });

    resolvePatch();
    await Promise.resolve();
    await Promise.resolve();

    // 3. Offline patch failure never throws and retries cleanly on next syncSettingsOnce()
    transport.updateAdminSettingsPatch = originalPatch;
    transport.failPatchSettingsWith = new Error('offline patch error');
    engine.applyAdminCommand({
      id: 'cmd-tier-offline',
      commandType: 'queue_tier',
      payload: { tierId: 'lion' },
      status: 'pending',
      createdAt: '2026-12-06T12:00:03.000Z',
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(engine.getSettings().activeTierId).toBe('lion');

    // Recover network -> next syncSettingsOnce flushes pending patch and preserves 'lion'
    transport.failPatchSettingsWith = null;
    transport.remoteSettings = {
      ...DEFAULT_ADMIN_SETTINGS,
      nzdPerUsd: 2.04,
      activeSkin: 'newyear',
      activeTierId: 'whale',
    };
    await worker.syncSettingsOnce();
    expect(transport.settingsPatches.at(-1)).toEqual({
      activeSkin: 'newyear',
      activeTierId: 'lion',
    });
    expect(engine.getSettings().activeTierId).toBe('lion');
  });
});
