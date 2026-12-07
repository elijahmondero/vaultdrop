import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import type {
  AdapterMode,
  AdminCommand,
  AdminCommandType,
  AdminSettings,
  EngineAlert,
  EngineHeartbeat,
  ExchangeYieldMode,
  GiftEvent,
  SkinKey,
  VaultRun,
  WinnerPayout,
} from '@vaultdrop/shared';
import type { AdapterStatus } from '../adapters/types.js';
import type { EngineSettingsChangedEvent, VaultEngine } from '../game/engine.js';
import type { JsonlLogger } from '../observability/logger.js';
import type { OutboxEntityType, OutboxItem, VaultRepository } from '../storage/repository.js';

const FLUSH_BATCH_LIMIT = 50;
const FLUSH_INTERVAL_MS = 2000;
const COMMAND_POLL_INTERVAL_MS = 5000;
const HEARTBEAT_INTERVAL_MS = 10000;
const ALERT_THROTTLE_MS = 60_000;
const OUTBOX_DEPTH_WARN_THRESHOLD = 10;
const MAX_HANDLED_COMMANDS_CACHE = 500;

export interface SupabaseTransport {
  upsertVaultRuns(rows: Record<string, unknown>[]): Promise<void>;
  insertGiftEvents(rows: Record<string, unknown>[]): Promise<void>;
  upsertWinnerPayouts(rows: Record<string, unknown>[]): Promise<void>;
  insertAlerts(rows: Record<string, unknown>[]): Promise<void>;
  upsertHeartbeat(row: Record<string, unknown>): Promise<void>;
  fetchPendingCommands(): Promise<AdminCommand[]>;
  markCommandStatus(
    id: string,
    status: 'applied' | 'failed',
    errorMessage?: string,
  ): Promise<void>;
  subscribeAdminCommands(onCommand: (cmd: AdminCommand) => void): () => void;
  fetchAdminSettings(): Promise<AdminSettings | null>;
  updateAdminSettingsPatch(
    patch: Partial<Pick<AdminSettings, 'activeSkin' | 'activeTierId' | 'runMode'>>,
  ): Promise<void>;
}

export interface SupabaseSyncWorkerOptions {
  repo: VaultRepository;
  engine: VaultEngine;
  logger: JsonlLogger;
  transport: SupabaseTransport | null;
  engineId?: string;
  appVersion?: string;
  getAdapterStatus: () => AdapterStatus;
  getEventsLastMin?: () => number;
  getLastGiftAt?: () => string | null;
  onSwitchAdapter?: (mode: AdapterMode) => void | Promise<void>;
  onSimControl?: (payload: Record<string, unknown>) => void | Promise<void>;
  onCohostControl?: (payload: Record<string, unknown>) => void | Promise<void>;
  now?: () => number;
}

function formatSyncError(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  return String(err ?? 'Unknown Supabase sync error');
}

/**
 * Map a camelCase `VaultRun` to exact `public.vault_runs` snake_case columns.
 */
export function toSupabaseVaultRun(run: VaultRun): Record<string, unknown> {
  return {
    id: run.id,
    vault_code: run.vaultCode,
    tier_id: run.tierId,
    tier_snapshot: run.tierSnapshot,
    status: run.status,
    is_simulated: run.isSimulated,
    ...(run.runMode !== undefined ? { run_mode: run.runMode } : {}),
    target_hp: run.targetHp,
    damage_dealt: run.damageDealt,
    overtime_coins: run.overtimeCoins,
    mvp_handle: run.mvpHandle,
    mvp_user_id: run.mvpUserId,
    mvp_damage: run.mvpDamage,
    final_blow_handle: run.finalBlowHandle,
    final_blow_user_id: run.finalBlowUserId,
    final_blow_gift_name: run.finalBlowGiftName,
    final_blow_coins: run.finalBlowCoins,
    fx_nzd_per_usd_snapshot: run.fxNzdPerUsdSnapshot,
    exchange_yield_snapshot: run.exchangeYieldSnapshot,
    tax_rate_snapshot: run.taxRateSnapshot,
    started_at: run.startedAt,
    cracked_at: run.crackedAt ?? null,
    finalized_at: run.finalizedAt ?? null,
    archived_at: run.archivedAt ?? null,
  };
}

/**
 * Map a camelCase `GiftEvent` to exact `public.gift_events` snake_case columns.
 */
export function toSupabaseGiftEvent(
  gift: GiftEvent,
  syncedAtIso = new Date().toISOString(),
): Record<string, unknown> {
  return {
    id: gift.id,
    idempotency_key: gift.idempotencyKey,
    vault_run_id: gift.vaultRunId,
    tiktok_user_id: gift.tiktokUserId,
    handle: gift.handle,
    gift_id: gift.giftId,
    gift_name: gift.giftName,
    delta_count: gift.deltaCount,
    unit_coins: gift.unitCoins,
    total_coins: gift.totalCoins,
    phase: gift.phase,
    is_simulated: gift.isSimulated,
    source: gift.source,
    fx_nzd_per_usd_snapshot: gift.fxNzdPerUsdSnapshot,
    occurred_at: gift.occurredAt,
    synced_at: gift.syncedAt ?? syncedAtIso,
  };
}

/**
 * Map a camelCase `WinnerPayout` to exact `public.winner_payouts` snake_case columns.
 */
export function toSupabaseWinnerPayout(payout: WinnerPayout): Record<string, unknown> {
  return {
    id: payout.id,
    vault_run_id: payout.vaultRunId,
    role: payout.role,
    winner_handle: payout.winnerHandle,
    winner_tiktok_id: payout.winnerTiktokId,
    prize_gift_name: payout.prizeGiftName,
    prize_coins: payout.prizeCoins,
    status: payout.status,
    est_swap_usd: payout.estSwapUsd,
    est_swap_nzd: payout.estSwapNzd,
    actual_swap_usd: payout.actualSwapUsd ?? null,
    actual_swap_nzd: payout.actualSwapNzd ?? null,
    proof_note: payout.proofNote ?? null,
    created_at: payout.createdAt,
    gifted_at: payout.giftedAt ?? null,
    verified_at: payout.verifiedAt ?? null,
    updated_by: payout.updatedBy ?? null,
  };
}

/**
 * Map a camelCase `EngineHeartbeat` to exact `public.engine_heartbeats` snake_case columns.
 */
export function toSupabaseHeartbeat(hb: EngineHeartbeat): Record<string, unknown> {
  return {
    engine_id: hb.engineId,
    tiktok_status: hb.tiktokStatus,
    tiktok_username: hb.tiktokUsername ?? '',
    adapter_mode: hb.adapterMode,
    active_vault_run_id: hb.activeVaultRunId,
    unsynced_outbox_count: hb.unsyncedOutboxCount,
    events_last_min: hb.eventsLastMin,
    reconnect_count: hb.reconnectCount,
    last_gift_at: hb.lastGiftAt,
    local_uptime_sec: hb.localUptimeSec,
    app_version: hb.appVersion,
    updated_at: hb.updatedAt,
  };
}

/**
 * Map a camelCase `EngineAlert` to exact `public.engine_alerts` snake_case columns.
 */
export function toSupabaseAlert(alert: EngineAlert): Record<string, unknown> {
  return {
    id: alert.id,
    severity: alert.severity,
    category: alert.category,
    message: alert.message,
    context: alert.context ?? {},
    acknowledged: alert.acknowledged,
    created_at: alert.createdAt,
  };
}

/**
 * Map a `public.admin_commands` snake_case row to camelCase `AdminCommand`.
 */
export function fromSupabaseAdminCommand(row: Record<string, unknown>): AdminCommand {
  const payload =
    row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
      ? (row.payload as Record<string, unknown>)
      : {};

  return {
    id: String(row.id),
    commandType: String(row.command_type) as AdminCommandType,
    payload,
    status: String(row.status) as AdminCommand['status'],
    errorMessage: row.error_message != null ? String(row.error_message) : null,
    createdAt: String(row.created_at),
    appliedAt: row.applied_at != null ? String(row.applied_at) : null,
  };
}

/**
 * Map a `public.admin_settings` snake_case row to camelCase `AdminSettings`.
 */
export function fromSupabaseAdminSettings(row: Record<string, unknown>): AdminSettings {
  return {
    id: Number(row.id),
    nzdPerUsd: Number(row.nzd_per_usd),
    exchangeYieldMode: String(row.exchange_yield_mode) as ExchangeYieldMode,
    exchangeYieldRate: Number(row.exchange_yield_rate),
    nzMarginalTaxRate: Number(row.nz_marginal_tax_rate),
    nzAccLevyRate: Number(row.nz_acc_levy_rate),
    activeSkin: String(row.active_skin) as SkinKey,
    activeTierId: String(row.active_tier_id),
    overtimeDurationSec: Number(row.overtime_duration_sec),
    celebrateDurationSec: Number(row.celebrate_duration_sec),
    autoRolloverNextVault: Boolean(row.auto_rollover_next_vault),
    allowSameUserDoubleWin: Boolean(row.allow_same_user_double_win),
    ...(row.run_mode === 'beta' || row.run_mode === 'real'
      ? { runMode: row.run_mode as 'beta' | 'real' }
      : {}),
    updatedAt: row.updated_at != null ? String(row.updated_at) : undefined,
  };
}

function areAdminSettingsEqual(a: AdminSettings, b: AdminSettings): boolean {
  return (
    a.nzdPerUsd === b.nzdPerUsd &&
    a.exchangeYieldMode === b.exchangeYieldMode &&
    a.exchangeYieldRate === b.exchangeYieldRate &&
    a.nzMarginalTaxRate === b.nzMarginalTaxRate &&
    a.nzAccLevyRate === b.nzAccLevyRate &&
    a.activeSkin === b.activeSkin &&
    a.activeTierId === b.activeTierId &&
    a.overtimeDurationSec === b.overtimeDurationSec &&
    a.celebrateDurationSec === b.celebrateDurationSec &&
    a.autoRolloverNextVault === b.autoRolloverNextVault &&
    a.allowSameUserDoubleWin === b.allowSameUserDoubleWin &&
    (a.runMode ?? 'real') === (b.runMode ?? 'real')
  );
}

/**
 * Create a live `SupabaseTransport` backed by `@supabase/supabase-js` using the
 * server-only `SUPABASE_SERVICE_ROLE_KEY`.
 */
export function createSupabaseTransport(
  url: string,
  serviceRoleKey: string,
): SupabaseTransport {
  const client = createClient(url, serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  return {
    async upsertVaultRuns(rows: Record<string, unknown>[]): Promise<void> {
      if (rows.length === 0) return;
      const { error } = await client.from('vault_runs').upsert(rows, { onConflict: 'id' });
      if (error) {
        throw new Error(`upsertVaultRuns failed: ${error.message}`);
      }
    },

    async insertGiftEvents(rows: Record<string, unknown>[]): Promise<void> {
      if (rows.length === 0) return;
      const { error } = await client
        .from('gift_events')
        .upsert(rows, { onConflict: 'idempotency_key', ignoreDuplicates: true });
      if (error) {
        throw new Error(`insertGiftEvents failed: ${error.message}`);
      }
    },

    async upsertWinnerPayouts(rows: Record<string, unknown>[]): Promise<void> {
      if (rows.length === 0) return;
      const { error } = await client.from('winner_payouts').upsert(rows, { onConflict: 'id' });
      if (error) {
        throw new Error(`upsertWinnerPayouts failed: ${error.message}`);
      }
    },

    async insertAlerts(rows: Record<string, unknown>[]): Promise<void> {
      if (rows.length === 0) return;
      const { error } = await client
        .from('engine_alerts')
        .upsert(rows, { onConflict: 'id', ignoreDuplicates: true });
      if (error) {
        throw new Error(`insertAlerts failed: ${error.message}`);
      }
    },

    async upsertHeartbeat(row: Record<string, unknown>): Promise<void> {
      const { error } = await client
        .from('engine_heartbeats')
        .upsert(row, { onConflict: 'engine_id' });
      if (error) {
        throw new Error(`upsertHeartbeat failed: ${error.message}`);
      }
    },

    async fetchPendingCommands(): Promise<AdminCommand[]> {
      const { data, error } = await client
        .from('admin_commands')
        .select('*')
        .eq('status', 'pending')
        .order('created_at', { ascending: true });
      if (error) {
        throw new Error(`fetchPendingCommands failed: ${error.message}`);
      }
      return (data ?? []).map((row) => fromSupabaseAdminCommand(row as Record<string, unknown>));
    },

    async markCommandStatus(
      id: string,
      status: 'applied' | 'failed',
      errorMessage?: string,
    ): Promise<void> {
      const updateRow: Record<string, unknown> = {
        status,
        error_message: errorMessage ?? null,
        applied_at: status === 'applied' ? new Date().toISOString() : null,
      };
      const { error } = await client.from('admin_commands').update(updateRow).eq('id', id);
      if (error) {
        throw new Error(`markCommandStatus failed: ${error.message}`);
      }
    },

    subscribeAdminCommands(onCommand: (cmd: AdminCommand) => void): () => void {
      const channel = client
        .channel('vaultdrop-admin-commands')
        .on(
          'postgres_changes',
          { event: 'INSERT', schema: 'public', table: 'admin_commands' },
          (payload) => {
            if (payload.new && typeof payload.new === 'object') {
              onCommand(fromSupabaseAdminCommand(payload.new as Record<string, unknown>));
            }
          },
        )
        .subscribe();

      return () => {
        void client.removeChannel(channel);
      };
    },

    async fetchAdminSettings(): Promise<AdminSettings | null> {
      const { data, error } = await client
        .from('admin_settings')
        .select('*')
        .eq('id', 1)
        .maybeSingle();
      if (error) {
        throw new Error(`fetchAdminSettings failed: ${error.message}`);
      }
      return data ? fromSupabaseAdminSettings(data as Record<string, unknown>) : null;
    },

    async updateAdminSettingsPatch(
      patch: Partial<Pick<AdminSettings, 'activeSkin' | 'activeTierId' | 'runMode'>>,
    ): Promise<void> {
      const snakePatch: Record<string, unknown> = {};
      if (patch.activeSkin !== undefined) {
        snakePatch.active_skin = patch.activeSkin;
      }
      if (patch.activeTierId !== undefined) {
        snakePatch.active_tier_id = patch.activeTierId;
      }
      if (patch.runMode !== undefined) {
        snakePatch.run_mode = patch.runMode;
      }
      if (Object.keys(snakePatch).length === 0) {
        return;
      }
      snakePatch.updated_at = new Date().toISOString();
      const { error } = await client.from('admin_settings').update(snakePatch).eq('id', 1);
      if (error) {
        throw new Error(`updateAdminSettingsPatch failed: ${error.message}`);
      }
    },
  };
}

/**
 * Deduplicate items sharing a primary/conflict key while preserving the newest payload
 * in FIFO order so Postgres `INSERT ... ON CONFLICT DO UPDATE` never targets a row twice.
 */
function deduplicateByKey<T>(
  items: OutboxItem[],
  getKey: (payload: T) => string,
  mapRow: (payload: T) => Record<string, unknown>,
): { items: OutboxItem[]; rows: Record<string, unknown>[] } {
  const byKey = new Map<string, Record<string, unknown>>();
  for (const item of items) {
    const payload = item.payload as T;
    byKey.set(getKey(payload), mapRow(payload));
  }
  return {
    items,
    rows: Array.from(byKey.values()),
  };
}

/**
 * Background outbox sync worker, heartbeat publisher, and Realtime/polled
 * remote `admin_commands` executor for Supabase.
 */
export class SupabaseSyncWorker {
  private readonly repo: VaultRepository;
  private readonly engine: VaultEngine;
  private readonly logger: JsonlLogger;
  private readonly transport: SupabaseTransport | null;
  private readonly engineId: string;
  private readonly appVersion: string;
  private readonly getAdapterStatus: () => AdapterStatus;
  private readonly getEventsLastMin: () => number;
  private readonly getLastGiftAt?: () => string | null;
  private readonly onSwitchAdapter?: (mode: AdapterMode) => void | Promise<void>;
  private readonly onSimControl?: (payload: Record<string, unknown>) => void | Promise<void>;
  private readonly onCohostControl?: (payload: Record<string, unknown>) => void | Promise<void>;
  private readonly now: () => number;
  private readonly startedAtMs: number;

  private running = false;
  private flushingPromise: Promise<{ synced: number; failed: number }> | null = null;
  private pollingCommandsPromise: Promise<void> | null = null;
  private syncingSettingsPromise: Promise<boolean> | null = null;
  private settingsPushPromise: Promise<void> | null = null;
  private queuedSettingsPatch: EngineSettingsChangedEvent | null = null;
  private localSettingsEpoch = 0;
  private settingsListenerAttached = false;
  private flushTimer: ReturnType<typeof setInterval> | null = null;
  private heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  private commandPollTimer: ReturnType<typeof setInterval> | null = null;
  private unsubscribeCommands: (() => void) | null = null;
  private warnedDryRun = false;

  private readonly alertLastSentAt = new Map<string, number>();
  private readonly inFlightCommandIds = new Set<string>();
  private readonly appliedAwaitingAckIds = new Set<string>();
  private readonly handledCommandIds = new Set<string>();

  constructor(options: SupabaseSyncWorkerOptions) {
    this.repo = options.repo;
    this.engine = options.engine;
    this.logger = options.logger;
    this.transport = options.transport;
    this.engineId = options.engineId ?? 'local-engine';
    this.appVersion = options.appVersion ?? '0.1.0';
    this.getAdapterStatus = options.getAdapterStatus;
    this.getEventsLastMin = options.getEventsLastMin ?? (() => 0);
    this.getLastGiftAt = options.getLastGiftAt;
    this.onSwitchAdapter = options.onSwitchAdapter;
    this.onSimControl = options.onSimControl;
    this.onCohostControl = options.onCohostControl;
    this.now = options.now ?? (() => Date.now());
    this.startedAtMs = this.now();

    if (this.transport) {
      this.attachSettingsListener();
    }
  }

  private readonly handleEngineSettingsChanged = (patch: EngineSettingsChangedEvent): void => {
    this.localSettingsEpoch += 1;
    this.queuedSettingsPatch = {
      activeSkin: patch.activeSkin,
      activeTierId: patch.activeTierId,
      ...(patch.runMode !== undefined ? { runMode: patch.runMode } : {}),
    };
    if (!this.transport) {
      return;
    }
    void this.flushPendingSettingsPatch();
  };

  private attachSettingsListener(): void {
    if (this.settingsListenerAttached) {
      return;
    }
    this.engine.on('settings_changed', this.handleEngineSettingsChanged);
    this.settingsListenerAttached = true;
  }

  private detachSettingsListener(): void {
    if (!this.settingsListenerAttached) {
      return;
    }
    this.engine.off('settings_changed', this.handleEngineSettingsChanged);
    this.settingsListenerAttached = false;
  }

  /**
   * Start outbox flush (2s), command + settings polling (5s), heartbeat (10s),
   * initial settings sync, and Realtime command subscription.
   */
  start(): void {
    if (this.running) {
      return;
    }
    this.running = true;

    if (!this.transport) {
      this.logDryRunOnce();
      return;
    }

    this.attachSettingsListener();

    this.unsubscribeCommands = this.transport.subscribeAdminCommands((cmd) => {
      void this.executeCommand(cmd);
    });

    void this.syncSettingsOnce();

    this.flushTimer = setInterval(() => {
      void this.flushOnce();
    }, FLUSH_INTERVAL_MS);

    this.commandPollTimer = setInterval(() => {
      void this.pollPendingCommandsOnce();
      void this.syncSettingsOnce();
    }, COMMAND_POLL_INTERVAL_MS);

    this.heartbeatTimer = setInterval(() => {
      void this.sendHeartbeatOnce();
    }, HEARTBEAT_INTERVAL_MS);
  }

  /**
   * Stop all sync intervals, unsubscribe from Supabase Realtime, and detach engine listeners.
   */
  stop(): void {
    this.running = false;
    if (this.flushTimer !== null) {
      clearInterval(this.flushTimer);
      this.flushTimer = null;
    }
    if (this.commandPollTimer !== null) {
      clearInterval(this.commandPollTimer);
      this.commandPollTimer = null;
    }
    if (this.heartbeatTimer !== null) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = null;
    }
    if (this.unsubscribeCommands) {
      this.unsubscribeCommands();
      this.unsubscribeCommands = null;
    }
    this.detachSettingsListener();
  }

  /**
   * Enqueue a durable `engine_alerts` item (if transport is configured) with optional cooldown throttling.
   */
  recordAlert(
    severity: EngineAlert['severity'],
    category: EngineAlert['category'],
    message: string,
    context?: Record<string, unknown>,
    throttleKey?: string,
  ): boolean {
    const nowMs = this.now();
    if (throttleKey) {
      const prevMs = this.alertLastSentAt.get(throttleKey);
      if (prevMs !== undefined && nowMs - prevMs < ALERT_THROTTLE_MS) {
        return false;
      }
      this.alertLastSentAt.set(throttleKey, nowMs);
    }

    const logCategory = category;
    if (severity === 'error') {
      this.logger.error(logCategory, message, context);
    } else if (severity === 'warn') {
      this.logger.warn(logCategory, message, context);
    } else {
      this.logger.info(logCategory, message, context);
    }

    if (!this.transport) {
      return false;
    }

    const alert: EngineAlert = {
      id: crypto.randomUUID(),
      severity,
      category,
      message,
      context: context ?? {},
      acknowledged: false,
      createdAt: new Date(nowMs).toISOString(),
    };
    this.repo.enqueueOutbox('alert', alert.id, alert, alert.createdAt);
    return true;
  }

  /**
   * Claim up to 50 due outbox items and flush them in strict parent-before-child FK order:
   * `vault_run` -> `gift_event` -> `winner_payout` -> `alert`.
   */
  async flushOnce(): Promise<{ synced: number; failed: number }> {
    if (!this.transport) {
      this.logDryRunOnce();
      return { synced: 0, failed: 0 };
    }
    if (this.flushingPromise) {
      return this.flushingPromise;
    }

    this.flushingPromise = this.performFlushOnce().finally(() => {
      this.flushingPromise = null;
    });
    return this.flushingPromise;
  }

  /**
   * Publish the current `EngineHeartbeat` snapshot to `public.engine_heartbeats`.
   */
  async sendHeartbeatOnce(): Promise<void> {
    if (!this.transport) {
      this.logDryRunOnce();
      return;
    }

    const nowMs = this.now();
    const adapterStatus = this.getAdapterStatus();
    let activeVaultRunId: string | null = null;
    try {
      activeVaultRunId = this.engine.getActiveRun().id;
    } catch {
      activeVaultRunId = null;
    }

    const heartbeat: EngineHeartbeat = {
      engineId: this.engineId,
      tiktokStatus: adapterStatus.state,
      tiktokUsername: adapterStatus.username,
      adapterMode: adapterStatus.mode,
      activeVaultRunId,
      unsyncedOutboxCount: this.repo.countPendingOutbox(),
      eventsLastMin: this.getEventsLastMin(),
      reconnectCount: adapterStatus.reconnectCount,
      lastGiftAt: this.getLastGiftAt ? this.getLastGiftAt() : adapterStatus.lastEventAt,
      localUptimeSec: Math.max(0, Math.floor((nowMs - this.startedAtMs) / 1000)),
      appVersion: this.appVersion,
      updatedAt: new Date(nowMs).toISOString(),
    };

    try {
      await this.transport.upsertHeartbeat(toSupabaseHeartbeat(heartbeat));
    } catch (err) {
      this.logger.warn('supabase', 'Failed to publish engine heartbeat', {
        error: formatSyncError(err),
      });
    }
  }

  /**
   * Poll `public.admin_commands` (`status = 'pending'`) as a fallback alongside Realtime.
   */
  async pollPendingCommandsOnce(): Promise<void> {
    if (!this.transport) {
      this.logDryRunOnce();
      return;
    }
    if (this.pollingCommandsPromise) {
      return this.pollingCommandsPromise;
    }

    this.pollingCommandsPromise = this.performPollCommands().finally(() => {
      this.pollingCommandsPromise = null;
    });
    return this.pollingCommandsPromise;
  }

  /**
   * Pull singleton `public.admin_settings` (`id = 1`) from Supabase and apply any changes
   * to `VaultEngine`, while protecting in-flight engine-originated skin/tier pushes.
   */
  async syncSettingsOnce(): Promise<boolean> {
    if (!this.transport) {
      this.logDryRunOnce();
      return false;
    }
    if (this.syncingSettingsPromise) {
      return this.syncingSettingsPromise;
    }

    this.syncingSettingsPromise = this.performSyncSettingsOnce().finally(() => {
      this.syncingSettingsPromise = null;
    });
    return this.syncingSettingsPromise;
  }

  private async flushPendingSettingsPatch(): Promise<void> {
    if (!this.transport) {
      return;
    }
    if (this.settingsPushPromise) {
      return this.settingsPushPromise;
    }

    this.settingsPushPromise = (async () => {
      while (this.queuedSettingsPatch && this.transport) {
        const patch = this.queuedSettingsPatch;
        const epochAtStart = this.localSettingsEpoch;
        try {
          await this.transport.updateAdminSettingsPatch(patch);
          if (this.localSettingsEpoch === epochAtStart) {
            this.queuedSettingsPatch = null;
          }
        } catch (err) {
          this.logger.warn('supabase', 'Failed to push admin_settings patch to Supabase', {
            error: formatSyncError(err),
            activeSkin: patch.activeSkin,
            activeTierId: patch.activeTierId,
          });
          break;
        }
      }
    })().finally(() => {
      this.settingsPushPromise = null;
    });

    return this.settingsPushPromise;
  }

  private async performSyncSettingsOnce(): Promise<boolean> {
    if (!this.transport) {
      return false;
    }

    const hadPendingPatchBeforeSync =
      this.settingsPushPromise !== null || this.queuedSettingsPatch !== null;

    if (this.queuedSettingsPatch && !this.settingsPushPromise) {
      await this.flushPendingSettingsPatch();
    }

    const epochBeforeFetch = this.localSettingsEpoch;
    let remote: AdminSettings | null;
    try {
      remote = await this.transport.fetchAdminSettings();
    } catch (err) {
      this.logger.warn('supabase', 'Failed to fetch admin_settings from Supabase', {
        error: formatSyncError(err),
      });
      return false;
    }

    if (!remote) {
      return false;
    }

    const current = this.engine.getSettings();
    const protectLocalLiveControls =
      hadPendingPatchBeforeSync ||
      this.settingsPushPromise !== null ||
      this.queuedSettingsPatch !== null ||
      this.localSettingsEpoch !== epochBeforeFetch;

    const effectiveNext: AdminSettings = protectLocalLiveControls
      ? {
          ...remote,
          activeSkin: current.activeSkin,
          activeTierId: current.activeTierId,
          ...(current.runMode !== undefined ? { runMode: current.runMode } : {}),
        }
      : remote;

    if (areAdminSettingsEqual(current, effectiveNext)) {
      return false;
    }

    this.engine.updateSettings(effectiveNext);
    return !areAdminSettingsEqual(current, this.engine.getSettings());
  }

  private logDryRunOnce(): void {
    if (!this.warnedDryRun) {
      this.warnedDryRun = true;
      this.logger.warn(
        'supabase',
        'Supabase transport not configured; running in local-only dry-run mode',
      );
    }
  }

  private async performFlushOnce(): Promise<{ synced: number; failed: number }> {
    const transport = this.transport;
    if (!transport) {
      return { synced: 0, failed: 0 };
    }

    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();
    const claimed = this.repo.claimOutboxBatch(FLUSH_BATCH_LIMIT, nowIso);

    let synced = 0;
    let failed = 0;

    if (claimed.length > 0) {
      const grouped: Record<OutboxEntityType, OutboxItem[]> = {
        vault_run: [],
        gift_event: [],
        winner_payout: [],
        alert: [],
      };
      const blockedSimIds: number[] = [];

      for (const item of claimed) {
        if (item.entityType === 'vault_run' && (item.payload as VaultRun).isSimulated) {
          blockedSimIds.push(item.id);
          continue;
        }
        if (item.entityType === 'gift_event' && (item.payload as GiftEvent).isSimulated) {
          blockedSimIds.push(item.id);
          continue;
        }
        grouped[item.entityType].push(item);
      }

      if (blockedSimIds.length > 0) {
        this.logger.error('supabase', 'Blocked simulated entity from Supabase outbox sync', {
          count: blockedSimIds.length,
        });
        this.repo.markOutboxSynced(blockedSimIds, nowIso);
      }

      // 1. Sync parent vault_runs FIRST before any child gift_events or winner_payouts
      const succeededRunIds = new Set<string>();
      const failedRunIds = new Set<string>();
      if (grouped.vault_run.length > 0) {
        const deduped = deduplicateByKey<VaultRun>(
          grouped.vault_run,
          (run) => run.id,
          toSupabaseVaultRun,
        );
        const ok = await this.flushGroup(
          'vault_run',
          deduped.items,
          () => transport.upsertVaultRuns(deduped.rows),
          nowMs,
          nowIso,
        );
        if (ok) {
          synced += deduped.items.length;
          for (const item of deduped.items) {
            succeededRunIds.add((item.payload as VaultRun).id);
          }
        } else {
          failed += deduped.items.length;
          for (const item of deduped.items) {
            failedRunIds.add((item.payload as VaultRun).id);
          }
        }
      }

      // Guard across batches: skip child rows whose parent vault_run still has an unsynced
      // outbox row (e.g. parent is in retry backoff or deferred beyond this batch limit).
      const blockedRunIds = this.repo.listPendingOutboxEntityIds('vault_run');
      for (const runId of succeededRunIds) {
        blockedRunIds.delete(runId);
      }
      for (const runId of failedRunIds) {
        blockedRunIds.add(runId);
      }

      // 2. Sync child gift_events whose parent vault_run is already synced
      const eligibleGifts = grouped.gift_event.filter(
        (item) => !blockedRunIds.has((item.payload as GiftEvent).vaultRunId),
      );
      if (eligibleGifts.length > 0) {
        const deduped = deduplicateByKey<GiftEvent>(
          eligibleGifts,
          (gift) => gift.idempotencyKey,
          (gift) => toSupabaseGiftEvent(gift, nowIso),
        );
        const ok = await this.flushGroup(
          'gift_event',
          deduped.items,
          () => transport.insertGiftEvents(deduped.rows),
          nowMs,
          nowIso,
        );
        if (ok) {
          synced += deduped.items.length;
        } else {
          failed += deduped.items.length;
        }
      }

      // 3. Sync child winner_payouts whose parent vault_run is already synced
      const eligiblePayouts = grouped.winner_payout.filter(
        (item) => !blockedRunIds.has((item.payload as WinnerPayout).vaultRunId),
      );
      if (eligiblePayouts.length > 0) {
        const deduped = deduplicateByKey<WinnerPayout>(
          eligiblePayouts,
          (payout) => payout.id,
          toSupabaseWinnerPayout,
        );
        const ok = await this.flushGroup(
          'winner_payout',
          deduped.items,
          () => transport.upsertWinnerPayouts(deduped.rows),
          nowMs,
          nowIso,
        );
        if (ok) {
          synced += deduped.items.length;
        } else {
          failed += deduped.items.length;
        }
      }

      // 4. Sync engine_alerts
      if (grouped.alert.length > 0) {
        const deduped = deduplicateByKey<EngineAlert>(
          grouped.alert,
          (alert) => alert.id,
          toSupabaseAlert,
        );
        const ok = await this.flushGroup(
          'alert',
          deduped.items,
          () => transport.insertAlerts(deduped.rows),
          nowMs,
          nowIso,
        );
        if (ok) {
          synced += deduped.items.length;
        } else {
          failed += deduped.items.length;
        }
      }
    }

    if (this.repo.countPendingOutbox() > OUTBOX_DEPTH_WARN_THRESHOLD) {
      this.recordAlert(
        'warn',
        'supabase',
        'Outbox queue depth exceeded 10 pending items',
        { pendingCount: this.repo.countPendingOutbox() },
        'supabase:queue_depth',
      );
    }

    return { synced, failed };
  }

  private async flushGroup(
    entityType: OutboxEntityType,
    items: OutboxItem[],
    send: () => Promise<void>,
    nowMs: number,
    nowIso: string,
  ): Promise<boolean> {
    try {
      await send();
      this.repo.markOutboxSynced(
        items.map((item) => item.id),
        nowIso,
      );
      return true;
    } catch (err) {
      const errMsg = formatSyncError(err);
      for (const item of items) {
        const backoffSec = Math.min(60, Math.max(1, Math.pow(2, item.attempts)));
        const nextRetryIso = new Date(nowMs + backoffSec * 1000).toISOString();
        this.repo.markOutboxFailed(item.id, errMsg, nextRetryIso);
      }

      if (entityType === 'alert') {
        this.logger.error('supabase', `Supabase outbox sync failed for alert: ${errMsg}`, {
          entityType,
          itemCount: items.length,
          error: errMsg,
        });
      } else {
        this.recordAlert(
          'error',
          'supabase',
          `Supabase outbox sync failed for ${entityType}: ${errMsg}`,
          { entityType, itemCount: items.length, error: errMsg },
          `supabase:flush_error:${entityType}`,
        );
      }
      return false;
    }
  }

  private async performPollCommands(): Promise<void> {
    if (!this.transport) {
      return;
    }
    let commands: AdminCommand[];
    try {
      commands = await this.transport.fetchPendingCommands();
    } catch (err) {
      this.logger.warn('supabase', 'Failed to poll pending admin_commands', {
        error: formatSyncError(err),
      });
      return;
    }

    for (const cmd of commands) {
      await this.executeCommand(cmd);
    }
  }

  private rememberHandledCommand(id: string): void {
    if (this.handledCommandIds.size >= MAX_HANDLED_COMMANDS_CACHE) {
      const oldest = this.handledCommandIds.values().next().value;
      if (oldest !== undefined) {
        this.handledCommandIds.delete(oldest);
      }
    }
    this.handledCommandIds.add(id);
  }

  private async executeCommand(cmd: AdminCommand): Promise<void> {
    if (!this.transport || cmd.status !== 'pending') {
      return;
    }
    if (this.inFlightCommandIds.has(cmd.id) || this.handledCommandIds.has(cmd.id)) {
      return;
    }

    this.inFlightCommandIds.add(cmd.id);
    try {
      if (!this.appliedAwaitingAckIds.has(cmd.id)) {
        try {
          this.engine.applyAdminCommand(cmd);
          if (cmd.commandType === 'switch_adapter' && this.onSwitchAdapter) {
            await this.onSwitchAdapter(cmd.payload.mode as AdapterMode);
          }
          if (cmd.commandType === 'sim_control' && this.onSimControl) {
            await this.onSimControl(cmd.payload);
          }
          if (cmd.commandType === 'cohost_control' && this.onCohostControl) {
            await this.onCohostControl(cmd.payload);
          }
          this.appliedAwaitingAckIds.add(cmd.id);
        } catch (err) {
          const errMsg = formatSyncError(err);
          this.logger.error('game', 'Failed to apply remote admin command', {
            id: cmd.id,
            commandType: cmd.commandType,
            error: errMsg,
          });
          try {
            await this.transport.markCommandStatus(cmd.id, 'failed', errMsg);
            this.rememberHandledCommand(cmd.id);
          } catch (markErr) {
            this.logger.warn('supabase', 'Failed to mark admin_command status', {
              id: cmd.id,
              error: formatSyncError(markErr),
            });
          }
          return;
        }
      }

      try {
        await this.transport.markCommandStatus(cmd.id, 'applied');
        this.appliedAwaitingAckIds.delete(cmd.id);
        this.rememberHandledCommand(cmd.id);
        this.logger.info('game', 'Applied remote admin command', {
          id: cmd.id,
          commandType: cmd.commandType,
        });
      } catch (markErr) {
        this.logger.warn('supabase', 'Failed to acknowledge applied admin_command; will retry ack', {
          id: cmd.id,
          error: formatSyncError(markErr),
        });
      }
    } finally {
      this.inFlightCommandIds.delete(cmd.id);
    }
  }
}
