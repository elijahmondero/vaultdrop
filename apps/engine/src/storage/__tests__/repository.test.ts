import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_TIERS,
  type AdminSettings,
  type GiftEvent,
  type VaultRun,
  type WinnerPayout,
} from '@vaultdrop/shared';
import { openVaultDb } from '../db.js';
import { VaultRepository } from '../repository.js';

function makeRun(overrides: Partial<VaultRun> = {}): VaultRun {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    vaultCode: 'VD-001',
    tierId: DEFAULT_TIERS.galaxy.id,
    tierSnapshot: DEFAULT_TIERS.galaxy,
    status: 'active',
    isSimulated: false,
    runMode: overrides.isSimulated ? 'sandbox' : 'real',
    targetHp: DEFAULT_TIERS.galaxy.targetHp,
    damageDealt: 0,
    overtimeCoins: 0,
    mvpHandle: null,
    mvpUserId: null,
    mvpDamage: 0,
    finalBlowHandle: null,
    finalBlowUserId: null,
    finalBlowGiftName: null,
    finalBlowCoins: null,
    fxNzdPerUsdSnapshot: 1.86,
    exchangeYieldSnapshot: 0.47,
    taxRateSnapshot: 0.346,
    startedAt: '2026-12-06T10:00:00.000Z',
    crackedAt: null,
    finalizedAt: null,
    archivedAt: null,
    ...overrides,
  };
}

function makeGift(overrides: Partial<GiftEvent> = {}): GiftEvent {
  return {
    id: '22222222-2222-4222-8222-222222222222',
    idempotencyKey: 'tiktok:user1:5655:1:100',
    vaultRunId: '11111111-1111-4111-8111-111111111111',
    tiktokUserId: 'user1',
    handle: '@raider_one',
    giftId: 5655,
    giftName: 'Rose',
    deltaCount: 100,
    unitCoins: 1,
    totalCoins: 100,
    phase: 'active',
    isSimulated: false,
    source: 'tiktok_connector',
    fxNzdPerUsdSnapshot: 1.86,
    occurredAt: '2026-12-06T10:01:00.000Z',
    syncedAt: null,
    ...overrides,
  };
}

function makePayout(overrides: Partial<WinnerPayout> = {}): WinnerPayout {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    vaultRunId: '11111111-1111-4111-8111-111111111111',
    role: 'mvp',
    winnerHandle: '@raider_one',
    winnerTiktokId: 'user1',
    prizeGiftName: 'Galaxy',
    prizeCoins: 1000,
    status: 'pending',
    estSwapUsd: 10.64,
    estSwapNzd: 19.79,
    actualSwapUsd: null,
    actualSwapNzd: null,
    proofNote: null,
    createdAt: '2026-12-06T10:05:00.000Z',
    giftedAt: null,
    verifiedAt: null,
    updatedBy: null,
    ...overrides,
  };
}

describe('SQLite WAL Store & VaultRepository', () => {
  const tempDirs: string[] = [];
  const openDbs: DatabaseSync[] = [];

  function createTempDbPath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultdrop-db-'));
    tempDirs.push(dir);
    return path.join(dir, 'nested', 'vaultdrop.db');
  }

  function openTrackedDb(dbPath: string): DatabaseSync {
    const db = openVaultDb(dbPath);
    openDbs.push(db);
    return db;
  }

  afterEach(() => {
    for (const db of openDbs.splice(0)) {
      try {
        db.close();
      } catch {
        // Already closed in test (e.g. crash/reopen test)
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates parent directories, configures WAL mode + foreign keys + busy timeout, and initializes schema idempotently', () => {
    const dbPath = createTempDbPath();
    const db = openTrackedDb(dbPath);

    expect(fs.existsSync(dbPath)).toBe(true);

    const journalRow = db.prepare('PRAGMA journal_mode').get() as { journal_mode: string };
    const fkRow = db.prepare('PRAGMA foreign_keys').get() as { foreign_keys: number };
    const syncRow = db.prepare('PRAGMA synchronous').get() as { synchronous: number };
    const busyRow = db.prepare('PRAGMA busy_timeout').get() as { timeout: number };

    expect(journalRow.journal_mode.toLowerCase()).toBe('wal');
    expect(fkRow.foreign_keys).toBe(1);
    expect(syncRow.synchronous).toBe(1); // NORMAL = 1
    expect(busyRow.timeout).toBe(5000);

    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
      .all()
      .map((r) => String(r.name));

    expect(tables).toEqual(
      expect.arrayContaining([
        'gift_events',
        'local_settings',
        'raider_totals',
        'sync_outbox',
        'vault_runs',
        'winner_payouts',
      ]),
    );

    // Reopening the existing DB must remain idempotent
    db.close();
    const reopened = openTrackedDb(dbPath);
    const journalAfterReopen = reopened.prepare('PRAGMA journal_mode').get() as {
      journal_mode: string;
    };
    expect(journalAfterReopen.journal_mode.toLowerCase()).toBe('wal');
  });

  it('commits gift, vault damage, raider total, and outbox rows atomically and ignores duplicate idempotencyKey', () => {
    const db = openTrackedDb(createTempDbPath());
    const repo = new VaultRepository(db);

    const initialRun = makeRun();
    repo.saveRun(initialRun, false);

    const updatedRun = makeRun({
      damageDealt: 100,
      mvpHandle: '@raider_one',
      mvpUserId: 'user1',
      mvpDamage: 100,
    });
    const gift = makeGift();

    const committed = repo.recordGiftAtomically({
      run: updatedRun,
      gift,
      raiderDelta: {
        handle: '@raider_one',
        tiktokUserId: 'user1',
        dmg: 100,
        hitAt: gift.occurredAt,
      },
      enqueueSync: true,
    });

    expect(committed).toBe(true);
    expect(repo.countPendingOutbox()).toBe(2); // gift_event + vault_run

    const loaded = repo.loadLatestActiveRun(false);
    expect(loaded).not.toBeNull();
    expect(loaded!.run.damageDealt).toBe(100);
    expect(loaded!.run.mvpHandle).toBe('@raider_one');
    expect(loaded!.raiders).toEqual([
      {
        handle: '@raider_one',
        tiktokUserId: 'user1',
        dmg: 100,
        firstReachedAt: '2026-12-06T10:01:00.000Z',
        lastHitAt: '2026-12-06T10:01:00.000Z',
      },
    ]);

    // Re-submit exact same idempotencyKey with altered run/delta — must be ignored cleanly
    const duplicateRunAttempt = makeRun({
      damageDealt: 999,
      mvpHandle: '@hacker',
      mvpDamage: 999,
    });
    const duplicateCommit = repo.recordGiftAtomically({
      run: duplicateRunAttempt,
      gift: makeGift({ id: '22222222-2222-4222-8222-999999999999', totalCoins: 500 }),
      raiderDelta: {
        handle: '@raider_one',
        tiktokUserId: 'user1',
        dmg: 500,
        hitAt: '2026-12-06T10:02:00.000Z',
      },
      enqueueSync: true,
    });

    expect(duplicateCommit).toBe(false);
    expect(repo.countPendingOutbox()).toBe(2);

    const afterDup = repo.loadLatestActiveRun(false)!;
    expect(afterDup.run.damageDealt).toBe(100);
    expect(afterDup.run.mvpHandle).toBe('@raider_one');
    expect(afterDup.raiders[0]?.dmg).toBe(100);

    const giftCountRow = db
      .prepare('SELECT COUNT(*) AS cnt FROM gift_events')
      .get() as { cnt: number };
    expect(giftCountRow.cnt).toBe(1);
  });

  it('recovers active overtime vault run, finalBlowHandle, raiders in tie-break order, and pending outbox across DB close + reopen', () => {
    const dbPath = createTempDbPath();
    const db1 = openVaultDb(dbPath);
    const repo1 = new VaultRepository(db1);

    const run = makeRun({
      status: 'active',
      damageDealt: 0,
    });
    repo1.saveRun(run, true);

    // Raider A hits 100 at T1
    expect(
      repo1.recordGiftAtomically({
        run: makeRun({ damageDealt: 100, mvpHandle: '@alpha', mvpUserId: 'uA', mvpDamage: 100 }),
        gift: makeGift({
          id: 'g-1',
          idempotencyKey: 'k-1',
          tiktokUserId: 'uA',
          handle: '@alpha',
          totalCoins: 100,
          occurredAt: '2026-12-06T10:01:00.000Z',
        }),
        raiderDelta: {
          handle: '@alpha',
          tiktokUserId: 'uA',
          dmg: 100,
          hitAt: '2026-12-06T10:01:00.000Z',
        },
        enqueueSync: true,
      }),
    ).toBe(true);

    // Raider B reaches 150 first at T2
    expect(
      repo1.recordGiftAtomically({
        run: makeRun({ damageDealt: 250, mvpHandle: '@bravo', mvpUserId: 'uB', mvpDamage: 150 }),
        gift: makeGift({
          id: 'g-2',
          idempotencyKey: 'k-2',
          tiktokUserId: 'uB',
          handle: '@bravo',
          totalCoins: 150,
          occurredAt: '2026-12-06T10:02:00.000Z',
        }),
        raiderDelta: {
          handle: '@bravo',
          tiktokUserId: 'uB',
          dmg: 150,
          hitAt: '2026-12-06T10:02:00.000Z',
        },
        enqueueSync: true,
      }),
    ).toBe(true);

    // Raider A hits +50 at T3 to tie @bravo at 150, and cracks vault into overtime
    const overtimeRun = makeRun({
      status: 'overtime',
      damageDealt: 2600,
      overtimeCoins: 50,
      mvpHandle: '@bravo',
      mvpUserId: 'uB',
      mvpDamage: 150,
      finalBlowHandle: '@alpha',
      finalBlowUserId: 'uA',
      finalBlowGiftName: 'Cap',
      finalBlowCoins: 99,
      crackedAt: '2026-12-06T10:03:00.000Z',
    });
    expect(
      repo1.recordGiftAtomically({
        run: overtimeRun,
        gift: makeGift({
          id: 'g-3',
          idempotencyKey: 'k-3',
          tiktokUserId: 'uA',
          handle: '@alpha',
          totalCoins: 50,
          phase: 'overtime',
          occurredAt: '2026-12-06T10:03:00.000Z',
        }),
        raiderDelta: {
          handle: '@alpha',
          tiktokUserId: 'uA',
          dmg: 50,
          hitAt: '2026-12-06T10:03:00.000Z',
        },
        enqueueSync: true,
      }),
    ).toBe(true);

    const outboxBeforeCrash = repo1.countPendingOutbox();
    expect(outboxBeforeCrash).toBe(7); // 1 saveRun + 3 * (gift_event + vault_run)

    // Simulate process restart: close DB handle completely and reopen
    db1.close();

    const db2 = openTrackedDb(dbPath);
    const repo2 = new VaultRepository(db2);

    const recovered = repo2.loadLatestActiveRun(false);
    expect(recovered).not.toBeNull();
    expect(recovered!.run).toEqual(overtimeRun);
    expect(recovered!.run.status).toBe('overtime');
    expect(recovered!.run.finalBlowHandle).toBe('@alpha');
    expect(recovered!.run.crackedAt).toBe('2026-12-06T10:03:00.000Z');
    expect(recovered!.run.overtimeCoins).toBe(50);

    // Deterministic tie-break: @bravo reached 150 at 10:02 before @alpha reached 150 at 10:03
    expect(recovered!.raiders).toEqual([
      {
        handle: '@bravo',
        tiktokUserId: 'uB',
        dmg: 150,
        firstReachedAt: '2026-12-06T10:02:00.000Z',
        lastHitAt: '2026-12-06T10:02:00.000Z',
      },
      {
        handle: '@alpha',
        tiktokUserId: 'uA',
        dmg: 150,
        firstReachedAt: '2026-12-06T10:03:00.000Z',
        lastHitAt: '2026-12-06T10:03:00.000Z',
      },
    ]);

    expect(repo2.countPendingOutbox()).toBe(outboxBeforeCrash);
    // Live slot must stay isolated from simulated slot
    expect(repo2.loadLatestActiveRun(true)).toBeNull();
  });

  it('computes getNextVaultNumber from non-simulated vault_code suffixes and isolates simulated slots', () => {
    const db = openTrackedDb(createTempDbPath());
    const repo = new VaultRepository(db);

    expect(repo.getNextVaultNumber()).toBe(1);

    repo.saveRun(
      makeRun({
        id: 'sim-1',
        vaultCode: 'VD-099',
        isSimulated: true,
        status: 'active',
      }),
    );
    expect(repo.getNextVaultNumber()).toBe(1);

    repo.saveRun(
      makeRun({
        id: 'live-1',
        vaultCode: 'VD-001',
        isSimulated: false,
        status: 'completed',
      }),
    );
    expect(repo.getNextVaultNumber()).toBe(2);

    repo.saveRun(
      makeRun({
        id: 'live-2',
        vaultCode: 'VD-014',
        isSimulated: false,
        status: 'archived',
      }),
    );
    expect(repo.getNextVaultNumber()).toBe(15);

    // Completed/archived runs are not returned by loadLatestActiveRun
    expect(repo.loadLatestActiveRun(false)).toBeNull();
    expect(repo.loadLatestActiveRun(true)?.run.id).toBe('sim-1');
  });

  it('finalizes vault run and writes winner_payouts + outbox rows atomically', () => {
    const db = openTrackedDb(createTempDbPath());
    const repo = new VaultRepository(db);

    const activeRun = makeRun({ status: 'overtime', damageDealt: 2600 });
    repo.saveRun(activeRun, false);

    const finalizedRun = makeRun({
      status: 'celebrate',
      damageDealt: 2600,
      overtimeCoins: 200,
      mvpHandle: '@raider_one',
      mvpUserId: 'user1',
      mvpDamage: 1500,
      finalBlowHandle: '@raider_two',
      finalBlowUserId: 'user2',
      finalBlowGiftName: 'Cap',
      finalBlowCoins: 99,
      crackedAt: '2026-12-06T10:03:00.000Z',
      finalizedAt: '2026-12-06T10:06:00.000Z',
    });

    const mvpPayout = makePayout({
      id: 'payout-mvp',
      role: 'mvp',
      winnerHandle: '@raider_one',
      winnerTiktokId: 'user1',
      prizeGiftName: 'Galaxy',
      prizeCoins: 1000,
    });
    const finalPayout = makePayout({
      id: 'payout-final',
      role: 'final_blow',
      winnerHandle: '@raider_two',
      winnerTiktokId: 'user2',
      prizeGiftName: 'Cap',
      prizeCoins: 99,
      estSwapUsd: 1.05,
      estSwapNzd: 1.96,
    });

    repo.finalizeVaultAtomically({
      run: finalizedRun,
      payouts: [mvpPayout, finalPayout],
      enqueueSync: true,
    });

    const loaded = repo.loadLatestActiveRun(false);
    expect(loaded?.run.status).toBe('celebrate');
    expect(loaded?.run.finalizedAt).toBe('2026-12-06T10:06:00.000Z');

    const payoutRows = db
      .prepare('SELECT id, role, winner_handle FROM winner_payouts ORDER BY id ASC')
      .all();
    expect(payoutRows).toEqual([
      { id: 'payout-final', role: 'final_blow', winner_handle: '@raider_two' },
      { id: 'payout-mvp', role: 'mvp', winner_handle: '@raider_one' },
    ]);

    expect(repo.countPendingOutbox()).toBe(3); // 1 vault_run + 2 winner_payout
    const batch = repo.claimOutboxBatch(10, '2099-01-01T00:00:00.000Z');
    expect(batch.map((item) => item.entityType)).toEqual([
      'vault_run',
      'winner_payout',
      'winner_payout',
    ]);
  });

  it('tracks outbox retry scheduling, failure attempts, and synced state accurately', () => {
    const db = openTrackedDb(createTempDbPath());
    const repo = new VaultRepository(db);

    const id1 = repo.enqueueOutbox(
      'alert',
      'alert-1',
      { message: 'first' },
      '2026-12-06T10:00:00.000Z',
    );
    const id2 = repo.enqueueOutbox(
      'alert',
      'alert-2',
      { message: 'second' },
      '2026-12-06T10:00:05.000Z',
    );
    const id3 = repo.enqueueOutbox(
      'alert',
      'alert-3',
      { message: 'third' },
      '2026-12-06T10:00:10.000Z',
    );

    expect(repo.countPendingOutbox()).toBe(3);

    const dueAtT5 = repo.claimOutboxBatch(10, '2026-12-06T10:00:05.000Z');
    expect(dueAtT5.map((x) => x.id)).toEqual([id1, id2]);

    // Fail id1 with backoff until 10:01:00
    repo.markOutboxFailed(id1, 'network timeout', '2026-12-06T10:01:00.000Z');
    // Sync id2
    repo.markOutboxSynced([id2], '2026-12-06T10:00:06.000Z');

    expect(repo.countPendingOutbox()).toBe(2);

    // At 10:00:30, only id3 is due (id1 is deferred to 10:01:00, id2 is synced)
    const dueAtT30 = repo.claimOutboxBatch(10, '2026-12-06T10:00:30.000Z');
    expect(dueAtT30.map((x) => x.id)).toEqual([id3]);

    // At 10:01:00, both id3 and deferred id1 are due in id ASC order with updated attempts/lastError
    const dueAtT60 = repo.claimOutboxBatch(10, '2026-12-06T10:01:00.000Z');
    expect(dueAtT60.map((x) => x.id)).toEqual([id1, id3]);
    expect(dueAtT60[0]).toMatchObject({
      id: id1,
      attempts: 1,
      lastError: 'network timeout',
      nextRetryAt: '2026-12-06T10:01:00.000Z',
    });

    // Respect limit
    expect(repo.claimOutboxBatch(1, '2026-12-06T10:01:00.000Z')).toHaveLength(1);

    // Sync remaining and verify empty
    repo.markOutboxSynced([]);
    expect(repo.countPendingOutbox()).toBe(2);
    repo.markOutboxSynced([id1, id3], '2026-12-06T10:01:05.000Z');
    expect(repo.countPendingOutbox()).toBe(0);
    expect(repo.claimOutboxBatch(10, '2026-12-06T10:02:00.000Z')).toEqual([]);
  });

  it('round-trips AdminSettings through saveSettings and loadSettings', () => {
    const db = openTrackedDb(createTempDbPath());
    const repo = new VaultRepository(db);

    expect(repo.loadSettings()).toBeNull();

    const customSettings: AdminSettings = {
      ...DEFAULT_ADMIN_SETTINGS,
      nzdPerUsd: 1.91,
      exchangeYieldMode: 'cashout_gst',
      exchangeYieldRate: 0.4,
      activeSkin: 'cyber',
      activeTierId: 'ttu',
      allowSameUserDoubleWin: false,
      updatedAt: '2026-12-06T10:15:00.000Z',
    };

    repo.saveSettings(customSettings);
    expect(repo.loadSettings()).toEqual(customSettings);

    const updatedSettings: AdminSettings = {
      ...customSettings,
      activeSkin: 'newyear',
      overtimeDurationSec: 240,
      updatedAt: '2026-12-06T10:20:00.000Z',
    };

    repo.saveSettings(updatedSettings);
    expect(repo.loadSettings()).toEqual(updatedSettings);
  });

  it('supports :memory: DBs, skips outbox when enqueueSync is false, and rolls back on mid-transaction errors', () => {
    const db = openTrackedDb(':memory:');
    const repo = new VaultRepository(db);

    const run = makeRun();
    repo.saveRun(run, false);
    expect(repo.countPendingOutbox()).toBe(0);

    expect(
      repo.recordGiftAtomically({
        run: makeRun({ damageDealt: 50, mvpHandle: '@solo', mvpDamage: 50 }),
        gift: makeGift({ id: 'g-mem-1', idempotencyKey: 'k-mem-1', totalCoins: 50 }),
        raiderDelta: {
          handle: '@solo',
          tiktokUserId: 'user1',
          dmg: 50,
          hitAt: '2026-12-06T10:01:00.000Z',
        },
        enqueueSync: false,
      }),
    ).toBe(true);
    expect(repo.countPendingOutbox()).toBe(0);
    expect(repo.loadLatestActiveRun(false)?.run.damageDealt).toBe(50);

    // Trigger CHECK constraint error on gift_events after upsertRun inside transaction
    expect(() =>
      repo.recordGiftAtomically({
        run: makeRun({ damageDealt: 999, mvpHandle: '@bad', mvpDamage: 999 }),
        gift: makeGift({
          id: 'g-mem-bad',
          idempotencyKey: 'k-mem-bad',
          phase: 'invalid_phase' as unknown as GiftEvent['phase'],
        }),
        raiderDelta: {
          handle: '@bad',
          tiktokUserId: 'user2',
          dmg: 949,
          hitAt: '2026-12-06T10:02:00.000Z',
        },
        enqueueSync: true,
      }),
    ).toThrow();

    // Run damage and outbox must remain rolled back to pre-error values
    expect(repo.loadLatestActiveRun(false)?.run.damageDealt).toBe(50);
    expect(repo.countPendingOutbox()).toBe(0);
  });

  it('returns the latest active-phase gift excluding a handle even if that raider also gifted in overtime', () => {
    const db = openTrackedDb(':memory:');
    const repo = new VaultRepository(db);

    repo.saveRun(makeRun(), false);

    expect(repo.getLastActivePhaseGiftExcluding('11111111-1111-4111-8111-111111111111', '@mvp')).toBeNull();

    // Non-MVP hits in active phase
    repo.recordGiftAtomically({
      run: makeRun({ damageDealt: 500 }),
      gift: makeGift({
        id: 'g-active-1',
        idempotencyKey: 'k-active-1',
        tiktokUserId: 'uNonMvp',
        handle: '@helper',
        giftName: 'Money Gun',
        unitCoins: 500,
        deltaCount: 1,
        totalCoins: 500,
        phase: 'active',
        occurredAt: '2026-12-06T10:01:00.000Z',
      }),
      raiderDelta: {
        handle: '@helper',
        tiktokUserId: 'uNonMvp',
        dmg: 500,
        hitAt: '2026-12-06T10:01:00.000Z',
      },
      enqueueSync: false,
    });

    // MVP cracks vault in active phase
    repo.recordGiftAtomically({
      run: makeRun({ status: 'overtime', damageDealt: 2600 }),
      gift: makeGift({
        id: 'g-active-2',
        idempotencyKey: 'k-active-2',
        tiktokUserId: 'uMvp',
        handle: '@mvp',
        giftName: 'Whale',
        unitCoins: 2150,
        deltaCount: 1,
        totalCoins: 2150,
        phase: 'active',
        occurredAt: '2026-12-06T10:02:00.000Z',
      }),
      raiderDelta: {
        handle: '@mvp',
        tiktokUserId: 'uMvp',
        dmg: 2150,
        hitAt: '2026-12-06T10:02:00.000Z',
      },
      enqueueSync: false,
    });

    // Same non-MVP also gifts during overtime, plus an overtime-only raider gifts
    repo.recordGiftAtomically({
      run: makeRun({ status: 'overtime', damageDealt: 2600, overtimeCoins: 99 }),
      gift: makeGift({
        id: 'g-ot-1',
        idempotencyKey: 'k-ot-1',
        tiktokUserId: 'uNonMvp',
        handle: '@helper',
        giftName: 'Cap',
        unitCoins: 99,
        deltaCount: 1,
        totalCoins: 99,
        phase: 'overtime',
        occurredAt: '2026-12-06T10:03:00.000Z',
      }),
      raiderDelta: {
        handle: '@helper',
        tiktokUserId: 'uNonMvp',
        dmg: 99,
        hitAt: '2026-12-06T10:03:00.000Z',
      },
      enqueueSync: false,
    });
    repo.recordGiftAtomically({
      run: makeRun({ status: 'overtime', damageDealt: 2600, overtimeCoins: 199 }),
      gift: makeGift({
        id: 'g-ot-2',
        idempotencyKey: 'k-ot-2',
        tiktokUserId: 'uOtOnly',
        handle: '@ot_only',
        giftName: 'Rose',
        unitCoins: 100,
        deltaCount: 1,
        totalCoins: 100,
        phase: 'overtime',
        occurredAt: '2026-12-06T10:04:00.000Z',
      }),
      raiderDelta: {
        handle: '@ot_only',
        tiktokUserId: 'uOtOnly',
        dmg: 100,
        hitAt: '2026-12-06T10:04:00.000Z',
      },
      enqueueSync: false,
    });

    expect(
      repo.getLastActivePhaseGiftExcluding('11111111-1111-4111-8111-111111111111', '@mvp'),
    ).toEqual({
      handle: '@helper',
      tiktokUserId: 'uNonMvp',
      giftName: 'Money Gun',
      totalCoins: 500,
    });
  });

  it('listPendingOutboxEntityIds returns distinct pending entity IDs for the requested entityType even while backed off', () => {
    const db = openTrackedDb(':memory:');
    const repo = new VaultRepository(db);

    const id1 = repo.enqueueOutbox('vault_run', 'run-1', { id: 'run-1' }, '2026-12-06T10:00:00.000Z');
    const id2 = repo.enqueueOutbox('vault_run', 'run-1', { id: 'run-1' }, '2026-12-06T10:00:01.000Z');
    const id3 = repo.enqueueOutbox('vault_run', 'run-2', { id: 'run-2' }, '2026-12-06T10:00:02.000Z');
    repo.enqueueOutbox('gift_event', 'gift-1', { id: 'gift-1' }, '2026-12-06T10:00:03.000Z');

    // Mark id1 synced and push id2 + id3 into future retry backoff
    repo.markOutboxSynced([id1], '2026-12-06T10:00:05.000Z');
    repo.markOutboxFailed(id2, 'err', '2026-12-06T10:05:00.000Z');
    repo.markOutboxFailed(id3, 'err', '2026-12-06T10:05:00.000Z');

    expect(Array.from(repo.listPendingOutboxEntityIds('vault_run')).sort()).toEqual(['run-1', 'run-2']);
    expect(Array.from(repo.listPendingOutboxEntityIds('gift_event'))).toEqual(['gift-1']);

    repo.markOutboxSynced([id2, id3], '2026-12-06T10:00:10.000Z');
    expect(Array.from(repo.listPendingOutboxEntityIds('vault_run'))).toEqual([]);
  });
});
