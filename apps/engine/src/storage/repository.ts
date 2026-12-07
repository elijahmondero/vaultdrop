import type { DatabaseSync, SQLOutputValue, StatementSync } from 'node:sqlite';
import type {
  AdminSettings,
  GiftEvent,
  RunMode,
  VaultPhase,
  VaultRun,
  VaultTier,
  WinnerPayout,
} from '@vaultdrop/shared';

export type RaiderRecord = {
  handle: string;
  tiktokUserId: string;
  dmg: number;
  firstReachedAt: string;
  lastHitAt: string;
};

export type OutboxEntityType =
  | 'vault_run'
  | 'gift_event'
  | 'winner_payout'
  | 'alert';

export type OutboxItem = {
  id: number;
  entityType: OutboxEntityType;
  entityId: string;
  payload: unknown;
  attempts: number;
  lastError: string | null;
  nextRetryAt: string;
  createdAt: string;
};

const OUTBOX_SYNC_CHUNK_SIZE = 500;

class DuplicateGiftRollback extends Error {}

function normalizeIso(iso: string): string {
  const parsedMs = Date.parse(iso);
  return Number.isNaN(parsedMs) ? iso : new Date(parsedMs).toISOString();
}

function asNullableString(value: SQLOutputValue | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}

function asNullableNumber(value: SQLOutputValue | undefined): number | null {
  return value === null || value === undefined ? null : Number(value);
}

function mapVaultRunRow(row: Record<string, SQLOutputValue>): VaultRun {
  return {
    id: String(row.id),
    vaultCode: String(row.vault_code),
    tierId: String(row.tier_id),
    tierSnapshot: JSON.parse(String(row.tier_snapshot)) as VaultTier,
    status: String(row.status) as VaultPhase,
    isSimulated: Number(row.is_simulated) === 1,
    runMode: (row.run_mode
      ? String(row.run_mode)
      : Number(row.is_simulated) === 1
        ? 'sandbox'
        : 'real') as RunMode,
    targetHp: Number(row.target_hp),
    damageDealt: Number(row.damage_dealt),
    overtimeCoins: Number(row.overtime_coins),
    mvpHandle: asNullableString(row.mvp_handle),
    mvpUserId: asNullableString(row.mvp_user_id),
    mvpDamage: Number(row.mvp_damage),
    finalBlowHandle: asNullableString(row.final_blow_handle),
    finalBlowUserId: asNullableString(row.final_blow_user_id),
    finalBlowGiftName: asNullableString(row.final_blow_gift_name),
    finalBlowCoins: asNullableNumber(row.final_blow_coins),
    fxNzdPerUsdSnapshot: Number(row.fx_nzd_per_usd_snapshot),
    exchangeYieldSnapshot: Number(row.exchange_yield_snapshot),
    taxRateSnapshot: Number(row.tax_rate_snapshot),
    startedAt: String(row.started_at),
    crackedAt: asNullableString(row.cracked_at),
    finalizedAt: asNullableString(row.finalized_at),
    archivedAt: asNullableString(row.archived_at),
  };
}

function mapRaiderRow(row: Record<string, SQLOutputValue>): RaiderRecord {
  return {
    handle: String(row.handle),
    tiktokUserId: String(row.tiktok_user_id),
    dmg: Number(row.dmg),
    firstReachedAt: String(row.first_reached_at),
    lastHitAt: String(row.last_hit_at),
  };
}

function mapOutboxRow(row: Record<string, SQLOutputValue>): OutboxItem {
  return {
    id: Number(row.id),
    entityType: String(row.entity_type) as OutboxEntityType,
    entityId: String(row.entity_id),
    payload: JSON.parse(String(row.payload_json)) as unknown,
    attempts: Number(row.attempts),
    lastError: asNullableString(row.last_error),
    nextRetryAt: String(row.next_retry_at),
    createdAt: String(row.created_at),
  };
}

/**
 * Durable SQLite repository implementing atomic state + transactional outbox persistence.
 */
export class VaultRepository {
  private readonly db: DatabaseSync;
  private readonly upsertRunStmt: StatementSync;
  private readonly selectLatestActiveRunStmt: StatementSync;
  private readonly selectRaidersStmt: StatementSync;
  private readonly selectLastActiveGiftExcludingStmt: StatementSync;
  private readonly selectNonSimVaultCodesStmt: StatementSync;
  private readonly findGiftConflictStmt: StatementSync;
  private readonly insertGiftStmt: StatementSync;
  private readonly upsertRaiderStmt: StatementSync;
  private readonly insertPayoutStmt: StatementSync;
  private readonly insertOutboxStmt: StatementSync;
  private readonly claimOutboxStmt: StatementSync;
  private readonly markOutboxFailedStmt: StatementSync;
  private readonly countPendingOutboxStmt: StatementSync;
  private readonly listPendingOutboxEntityIdsStmt: StatementSync;
  private readonly upsertSettingsStmt: StatementSync;
  private readonly loadSettingsStmt: StatementSync;

  constructor(db: DatabaseSync) {
    this.db = db;

    this.upsertRunStmt = db.prepare(`
      INSERT INTO vault_runs (
        id, vault_code, tier_id, tier_snapshot, status, is_simulated, run_mode,
        target_hp, damage_dealt, overtime_coins,
        mvp_handle, mvp_user_id, mvp_damage,
        final_blow_handle, final_blow_user_id, final_blow_gift_name, final_blow_coins,
        fx_nzd_per_usd_snapshot, exchange_yield_snapshot, tax_rate_snapshot,
        started_at, cracked_at, finalized_at, archived_at
      ) VALUES (
        ?, ?, ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?
      )
      ON CONFLICT(id) DO UPDATE SET
        vault_code = excluded.vault_code,
        tier_id = excluded.tier_id,
        tier_snapshot = excluded.tier_snapshot,
        status = excluded.status,
        is_simulated = excluded.is_simulated,
        run_mode = excluded.run_mode,
        target_hp = excluded.target_hp,
        damage_dealt = excluded.damage_dealt,
        overtime_coins = excluded.overtime_coins,
        mvp_handle = excluded.mvp_handle,
        mvp_user_id = excluded.mvp_user_id,
        mvp_damage = excluded.mvp_damage,
        final_blow_handle = excluded.final_blow_handle,
        final_blow_user_id = excluded.final_blow_user_id,
        final_blow_gift_name = excluded.final_blow_gift_name,
        final_blow_coins = excluded.final_blow_coins,
        fx_nzd_per_usd_snapshot = excluded.fx_nzd_per_usd_snapshot,
        exchange_yield_snapshot = excluded.exchange_yield_snapshot,
        tax_rate_snapshot = excluded.tax_rate_snapshot,
        started_at = excluded.started_at,
        cracked_at = excluded.cracked_at,
        finalized_at = excluded.finalized_at,
        archived_at = excluded.archived_at
    `);

    this.selectLatestActiveRunStmt = db.prepare(`
      SELECT *
      FROM vault_runs
      WHERE is_simulated = ?
        AND status IN ('active', 'overtime', 'celebrate')
      ORDER BY started_at DESC, rowid DESC
      LIMIT 1
    `);

    this.selectRaidersStmt = db.prepare(`
      SELECT handle, tiktok_user_id, dmg, first_reached_at, last_hit_at
      FROM raider_totals
      WHERE vault_run_id = ?
      ORDER BY dmg DESC, first_reached_at ASC, handle ASC
    `);

    this.selectLastActiveGiftExcludingStmt = db.prepare(`
      SELECT handle, tiktok_user_id, gift_name, total_coins
      FROM gift_events
      WHERE vault_run_id = ?
        AND phase = 'active'
        AND handle != ?
      ORDER BY occurred_at DESC, rowid DESC
      LIMIT 1
    `);

    this.selectNonSimVaultCodesStmt = db.prepare(`
      SELECT vault_code
      FROM vault_runs
      WHERE is_simulated = 0
    `);

    this.findGiftConflictStmt = db.prepare(`
      SELECT 1 AS found
      FROM gift_events
      WHERE idempotency_key = ? OR id = ?
      LIMIT 1
    `);

    this.insertGiftStmt = db.prepare(`
      INSERT INTO gift_events (
        id, idempotency_key, vault_run_id, tiktok_user_id, handle,
        gift_id, gift_name, delta_count, unit_coins, total_coins,
        phase, is_simulated, source, fx_nzd_per_usd_snapshot,
        occurred_at, synced_at
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?
      )
      ON CONFLICT(idempotency_key) DO NOTHING
    `);

    this.upsertRaiderStmt = db.prepare(`
      INSERT INTO raider_totals (
        vault_run_id, handle, tiktok_user_id, dmg, first_reached_at, last_hit_at
      ) VALUES (?, ?, ?, ?, ?, ?)
      ON CONFLICT(vault_run_id, handle) DO UPDATE SET
        tiktok_user_id = excluded.tiktok_user_id,
        dmg = raider_totals.dmg + excluded.dmg,
        first_reached_at = CASE
          WHEN excluded.dmg > 0 THEN excluded.first_reached_at
          ELSE raider_totals.first_reached_at
        END,
        last_hit_at = excluded.last_hit_at
    `);

    this.insertPayoutStmt = db.prepare(`
      INSERT INTO winner_payouts (
        id, vault_run_id, role, winner_handle, winner_tiktok_id,
        prize_gift_name, prize_coins, status, est_swap_usd, est_swap_nzd,
        actual_swap_usd, actual_swap_nzd, proof_note,
        created_at, gifted_at, verified_at, updated_by
      ) VALUES (
        ?, ?, ?, ?, ?,
        ?, ?, ?, ?, ?,
        ?, ?, ?,
        ?, ?, ?, ?
      )
      ON CONFLICT(id) DO NOTHING
    `);

    this.insertOutboxStmt = db.prepare(`
      INSERT INTO sync_outbox (
        entity_type, entity_id, payload_json, status, attempts, last_error, next_retry_at, created_at, synced_at
      ) VALUES (?, ?, ?, 'pending', 0, NULL, ?, ?, NULL)
    `);

    this.claimOutboxStmt = db.prepare(`
      SELECT id, entity_type, entity_id, payload_json, attempts, last_error, next_retry_at, created_at
      FROM sync_outbox
      WHERE status = 'pending'
        AND next_retry_at <= ?
      ORDER BY id ASC
      LIMIT ?
    `);

    this.markOutboxFailedStmt = db.prepare(`
      UPDATE sync_outbox
      SET attempts = attempts + 1,
          last_error = ?,
          next_retry_at = ?
      WHERE id = ?
    `);

    this.countPendingOutboxStmt = db.prepare(`
      SELECT COUNT(*) AS cnt
      FROM sync_outbox
      WHERE status = 'pending'
    `);

    this.listPendingOutboxEntityIdsStmt = db.prepare(`
      SELECT DISTINCT entity_id
      FROM sync_outbox
      WHERE status = 'pending'
        AND entity_type = ?
    `);

    this.upsertSettingsStmt = db.prepare(`
      INSERT INTO local_settings (id, settings_json, updated_at)
      VALUES (1, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        settings_json = excluded.settings_json,
        updated_at = excluded.updated_at
    `);

    this.loadSettingsStmt = db.prepare(`
      SELECT settings_json
      FROM local_settings
      WHERE id = 1
    `);
  }

  private safeRollback(): void {
    try {
      this.db.exec('ROLLBACK');
    } catch {
      // Connection may already have rolled back or aborted.
    }
  }

  private runInTransaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      this.safeRollback();
      throw error;
    }
  }

  private upsertRun(run: VaultRun): void {
    this.upsertRunStmt.run(
      run.id,
      run.vaultCode,
      run.tierId,
      JSON.stringify(run.tierSnapshot),
      run.status,
      run.isSimulated ? 1 : 0,
      run.runMode ?? (run.isSimulated ? 'sandbox' : 'real'),
      run.targetHp,
      run.damageDealt,
      run.overtimeCoins,
      run.mvpHandle,
      run.mvpUserId,
      run.mvpDamage,
      run.finalBlowHandle,
      run.finalBlowUserId,
      run.finalBlowGiftName,
      run.finalBlowCoins,
      run.fxNzdPerUsdSnapshot,
      run.exchangeYieldSnapshot,
      run.taxRateSnapshot,
      normalizeIso(run.startedAt),
      run.crackedAt ? normalizeIso(run.crackedAt) : null,
      run.finalizedAt ? normalizeIso(run.finalizedAt) : null,
      run.archivedAt ? normalizeIso(run.archivedAt) : null,
    );
  }

  private insertOutbox(
    entityType: OutboxEntityType,
    entityId: string,
    payload: unknown,
    nowIso: string,
  ): number {
    const normalized = normalizeIso(nowIso);
    const res = this.insertOutboxStmt.run(
      entityType,
      entityId,
      JSON.stringify(payload),
      normalized,
      normalized,
    );
    return Number(res.lastInsertRowid);
  }

  /**
   * Upsert a vault run and optionally enqueue a `vault_run` outbox sync item atomically.
   */
  saveRun(run: VaultRun, enqueueSync = false): void {
    this.runInTransaction(() => {
      this.upsertRun(run);
      if (enqueueSync) {
        this.insertOutbox('vault_run', run.id, run, new Date().toISOString());
      }
    });
  }

  /**
   * Load the latest active/overtime/celebrate vault run and ordered raider leaderboard for the requested slot.
   */
  loadLatestActiveRun(
    isSimulated: boolean,
  ): { run: VaultRun; raiders: RaiderRecord[] } | null {
    const runRow = this.selectLatestActiveRunStmt.get(isSimulated ? 1 : 0);
    if (!runRow) {
      return null;
    }
    const run = mapVaultRunRow(runRow);
    const raiderRows = this.selectRaidersStmt.all(run.id);
    return {
      run,
      raiders: raiderRows.map(mapRaiderRow),
    };
  }

  /**
   * Load the latest active-phase gift event for `vaultRunId` excluding `excludeHandle`.
   */
  getLastActivePhaseGiftExcluding(
    vaultRunId: string,
    excludeHandle: string,
  ): {
    handle: string;
    tiktokUserId: string;
    giftName: string;
    totalCoins: number;
  } | null {
    const row = this.selectLastActiveGiftExcludingStmt.get(vaultRunId, excludeHandle);
    if (!row) {
      return null;
    }
    return {
      handle: String(row.handle),
      tiktokUserId: String(row.tiktok_user_id),
      giftName: String(row.gift_name),
      totalCoins: Number(row.total_coins),
    };
  }

  /**
   * Return the next sequential vault number (max numeric suffix from non-simulated `vault_code`s + 1, default 1).
   * Simulated sandbox runs are excluded so test sessions never create gaps in live VD-### codes.
   */
  getNextVaultNumber(): number {
    const rows = this.selectNonSimVaultCodesStmt.all();
    let maxNum = 0;
    for (const row of rows) {
      const code = String(row.vault_code);
      const match = /(\d+)$/.exec(code);
      if (match) {
        const parsed = Number.parseInt(match[1], 10);
        if (Number.isFinite(parsed) && parsed > maxNum) {
          maxNum = parsed;
        }
      }
    }
    return maxNum + 1;
  }

  /**
   * Atomically persist a gift event, updated vault run, raider total delta, and outbox items.
   * Returns `false` on duplicate `idempotencyKey` (or `id`) without mutating any table.
   */
  recordGiftAtomically(params: {
    run: VaultRun;
    gift: GiftEvent;
    raiderDelta?: {
      handle: string;
      tiktokUserId: string;
      dmg: number;
      hitAt: string;
    };
    enqueueSync: boolean;
  }): boolean {
    try {
      return this.runInTransaction(() => {
        const existing = this.findGiftConflictStmt.get(
          params.gift.idempotencyKey,
          params.gift.id,
        );
        if (existing !== undefined) {
          return false;
        }

        this.upsertRun(params.run);

        const giftResult = this.insertGiftStmt.run(
          params.gift.id,
          params.gift.idempotencyKey,
          params.gift.vaultRunId,
          params.gift.tiktokUserId,
          params.gift.handle,
          params.gift.giftId,
          params.gift.giftName,
          params.gift.deltaCount,
          params.gift.unitCoins,
          params.gift.totalCoins,
          params.gift.phase,
          params.gift.isSimulated ? 1 : 0,
          params.gift.source,
          params.gift.fxNzdPerUsdSnapshot,
          normalizeIso(params.gift.occurredAt),
          params.gift.syncedAt ? normalizeIso(params.gift.syncedAt) : null,
        );

        if (Number(giftResult.changes) === 0) {
          throw new DuplicateGiftRollback();
        }

        if (params.raiderDelta) {
          const normalizedHitAt = normalizeIso(params.raiderDelta.hitAt);
          this.upsertRaiderStmt.run(
            params.run.id,
            params.raiderDelta.handle,
            params.raiderDelta.tiktokUserId,
            params.raiderDelta.dmg,
            normalizedHitAt,
            normalizedHitAt,
          );
        }

        if (params.enqueueSync) {
          const nowIso = new Date().toISOString();
          this.insertOutbox('gift_event', params.gift.id, params.gift, nowIso);
          this.insertOutbox('vault_run', params.run.id, params.run, nowIso);
        }

        return true;
      });
    } catch (error) {
      if (error instanceof DuplicateGiftRollback) {
        return false;
      }
      throw error;
    }
  }

  /**
   * Atomically persist likes-only damage onto a vault run and raider leaderboard
   * without creating a synthetic `gift_events` row (preserving 100% IRD coin accuracy).
   */
  recordLikeDamageAtomically(params: {
    run: VaultRun;
    raiderDelta: {
      handle: string;
      tiktokUserId: string;
      dmg: number;
      hitAt: string;
    };
    enqueueSync: boolean;
  }): void {
    this.runInTransaction(() => {
      this.upsertRun(params.run);
      const normalizedHitAt = normalizeIso(params.raiderDelta.hitAt);
      this.upsertRaiderStmt.run(
        params.run.id,
        params.raiderDelta.handle,
        params.raiderDelta.tiktokUserId,
        params.raiderDelta.dmg,
        normalizedHitAt,
        normalizedHitAt,
      );
      if (params.enqueueSync) {
        const nowIso = new Date().toISOString();
        this.insertOutbox('vault_run', params.run.id, params.run, nowIso);
      }
    });
  }

  /**
   * Atomically finalize a vault run, insert winner payout records, and enqueue sync items.
   */
  finalizeVaultAtomically(params: {
    run: VaultRun;
    payouts: WinnerPayout[];
    enqueueSync: boolean;
  }): void {
    this.runInTransaction(() => {
      this.upsertRun(params.run);

      const nowIso = new Date().toISOString();
      if (params.enqueueSync) {
        this.insertOutbox('vault_run', params.run.id, params.run, nowIso);
      }

      for (const payout of params.payouts) {
        const res = this.insertPayoutStmt.run(
          payout.id,
          payout.vaultRunId,
          payout.role,
          payout.winnerHandle,
          payout.winnerTiktokId,
          payout.prizeGiftName,
          payout.prizeCoins,
          payout.status,
          payout.estSwapUsd,
          payout.estSwapNzd,
          payout.actualSwapUsd ?? null,
          payout.actualSwapNzd ?? null,
          payout.proofNote ?? null,
          normalizeIso(payout.createdAt),
          payout.giftedAt ? normalizeIso(payout.giftedAt) : null,
          payout.verifiedAt ? normalizeIso(payout.verifiedAt) : null,
          payout.updatedBy ?? null,
        );
        if (params.enqueueSync && Number(res.changes) > 0) {
          this.insertOutbox('winner_payout', payout.id, payout, nowIso);
        }
      }
    });
  }

  /**
   * Enqueue an entity payload onto the durable outbox queue and return its row id.
   */
  enqueueOutbox(
    entityType: OutboxEntityType,
    entityId: string,
    payload: unknown,
    nowIso = new Date().toISOString(),
  ): number {
    return this.insertOutbox(entityType, entityId, payload, nowIso);
  }

  /**
   * Fetch due pending outbox items (`next_retry_at <= nowIso`) in FIFO `id ASC` order.
   */
  claimOutboxBatch(
    limit: number,
    nowIso = new Date().toISOString(),
  ): OutboxItem[] {
    if (limit <= 0) {
      return [];
    }
    const rows = this.claimOutboxStmt.all(normalizeIso(nowIso), limit);
    return rows.map(mapOutboxRow);
  }

  /**
   * Mark the specified outbox row ids as synced inside a single transaction.
   */
  markOutboxSynced(
    ids: number[],
    syncedAtIso = new Date().toISOString(),
  ): void {
    if (ids.length === 0) {
      return;
    }
    const ts = normalizeIso(syncedAtIso);
    this.runInTransaction(() => {
      for (let i = 0; i < ids.length; i += OUTBOX_SYNC_CHUNK_SIZE) {
        const chunk = ids.slice(i, i + OUTBOX_SYNC_CHUNK_SIZE);
        const placeholders = chunk.map(() => '?').join(', ');
        this.db
          .prepare(
            `UPDATE sync_outbox SET status = 'synced', synced_at = ? WHERE id IN (${placeholders})`,
          )
          .run(ts, ...chunk);
      }
    });
  }

  /**
   * Increment attempt count, record error details, and schedule next retry timestamp for an outbox item.
   */
  markOutboxFailed(id: number, error: string, nextRetryIso: string): void {
    this.markOutboxFailedStmt.run(error, normalizeIso(nextRetryIso), id);
  }

  /**
   * Count all pending (unsynced) items currently waiting in `sync_outbox`.
   */
  countPendingOutbox(): number {
    const row = this.countPendingOutboxStmt.get();
    return Number(row?.cnt ?? 0);
  }

  /**
   * Return the distinct `entity_id`s currently pending in `sync_outbox` for `entityType`
   * (including items currently in retry backoff).
   */
  listPendingOutboxEntityIds(entityType: OutboxEntityType): Set<string> {
    const rows = this.listPendingOutboxEntityIdsStmt.all(entityType);
    return new Set(rows.map((row) => String(row.entity_id)));
  }

  /**
   * Persist singleton `AdminSettings` locally so offline restarts retain exact rules/FX/skin.
   */
  saveSettings(settings: AdminSettings): void {
    const updatedAt = normalizeIso(
      settings.updatedAt ?? new Date().toISOString(),
    );
    this.upsertSettingsStmt.run(JSON.stringify(settings), updatedAt);
  }

  /**
   * Load locally persisted `AdminSettings`, or `null` if none have been saved yet.
   */
  loadSettings(): AdminSettings | null {
    const row = this.loadSettingsStmt.get();
    if (!row) {
      return null;
    }
    return JSON.parse(String(row.settings_json)) as AdminSettings;
  }
}
