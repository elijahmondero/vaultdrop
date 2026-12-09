import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  ALL_DEFAULT_TIERS,
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_TIERS,
  type AdminCommand,
  type AdminCommandType,
  type AdminSettings,
  type OverlayDeltaEvent,
} from '@vaultdrop/shared';
import { openVaultDb } from '../../storage/db.js';
import { VaultRepository } from '../../storage/repository.js';
import { VaultEngine, type EngineSettingsChangedEvent, type GiftIngestInput } from '../engine.js';

function makeSettings(overrides: Partial<AdminSettings> = {}): AdminSettings {
  return {
    ...DEFAULT_ADMIN_SETTINGS,
    ...overrides,
  };
}

let keyCounter = 0;

function makeGiftInput(overrides: Partial<GiftIngestInput> = {}): GiftIngestInput {
  keyCounter += 1;
  return {
    tiktokUserId: 'u1',
    handle: '@alpha',
    giftId: 5655,
    giftName: 'Galaxy',
    unitCoins: 1000,
    deltaCount: 1,
    idempotencyKey: `key-${keyCounter}`,
    source: 'tiktok_connector',
    isSimulated: false,
    ...overrides,
  };
}

function makeCommand(
  commandType: AdminCommandType,
  payload: Record<string, unknown> = {},
): AdminCommand {
  keyCounter += 1;
  return {
    id: `cmd-${keyCounter}`,
    commandType,
    payload,
    status: 'pending',
    createdAt: '2026-12-06T12:00:00.000Z',
  };
}

describe('VaultEngine', () => {
  const tempDirs: string[] = [];
  const openDbs: DatabaseSync[] = [];

  function createTempDbPath(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultdrop-engine-'));
    tempDirs.push(dir);
    return path.join(dir, 'vaultdrop.db');
  }

  function createRepo(dbPath = ':memory:'): { db: DatabaseSync; repo: VaultRepository } {
    const db = openVaultDb(dbPath);
    openDbs.push(db);
    return { db, repo: new VaultRepository(db) };
  }

  afterEach(() => {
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

  it('cracks active vault at targetHp, locks finalBlow immediately, rolls overflow to overtimeCoins, and allows MVP dethrone in Overtime Snipe War', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { repo } = createRepo();
    const engine = new VaultEngine(repo, DEFAULT_TIERS, makeSettings({ overtimeDurationSec: 180 }), {
      now: () => nowMs,
    });
    engine.hydrate();

    const events: OverlayDeltaEvent[] = [];
    engine.on('overlay_event', (ev: OverlayDeltaEvent) => events.push(ev));

    // Galaxy targetHp is 2600
    const hit1 = engine.ingestGift(
      makeGiftInput({
        idempotencyKey: 'hit-alpha-1',
        tiktokUserId: 'u1',
        handle: '@alpha',
        giftName: 'Galaxy',
        unitCoins: 1000,
        deltaCount: 2,
        occurredAt: new Date(nowMs),
      }),
    );
    expect(hit1).toMatchObject({ accepted: true, phase: 'active', crackedNow: false });

    // Duplicate idempotencyKey must be rejected without mutating state
    const dup = engine.ingestGift(
      makeGiftInput({
        idempotencyKey: 'hit-alpha-1',
        unitCoins: 500,
      }),
    );
    expect(dup).toMatchObject({ accepted: false, reason: 'duplicate' });
    expect(engine.getOverlaySnapshot().damageDealt).toBe(2000);

    // Zero delta rejected cleanly
    expect(engine.ingestGift(makeGiftInput({ deltaCount: 0 }))).toMatchObject({
      accepted: false,
      reason: 'zero_delta',
    });

    // @bravo lands 900 coins -> 2000 + 900 = 2900 >= 2600 (300 overflow into overtimeCoins)
    nowMs += 10_000;
    const crackHit = engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'u2',
        handle: '@bravo',
        giftName: 'Money Gun',
        unitCoins: 900,
        deltaCount: 1,
        occurredAt: new Date(nowMs),
      }),
    );
    expect(crackHit).toMatchObject({ accepted: true, phase: 'overtime', crackedNow: true });

    let snap = engine.getOverlaySnapshot();
    expect(snap.phase).toBe('overtime');
    expect(snap.damageDealt).toBe(2600);
    expect(snap.overtimeCoins).toBe(300);
    expect(snap.finalBlowHandle).toBe('@bravo');
    expect(snap.finalBlowGiftName).toBe('Money Gun');
    expect(snap.mvpHandle).toBe('@alpha');
    expect(snap.overtimeLeftSec).toBe(180);
    expect(events.some((e) => e.type === 'overtime_start')).toBe(true);

    // Verify zero accounting/tax/supabase fields leak onto OverlaySnapshot or OverlayDeltaEvent
    const serialized = JSON.stringify({ snap, events });
    expect(serialized).not.toMatch(/nzd|swap|tax|supabase|exchangeYield/i);

    // During Overtime Snipe War, @bravo sends 1500 more (total 2400) and dethrones @alpha (2000)
    nowMs += 30_000;
    const otHit = engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'u2',
        handle: '@bravo',
        giftName: 'Whale',
        unitCoins: 1500,
        deltaCount: 1,
        occurredAt: new Date(nowMs),
      }),
    );
    expect(otHit).toMatchObject({ accepted: true, phase: 'overtime', crackedNow: false });

    const lastGiftEvent = [...events].reverse().find((e) => e.type === 'gift_hit');
    expect(lastGiftEvent?.type).toBe('gift_hit');
    if (lastGiftEvent?.type === 'gift_hit') {
      expect(lastGiftEvent.data.mvpHandle).toBe('@bravo');
      expect(lastGiftEvent.data.dethronedHandle).toBe('@alpha');
    }

    snap = engine.getOverlaySnapshot();
    expect(snap.mvpHandle).toBe('@bravo');
    expect(snap.finalBlowHandle).toBe('@bravo'); // Final Blow stays locked
    expect(snap.overtimeCoins).toBe(1800); // 300 overflow + 1500 OT

    // Advance past remaining 150s of overtime
    nowMs += 150_000;
    engine.tick(nowMs);

    snap = engine.getOverlaySnapshot();
    expect(snap.phase).toBe('celebrate');
    expect(snap.celebrateLeftSec).toBe(6);

    // Gifts during celebrate are ignored
    expect(engine.ingestGift(makeGiftInput({ unitCoins: 500 }))).toMatchObject({
      accepted: false,
      reason: 'celebrating',
    });
  });

  it('resolves MVP tie deterministically in favor of first raider to reach tied damage', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { repo } = createRepo();
    const engine = new VaultEngine(repo, DEFAULT_TIERS, makeSettings(), { now: () => nowMs });
    engine.hydrate();

    // @zoe reaches 1500 first (even though 'z' > 'a' alphabetically)
    engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uZ',
        handle: '@zoe',
        unitCoins: 1500,
        deltaCount: 1,
        occurredAt: new Date(nowMs),
      }),
    );

    // @alpha hits 1000 then +500 later -> reaches 1500 AFTER @zoe, cracking vault (2600? 1500+1500=3000)
    nowMs += 1_000;
    engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uA',
        handle: '@alpha',
        unitCoins: 1000,
        deltaCount: 1,
        occurredAt: new Date(nowMs),
      }),
    );

    nowMs += 2_000;
    engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uA',
        handle: '@alpha',
        unitCoins: 500,
        deltaCount: 1,
        occurredAt: new Date(nowMs),
      }),
    );

    const snap = engine.getOverlaySnapshot();
    expect(snap.raiders[0]?.handle).toBe('@zoe');
    expect(snap.raiders[0]?.dmg).toBe(1500);
    expect(snap.raiders[1]?.handle).toBe('@alpha');
    expect(snap.raiders[1]?.dmg).toBe(1500);
    expect(snap.mvpHandle).toBe('@zoe');
  });

  it('respects allowSameUserDoubleWin true vs false (rolling finalBlow to last non-MVP active hitter)', () => {
    // Case A: allowSameUserDoubleWin = true
    {
      let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
      const { db, repo } = createRepo();
      const engine = new VaultEngine(
        repo,
        DEFAULT_TIERS,
        makeSettings({ allowSameUserDoubleWin: true, overtimeDurationSec: 10 }),
        { now: () => nowMs },
      );
      engine.hydrate();

      engine.ingestGift(
        makeGiftInput({ tiktokUserId: 'uA', handle: '@alice', unitCoins: 500, occurredAt: new Date(nowMs) }),
      );
      nowMs += 1_000;
      engine.ingestGift(
        makeGiftInput({ tiktokUserId: 'uB', handle: '@bob', unitCoins: 2100, occurredAt: new Date(nowMs) }),
      );
      nowMs += 10_000;
      engine.tick(nowMs);

      const payouts = db
        .prepare('SELECT role, winner_handle, prize_coins, est_swap_usd, est_swap_nzd FROM winner_payouts ORDER BY role ASC')
        .all() as Array<{
        role: string;
        winner_handle: string;
        prize_coins: number;
        est_swap_usd: number;
        est_swap_nzd: number;
      }>;

      expect(payouts).toEqual([
        {
          role: 'final_blow',
          winner_handle: '@bob',
          prize_coins: 99,
          est_swap_usd: 1.05,
          est_swap_nzd: 1.96,
        },
        {
          role: 'mvp',
          winner_handle: '@bob',
          prize_coins: 1000,
          est_swap_usd: 10.64,
          est_swap_nzd: 19.79,
        },
      ]);
    }

    // Case B: allowSameUserDoubleWin = false -> rolls to LAST non-MVP active hitter (ignores overtime-only hitters)
    {
      let nowMs = Date.parse('2026-12-06T13:00:00.000Z');
      const { db, repo } = createRepo();
      const engine = new VaultEngine(
        repo,
        DEFAULT_TIERS,
        makeSettings({ allowSameUserDoubleWin: false, overtimeDurationSec: 10 }),
        { now: () => nowMs },
      );
      engine.hydrate();

      // Active hit 1: @alice
      engine.ingestGift(
        makeGiftInput({ tiktokUserId: 'uA', handle: '@alice', unitCoins: 200, occurredAt: new Date(nowMs) }),
      );
      // Active hit 2: @charlie (last non-MVP active hitter!)
      nowMs += 1_000;
      engine.ingestGift(
        makeGiftInput({ tiktokUserId: 'uC', handle: '@charlie', unitCoins: 300, occurredAt: new Date(nowMs) }),
      );
      // Active hit 3: @bob cracks vault (200 + 300 + 2100 = 2600)
      nowMs += 1_000;
      engine.ingestGift(
        makeGiftInput({ tiktokUserId: 'uB', handle: '@bob', unitCoins: 2100, occurredAt: new Date(nowMs) }),
      );
      // Overtime hit by @dave (not in active phase -> ineligible for Final Blow rollover)
      nowMs += 2_000;
      engine.ingestGift(
        makeGiftInput({ tiktokUserId: 'uD', handle: '@dave', unitCoins: 100, occurredAt: new Date(nowMs) }),
      );

      nowMs += 8_000;
      engine.tick(nowMs);

      const snap = engine.getOverlaySnapshot();
      expect(snap.mvpHandle).toBe('@bob');
      expect(snap.finalBlowHandle).toBe('@charlie');

      const payouts = db
        .prepare('SELECT role, winner_handle FROM winner_payouts ORDER BY role ASC')
        .all();
      expect(payouts).toEqual([
        { role: 'final_blow', winner_handle: '@charlie' },
        { role: 'mvp', winner_handle: '@bob' },
      ]);
    }

    // Case C: allowSameUserDoubleWin = false, solo hitter -> falls back to MVP
    {
      let nowMs = Date.parse('2026-12-06T14:00:00.000Z');
      const { db, repo } = createRepo();
      const engine = new VaultEngine(
        repo,
        DEFAULT_TIERS,
        makeSettings({ allowSameUserDoubleWin: false, overtimeDurationSec: 10 }),
        { now: () => nowMs },
      );
      engine.hydrate();

      engine.ingestGift(
        makeGiftInput({ tiktokUserId: 'uSolo', handle: '@solo', unitCoins: 2600, occurredAt: new Date(nowMs) }),
      );
      nowMs += 10_000;
      engine.tick(nowMs);

      const payouts = db
        .prepare('SELECT role, winner_handle FROM winner_payouts ORDER BY role ASC')
        .all();
      expect(payouts).toEqual([
        { role: 'final_blow', winner_handle: '@solo' },
        { role: 'mvp', winner_handle: '@solo' },
      ]);
    }
  });

  it('activates 6.0s Community Frenzy at 1,000 likes without changing damageDealt or targetHp', () => {
    let nowMs = 10_000;
    const { repo } = createRepo();
    const engine = new VaultEngine(repo, DEFAULT_TIERS, makeSettings(), { now: () => nowMs });
    engine.hydrate();

    const events: OverlayDeltaEvent[] = [];
    engine.on('overlay_event', (ev: OverlayDeltaEvent) => events.push(ev));

    engine.ingestLikes({ handle: '@viewer1', count: 750, isSimulated: false });
    expect(engine.getOverlaySnapshot()).toMatchObject({
      likes: 750,
      frenzyLeftSec: 0,
      damageDealt: 0,
      targetHp: 2600,
    });

    engine.ingestLikes({ handle: '@viewer2', count: 500, isSimulated: false });
    expect(engine.getOverlaySnapshot()).toMatchObject({
      likes: 250,
      frenzyLeftSec: 6.0,
      damageDealt: 0,
      targetHp: 2600,
    });
    expect(events.some((e) => e.type === 'frenzy_start' && e.data.durationSec === 6)).toBe(true);

    nowMs += 2_500;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().frenzyLeftSec).toBeCloseTo(3.5, 5);
  });

  it('enforces strict live vs sandbox slot isolation and blocks simulate_gift in live mode', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { db, repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      DEFAULT_TIERS,
      makeSettings({ overtimeDurationSec: 10 }),
      { now: () => nowMs },
    );
    engine.hydrate();

    // Reject simulated gifts & simulate_gift admin commands while in live mode
    expect(engine.ingestGift(makeGiftInput({ isSimulated: true }))).toMatchObject({
      accepted: false,
      reason: 'simulated_blocked_in_live',
    });
    expect(() =>
      engine.applyAdminCommand(
        makeCommand('simulate_gift', { handle: '@sim', giftName: 'Galaxy', unitCoins: 1000 }),
      ),
    ).toThrow();

    // Land real damage on live vault
    engine.ingestGift(
      makeGiftInput({ tiktokUserId: 'uLive', handle: '@live_raider', unitCoins: 500, occurredAt: new Date(nowMs) }),
    );
    const liveRunBeforeSwitch = engine.getActiveRun(false);
    expect(liveRunBeforeSwitch.damageDealt).toBe(500);
    const outboxBeforeSandbox = repo.countPendingOutbox();

    // Switch to simulator sandbox
    engine.applyAdminCommand(makeCommand('switch_adapter', { mode: 'simulator' }));
    expect(engine.getAdapterMode()).toBe('simulator');
    expect(engine.getOverlaySnapshot().isSimulated).toBe(true);
    expect(engine.getOverlaySnapshot().damageDealt).toBe(0);

    // Reject live gifts while in simulator mode
    expect(engine.ingestGift(makeGiftInput({ isSimulated: false }))).toMatchObject({
      accepted: false,
      reason: 'live_blocked_in_sandbox',
    });

    // Crack & finalize sandbox vault via simulate_gift
    engine.applyAdminCommand(
      makeCommand('simulate_gift', {
        handle: '@sim_hero',
        giftName: 'Interstellar',
        unitCoins: 3000,
      }),
    );
    expect(engine.getOverlaySnapshot().phase).toBe('overtime');
    expect(engine.getOverlaySnapshot().overtimeLeftSec).toBe(15);

    nowMs += 15_000;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().phase).toBe('celebrate');

    // Sandbox run MUST NOT add outbox sync items or winner_payouts rows
    expect(repo.countPendingOutbox()).toBe(outboxBeforeSandbox);
    const payoutCount = (db.prepare('SELECT COUNT(*) AS cnt FROM winner_payouts').get() as { cnt: number }).cnt;
    expect(payoutCount).toBe(0);

    // Switch back to live: paused live vault is completely untouched!
    engine.applyAdminCommand(makeCommand('switch_adapter', { mode: 'tiktok_connector' }));
    const liveSnap = engine.getOverlaySnapshot();
    expect(liveSnap.isSimulated).toBe(false);
    expect(liveSnap.vaultRunId).toBe(liveRunBeforeSwitch.id);
    expect(liveSnap.vaultCode).toBe('VD-001');
    expect(liveSnap.phase).toBe('active');
    expect(liveSnap.damageDealt).toBe(500);
    expect(liveSnap.raiders.map((r) => r.handle)).toEqual(['@live_raider']);
    expect(liveSnap.verifiedTicker).toEqual([]);
  });

  it('archives partial real vault on reset_vault, queues mid-run tier changes, and handles manual rollover', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { db, repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      DEFAULT_TIERS,
      makeSettings({
        overtimeDurationSec: 10,
        celebrateDurationSec: 5,
        autoRolloverNextVault: false,
      }),
      { now: () => nowMs },
    );
    engine.hydrate();

    // At 0 coins, reset_vault replaces cleanly without archiving empty run
    engine.applyAdminCommand(makeCommand('reset_vault'));
    expect(engine.getOverlaySnapshot().vaultCode).toBe('VD-001');
    expect(
      (db.prepare("SELECT COUNT(*) AS cnt FROM vault_runs WHERE status = 'archived'").get() as { cnt: number }).cnt,
    ).toBe(0);

    // At 0 damage, queue_tier switches immediately
    engine.applyAdminCommand(makeCommand('queue_tier', { tierId: 'whale' }));
    expect(engine.getOverlaySnapshot().tierId).toBe('whale');
    expect(engine.getOverlaySnapshot().targetHp).toBe(5600);
    expect(engine.getOverlaySnapshot().queuedTierId).toBeNull();

    // Deal partial damage, then queue_tier mid-run -> preserved active run + queuedTierId set
    engine.ingestGift(
      makeGiftInput({ tiktokUserId: 'u1', handle: '@raider', unitCoins: 600, occurredAt: new Date(nowMs) }),
    );
    engine.applyAdminCommand(makeCommand('queue_tier', { tierId: 'galaxy' }));
    expect(engine.getOverlaySnapshot().tierId).toBe('whale');
    expect(engine.getOverlaySnapshot().damageDealt).toBe(600);
    expect(engine.getOverlaySnapshot().queuedTierId).toBe('galaxy');

    // Swap skin live without losing HP
    engine.applyAdminCommand(makeCommand('swap_skin', { skin: 'cyber' }));
    expect(engine.getOverlaySnapshot().skin).toBe('cyber');
    expect(engine.getOverlaySnapshot().damageDealt).toBe(600);

    // Safe reset archives partial real vault and starts fresh queued tier VD-002
    const oldId = engine.getOverlaySnapshot().vaultRunId;
    nowMs += 5_000;
    engine.applyAdminCommand(makeCommand('reset_vault'));

    const archivedRow = db
      .prepare('SELECT status, damage_dealt, archived_at, fx_nzd_per_usd_snapshot FROM vault_runs WHERE id = ?')
      .get(oldId) as {
      status: string;
      damage_dealt: number;
      archived_at: string | null;
      fx_nzd_per_usd_snapshot: number;
    };
    expect(archivedRow.status).toBe('archived');
    expect(archivedRow.damage_dealt).toBe(600);
    expect(archivedRow.archived_at).not.toBeNull();
    expect(archivedRow.fx_nzd_per_usd_snapshot).toBe(1.86);

    const outboxBatch = repo.claimOutboxBatch(50, '2099-01-01T00:00:00.000Z');
    expect(
      outboxBatch.some(
        (item) =>
          item.entityType === 'vault_run' &&
          item.entityId === oldId &&
          (item.payload as { status: string }).status === 'archived',
      ),
    ).toBe(true);

    // Fresh vault uses queued galaxy tier & VD-002
    let snap = engine.getOverlaySnapshot();
    expect(snap.vaultCode).toBe('VD-002');
    expect(snap.tierId).toBe('galaxy');
    expect(snap.damageDealt).toBe(0);
    expect(snap.queuedTierId).toBeNull();

    // Crack VD-002, finish overtime & celebrate -> waits for manual start_next_vault
    engine.ingestGift(makeGiftInput({ unitCoins: 2600, occurredAt: new Date(nowMs) }));
    nowMs += 10_000;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().phase).toBe('celebrate');

    nowMs += 5_000;
    engine.tick(nowMs);
    snap = engine.getOverlaySnapshot();
    expect(snap.phase).toBe('completed');
    expect(snap.pausedForManualStart).toBe(true);

    // Broadcast verified drops capped at 5
    for (let i = 1; i <= 6; i += 1) {
      engine.applyAdminCommand(
        makeCommand('broadcast_verified_drop', { handle: `@winner${i}`, prize: 'Galaxy' }),
      );
    }
    expect(engine.getOverlaySnapshot().verifiedTicker).toHaveLength(5);
    expect(engine.getOverlaySnapshot().verifiedTicker[0]).toEqual({
      handle: '@winner6',
      prize: 'Galaxy',
    });

    engine.applyAdminCommand(makeCommand('start_next_vault'));
    snap = engine.getOverlaySnapshot();
    expect(snap.vaultCode).toBe('VD-003');
    expect(snap.phase).toBe('active');
    expect(snap.pausedForManualStart).toBe(false);
  });

  it('finalizes expired overtime immediately on hydrate() after crash/restart and writes winner_payouts', () => {
    const dbPath = createTempDbPath();
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');

    // Run 1: crack vault into overtime, then crash (close DB)
    {
      const db1 = openVaultDb(dbPath);
      const repo1 = new VaultRepository(db1);
      const engine1 = new VaultEngine(
        repo1,
        DEFAULT_TIERS,
        makeSettings({ overtimeDurationSec: 180, celebrateDurationSec: 6 }),
        { now: () => nowMs },
      );
      engine1.hydrate();
      engine1.applyAdminCommand(makeCommand('swap_skin', { skin: 'newyear' }));

      engine1.ingestGift(
        makeGiftInput({
          tiktokUserId: 'uMvp',
          handle: '@champ',
          giftName: 'Interstellar',
          unitCoins: 2000,
          occurredAt: new Date(nowMs),
        }),
      );
      nowMs += 2_000;
      engine1.ingestGift(
        makeGiftInput({
          tiktokUserId: 'uFinal',
          handle: '@snipe',
          giftName: 'Galaxy',
          unitCoins: 1000,
          occurredAt: new Date(nowMs),
        }),
      );
      expect(engine1.getOverlaySnapshot().phase).toBe('overtime');
      db1.close();
    }

    // Advance clock past overtimeDurationSec (180s) while engine was offline
    nowMs += 200_000;

    // Run 2: reopen DB and hydrate fresh VaultEngine
    const { db: db2, repo: repo2 } = createRepo(dbPath);
    const engine2 = new VaultEngine(
      repo2,
      DEFAULT_TIERS,
      makeSettings({ overtimeDurationSec: 180, celebrateDurationSec: 6 }),
      { now: () => nowMs },
    );
    engine2.hydrate();

    const snap = engine2.getOverlaySnapshot();
    expect(snap.phase).toBe('celebrate');
    expect(snap.skin).toBe('newyear');
    expect(snap.mvpHandle).toBe('@champ');
    expect(snap.finalBlowHandle).toBe('@snipe');
    expect(snap.overtimeCoins).toBe(400);

    const payouts = db2
      .prepare('SELECT role, winner_handle, prize_coins FROM winner_payouts ORDER BY role ASC')
      .all();
    expect(payouts).toEqual([
      { role: 'final_blow', winner_handle: '@snipe', prize_coins: 99 },
      { role: 'mvp', winner_handle: '@champ', prize_coins: 1000 },
    ]);

    // Simulate another restart after celebrate duration elapsed -> auto-rollover to VD-002
    db2.close();
    nowMs += 10_000;
    const { repo: repo3 } = createRepo(dbPath);
    const engine3 = new VaultEngine(
      repo3,
      DEFAULT_TIERS,
      makeSettings({ overtimeDurationSec: 180, celebrateDurationSec: 6, autoRolloverNextVault: true }),
      { now: () => nowMs },
    );
    engine3.hydrate();

    const snap3 = engine3.getOverlaySnapshot();
    expect(snap3.vaultCode).toBe('VD-002');
    expect(snap3.phase).toBe('active');
    expect(snap3.damageDealt).toBe(0);
  });

  it('defaults simulator overtime to 15s while live uses 180s under DEFAULT_ADMIN_SETTINGS', () => {
    const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { repo } = createRepo();
    const engine = new VaultEngine(repo, DEFAULT_TIERS, makeSettings(), { now: () => nowMs });
    engine.hydrate();

    // Crack live vault under DEFAULT_ADMIN_SETTINGS (180s)
    engine.ingestGift(
      makeGiftInput({ tiktokUserId: 'uLive', handle: '@live', unitCoins: 2600, occurredAt: new Date(nowMs) }),
    );
    expect(engine.getOverlaySnapshot().phase).toBe('overtime');
    expect(engine.getOverlaySnapshot().overtimeLeftSec).toBe(180);

    // Switch to simulator and crack sandbox vault under DEFAULT_ADMIN_SETTINGS (15s)
    engine.setAdapterMode('simulator');
    engine.applyAdminCommand(
      makeCommand('simulate_gift', { handle: '@sim', giftName: 'Interstellar', unitCoins: 2600 }),
    );
    expect(engine.getOverlaySnapshot().phase).toBe('overtime');
    expect(engine.getOverlaySnapshot().overtimeLeftSec).toBe(15);
  });

  it('recovers allowSameUserDoubleWin = false fallback after crash even when the non-MVP active hitter also gifted in overtime', () => {
    const dbPath = createTempDbPath();
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');

    {
      const db1 = openVaultDb(dbPath);
      const repo1 = new VaultRepository(db1);
      const engine1 = new VaultEngine(
        repo1,
        DEFAULT_TIERS,
        makeSettings({ allowSameUserDoubleWin: false, overtimeDurationSec: 180 }),
        { now: () => nowMs },
      );
      engine1.hydrate();

      // Non-MVP @helper hits during active phase with Money Gun (500)
      engine1.ingestGift(
        makeGiftInput({
          tiktokUserId: 'uHelper',
          handle: '@helper',
          giftName: 'Money Gun',
          unitCoins: 500,
          occurredAt: new Date(nowMs),
        }),
      );

      // MVP @champ cracks vault in active phase (2150 -> total 2650 >= 2600)
      nowMs += 1_000;
      engine1.ingestGift(
        makeGiftInput({
          tiktokUserId: 'uChamp',
          handle: '@champ',
          giftName: 'Whale',
          unitCoins: 2150,
          occurredAt: new Date(nowMs),
        }),
      );

      // @helper ALSO gifts during overtime, pushing @helper's lastHitAt past crackedAt!
      nowMs += 5_000;
      engine1.ingestGift(
        makeGiftInput({
          tiktokUserId: 'uHelper',
          handle: '@helper',
          giftName: 'Cap',
          unitCoins: 99,
          occurredAt: new Date(nowMs),
        }),
      );

      db1.close();
    }

    // Advance past overtime and restart engine
    nowMs += 185_000;
    const { db: db2, repo: repo2 } = createRepo(dbPath);
    const engine2 = new VaultEngine(
      repo2,
      DEFAULT_TIERS,
      makeSettings({ allowSameUserDoubleWin: false, overtimeDurationSec: 180 }),
      { now: () => nowMs },
    );
    engine2.hydrate();

    const snap = engine2.getOverlaySnapshot();
    expect(snap.phase).toBe('celebrate');
    expect(snap.mvpHandle).toBe('@champ');
    expect(snap.finalBlowHandle).toBe('@helper');
    expect(snap.finalBlowGiftName).toBe('Money Gun');

    const finalizedRun = engine2.getActiveRun(false);
    expect(finalizedRun.finalBlowHandle).toBe('@helper');
    expect(finalizedRun.finalBlowGiftName).toBe('Money Gun');
    expect(finalizedRun.finalBlowCoins).toBe(500);

    const payouts = db2
      .prepare('SELECT role, winner_handle FROM winner_payouts ORDER BY role ASC')
      .all();
    expect(payouts).toEqual([
      { role: 'final_blow', winner_handle: '@helper' },
      { role: 'mvp', winner_handle: '@champ' },
    ]);
  });

  it('reconciles elapsed live overtime immediately when switching back from simulator before emitting snapshot', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { db, repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      DEFAULT_TIERS,
      makeSettings({ overtimeDurationSec: 30, celebrateDurationSec: 6 }),
      { now: () => nowMs },
    );
    engine.hydrate();

    // Crack live vault into overtime (30s)
    engine.ingestGift(
      makeGiftInput({ tiktokUserId: 'uLive', handle: '@live_champ', unitCoins: 2600, occurredAt: new Date(nowMs) }),
    );
    expect(engine.getOverlaySnapshot().phase).toBe('overtime');

    // Switch to simulator while live overtime runs down
    engine.setAdapterMode('simulator');

    const events: OverlayDeltaEvent[] = [];
    engine.on('overlay_event', (ev: OverlayDeltaEvent) => events.push(ev));

    // Advance clock past live overtimeDurationSec (30s) while in simulator mode
    nowMs += 35_000;

    // Switching back to live must reconcile live overtime -> celebrate before emitting snapshot
    engine.setAdapterMode('tiktok_connector');

    const snapshotEvents = events.filter((e) => e.type === 'snapshot');
    expect(snapshotEvents.length).toBeGreaterThanOrEqual(1);
    const emittedSnap = snapshotEvents[snapshotEvents.length - 1];
    if (emittedSnap.type === 'snapshot') {
      expect(emittedSnap.data.isSimulated).toBe(false);
      expect(emittedSnap.data.phase).toBe('celebrate');
      expect(emittedSnap.data.mvpHandle).toBe('@live_champ');
    }
    expect(events.some((e) => e.type === 'vault_finalized')).toBe(true);
    expect(
      (db.prepare('SELECT COUNT(*) AS cnt FROM winner_payouts').get() as { cnt: number }).cnt,
    ).toBe(2);
  });

  it('updates live FX, exchange yield, tax rate, overtime, rollover, and double-win via updateSettings() and persists to SQLite', () => {
    const dbPath = createTempDbPath();
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { db, repo } = createRepo(dbPath);
    const engine = new VaultEngine(repo, DEFAULT_TIERS, makeSettings(), { now: () => nowMs });
    engine.hydrate();

    const overlayEvents: OverlayDeltaEvent[] = [];
    const settingsEvents: EngineSettingsChangedEvent[] = [];
    engine.on('overlay_event', (ev: OverlayDeltaEvent) => overlayEvents.push(ev));
    engine.on('settings_changed', (ev: EngineSettingsChangedEvent) => settingsEvents.push(ev));

    // Invalid activeTierId should preserve existing valid activeTierId ('galaxy'), while skin change emits skin_changed
    engine.updateSettings({
      id: 1,
      nzdPerUsd: 2.0,
      exchangeYieldMode: 'cashout_gst',
      exchangeYieldRate: 0.4,
      nzMarginalTaxRate: 0.39,
      nzAccLevyRate: 0.0167,
      activeSkin: 'cyber',
      activeTierId: 'nonexistent-tier',
      overtimeDurationSec: 45,
      celebrateDurationSec: 4,
      autoRolloverNextVault: false,
      allowSameUserDoubleWin: false,
      updatedAt: '2026-12-06T12:05:00.000Z',
    });

    expect(engine.getSettings()).toMatchObject({
      nzdPerUsd: 2.0,
      exchangeYieldMode: 'cashout_gst',
      exchangeYieldRate: 0.4,
      nzMarginalTaxRate: 0.39,
      nzAccLevyRate: 0.0167,
      activeSkin: 'cyber',
      activeTierId: 'galaxy',
      overtimeDurationSec: 45,
      celebrateDurationSec: 4,
      autoRolloverNextVault: false,
      allowSameUserDoubleWin: false,
    });
    expect(overlayEvents).toContainEqual({ type: 'skin_changed', data: { skin: 'cyber' } });
    // Inbound updateSettings must not echo back settings_changed
    expect(settingsEvents).toHaveLength(0);
    expect(repo.loadSettings()).toMatchObject({
      nzdPerUsd: 2.0,
      exchangeYieldRate: 0.4,
      nzAccLevyRate: 0.0167,
      overtimeDurationSec: 45,
      autoRolloverNextVault: false,
      allowSameUserDoubleWin: false,
    });

    // Subsequent gifts and crack/finalization use updated FX, yield, tax, overtime, double-win, and manual rollover
    engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uA',
        handle: '@alice',
        giftName: 'Money Gun',
        unitCoins: 500,
        occurredAt: new Date(nowMs),
      }),
    );
    nowMs += 1_000;
    engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uB',
        handle: '@bob',
        giftName: 'Whale',
        unitCoins: 2150,
        occurredAt: new Date(nowMs),
      }),
    );

    expect(engine.getOverlaySnapshot().overtimeLeftSec).toBe(45);

    const giftFxRows = db
      .prepare('SELECT fx_nzd_per_usd_snapshot FROM gift_events')
      .all() as Array<{ fx_nzd_per_usd_snapshot: number }>;
    expect(giftFxRows.every((r) => r.fx_nzd_per_usd_snapshot === 2.0)).toBe(true);

    // Advance 45s to finalize overtime -> double-win false rolls finalBlow to @alice
    nowMs += 45_000;
    engine.tick(nowMs);

    const run = engine.getActiveRun(false);
    expect(run.status).toBe('celebrate');
    expect(run.fxNzdPerUsdSnapshot).toBe(2.0);
    expect(run.exchangeYieldSnapshot).toBe(0.4);
    expect(run.taxRateSnapshot).toBeCloseTo(0.4067, 6);
    expect(run.mvpHandle).toBe('@bob');
    expect(run.finalBlowHandle).toBe('@alice');

    // MVP prize = 1000 coins at yield 0.40 -> 1000 / 80 = $12.50 USD -> $25.00 NZD
    const mvpPayout = db
      .prepare("SELECT est_swap_usd, est_swap_nzd FROM winner_payouts WHERE role = 'mvp'")
      .get() as { est_swap_usd: number; est_swap_nzd: number };
    expect(mvpPayout).toEqual({ est_swap_usd: 12.5, est_swap_nzd: 25.0 });

    // Celebrate finishes after 4s and pauses because autoRolloverNextVault = false
    nowMs += 4_000;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().phase).toBe('completed');
    expect(engine.getOverlaySnapshot().pausedForManualStart).toBe(true);

    // Restarted engine hydrates the persisted settings from SQLite
    db.close();
    const { repo: repo2 } = createRepo(dbPath);
    const restarted = new VaultEngine(repo2, DEFAULT_TIERS, makeSettings(), { now: () => nowMs });
    restarted.hydrate();
    expect(restarted.getSettings()).toMatchObject({
      nzdPerUsd: 2.0,
      exchangeYieldMode: 'cashout_gst',
      nzAccLevyRate: 0.0167,
      activeSkin: 'cyber',
      overtimeDurationSec: 45,
      autoRolloverNextVault: false,
      allowSameUserDoubleWin: false,
    });
  });

  it('emits settings_changed when applyAdminCommand or rollover mutates activeSkin or activeTierId (live only for tiers)', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      DEFAULT_TIERS,
      makeSettings({ overtimeDurationSec: 10, celebrateDurationSec: 5, autoRolloverNextVault: true }),
      { now: () => nowMs },
    );
    engine.hydrate();

    const emitted: EngineSettingsChangedEvent[] = [];
    engine.on('settings_changed', (ev: EngineSettingsChangedEvent) => emitted.push(ev));

    engine.applyAdminCommand(makeCommand('swap_skin', { skin: 'newyear' }));
    engine.applyAdminCommand(makeCommand('queue_tier', { tierId: 'whale' }));
    engine.applyAdminCommand(makeCommand('start_next_vault', { tierId: 'interstellar' }));

    expect(emitted).toEqual([
      { activeSkin: 'newyear', activeTierId: 'galaxy' },
      { activeSkin: 'newyear', activeTierId: 'whale' },
      { activeSkin: 'newyear', activeTierId: 'interstellar' },
    ]);

    // Simulator queue_tier/start_next_vault must NOT mutate live activeTierId or emit tier changes
    emitted.length = 0;
    engine.setAdapterMode('simulator');
    engine.applyAdminCommand(makeCommand('queue_tier', { tierId: 'lion' }));
    engine.applyAdminCommand(makeCommand('start_next_vault', { tierId: 'ttu' }));
    expect(emitted).toEqual([]);
    expect(engine.getSettings().activeTierId).toBe('interstellar');

    // Back in live mode, mid-run rollover applying queuedTierId emits settings_changed
    engine.setAdapterMode('tiktok_connector');
    engine.ingestGift(
      makeGiftInput({ unitCoins: 26000, occurredAt: new Date(nowMs) }),
    );
    engine.applyAdminCommand(makeCommand('queue_tier', { tierId: 'galaxy' }));
    emitted.length = 0;

    nowMs += 10_000;
    engine.tick(nowMs); // overtime -> celebrate
    nowMs += 5_000;
    engine.tick(nowMs); // celebrate -> rollover applying queuedTierId 'galaxy'

    expect(engine.getOverlaySnapshot().tierId).toBe('galaxy');
    expect(emitted).toEqual([{ activeSkin: 'newyear', activeTierId: 'galaxy' }]);
  });

  it('supports likes_only ranking warm-up tier with zero payouts while still logging real gifts for IRD', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { db, repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      ALL_DEFAULT_TIERS,
      makeSettings({ activeTierId: 'likes_warmup', overtimeDurationSec: 10, celebrateDurationSec: 5 }),
      { now: () => nowMs },
    );
    engine.hydrate();

    const snap0 = engine.getOverlaySnapshot();
    expect(snap0.tierId).toBe('likes_warmup');
    expect(snap0.damageMode).toBe('likes_only');
    expect(snap0.mvpCoins).toBe(0);
    expect(snap0.finalCoins).toBe(0);

    // Real gift accidentally sent during likes_only is logged to gift_events for IRD, deals 0 HP damage
    const giftRes = engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uAccidental',
        handle: '@accidental',
        giftName: 'Rose',
        unitCoins: 1,
        deltaCount: 5,
        occurredAt: new Date(nowMs),
      }),
    );
    expect(giftRes.accepted).toBe(true);
    expect(engine.getOverlaySnapshot().damageDealt).toBe(0);
    expect(engine.getOverlaySnapshot().raiders).toHaveLength(0);
    expect(
      (db.prepare('SELECT COUNT(*) AS cnt FROM gift_events').get() as { cnt: number }).cnt,
    ).toBe(1);

    // Likes deal 1 DMG each, rank players, crack vault at 1,500, and enter overtime
    engine.ingestLikes({ handle: '@tapperA', count: 900, isSimulated: false });
    nowMs += 1_000;
    engine.ingestLikes({ handle: '@tapperB', count: 600, isSimulated: false });

    const otSnap = engine.getOverlaySnapshot();
    expect(otSnap.phase).toBe('overtime');
    expect(otSnap.damageDealt).toBe(1500);
    expect(otSnap.mvpHandle).toBe('@tapperA');
    expect(otSnap.finalBlowHandle).toBe('@tapperB');
    expect(otSnap.overtimeCoins).toBe(0);

    // Finalizing likes_only creates ZERO winner_payouts (ranking only, no reward!)
    nowMs += 10_000;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().phase).toBe('celebrate');
    expect(
      (db.prepare('SELECT COUNT(*) AS cnt FROM winner_payouts').get() as { cnt: number }).cnt,
    ).toBe(0);
    // Still only the 1 genuine gift row in gift_events (no fake coin rows from likes)
    expect(
      (db.prepare('SELECT COUNT(*) AS cnt FROM gift_events').get() as { cnt: number }).cnt,
    ).toBe(1);
  });

  it('enforces one_coin_only damage filter on rose_trial while still recording larger gifts for IRD', () => {
    const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { db, repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      ALL_DEFAULT_TIERS,
      makeSettings({ activeTierId: 'rose_trial' }),
      { now: () => nowMs },
    );
    engine.hydrate();

    expect(engine.getOverlaySnapshot().damageMode).toBe('one_coin_only');

    // 100-coin Hand Heart does NOT deal HP damage in 1-coin-only mode, but IS persisted in gift_events for IRD
    const bigRes = engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uBig',
        handle: '@bigsender',
        giftName: 'Hand Heart',
        unitCoins: 100,
        deltaCount: 1,
        occurredAt: new Date(nowMs),
      }),
    );
    expect(bigRes.accepted).toBe(true);
    expect(engine.getOverlaySnapshot().damageDealt).toBe(0);
    expect(engine.getOverlaySnapshot().raiders).toHaveLength(0);

    // 1-coin Roses DO deal damage
    const roseRes = engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uRose',
        handle: '@rosefan',
        giftName: 'Rose',
        unitCoins: 1,
        deltaCount: 10,
        occurredAt: new Date(nowMs + 1000),
      }),
    );
    expect(roseRes.accepted).toBe(true);
    expect(engine.getOverlaySnapshot().damageDealt).toBe(10);
    expect(engine.getOverlaySnapshot().mvpHandle).toBe('@rosefan');

    expect(
      (db.prepare('SELECT SUM(total_coins) AS total FROM gift_events').get() as { total: number }).total,
    ).toBe(110);
  });

  it('exposes queuedTierName in OverlaySnapshot, supports clearing queue, and guards sim_control to sandbox mode', () => {
    const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { repo } = createRepo();
    const engine = new VaultEngine(repo, ALL_DEFAULT_TIERS, makeSettings(), { now: () => nowMs });
    engine.hydrate();

    // sim_control rejected in live mode
    expect(() =>
      engine.applyAdminCommand(makeCommand('sim_control', { action: 'start_rush_100' })),
    ).toThrow(/live adapter mode/i);

    // Hit vault once so queueing defers to next vault
    engine.ingestGift(makeGiftInput({ unitCoins: 50, occurredAt: new Date(nowMs) }));
    engine.applyAdminCommand(makeCommand('queue_tier', { tierId: 'rose_trial' }));
    expect(engine.getOverlaySnapshot().queuedTierId).toBe('rose_trial');
    expect(engine.getOverlaySnapshot().queuedTierName).toBe('1-Coin Rose Vault');

    // Clear queue with tierId: null
    engine.applyAdminCommand(makeCommand('queue_tier', { tierId: null }));
    expect(engine.getOverlaySnapshot().queuedTierId).toBeNull();
    expect(engine.getOverlaySnapshot().queuedTierName).toBeNull();

    // sim_control accepted in simulator mode
    engine.setAdapterMode('simulator');
    expect(() =>
      engine.applyAdminCommand(makeCommand('sim_control', { action: 'start_rush_100' })),
    ).not.toThrow();
  });

  it('auto-escalates through all 7 tiers in sortOrder when autoEscalate is enabled', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      ALL_DEFAULT_TIERS,
      makeSettings({
        activeTierId: 'likes_warmup',
        overtimeDurationSec: 5,
        celebrateDurationSec: 2,
        autoRolloverNextVault: true,
      }),
      { now: () => nowMs, adapterMode: 'simulator', simOvertimeDurationSec: 5 },
    );
    engine.hydrate();
    engine.applyAdminCommand(makeCommand('queue_tier', { autoEscalate: true }));

    const expectedOrder = [
      'likes_warmup',
      'rose_trial',
      'galaxy',
      'whale',
      'interstellar',
      'lion',
      'ttu',
    ];

    for (let i = 0; i < expectedOrder.length; i += 1) {
      const snap = engine.getOverlaySnapshot();
      expect(snap.tierId).toBe(expectedOrder[i]);
      if (i + 1 < expectedOrder.length) {
        expect(snap.queuedTierId).toBe(expectedOrder[i + 1]);
      } else {
        expect(snap.queuedTierId).toBeNull();
      }

      if (snap.damageMode === 'likes_only') {
        engine.ingestLikes({ handle: '@tapper', count: snap.targetHp, isSimulated: true });
      } else if (snap.damageMode === 'one_coin_only') {
        engine.ingestGift(
          makeGiftInput({
            unitCoins: 1,
            deltaCount: snap.targetHp,
            source: 'simulator',
            isSimulated: true,
            occurredAt: new Date(nowMs),
          }),
        );
      } else {
        engine.ingestGift(
          makeGiftInput({
            unitCoins: snap.targetHp,
            deltaCount: 1,
            source: 'simulator',
            isSimulated: true,
            occurredAt: new Date(nowMs),
          }),
        );
      }

      nowMs += 6_000;
      engine.tick(nowMs); // overtime -> celebrate
      nowMs += 3_000;
      engine.tick(nowMs); // celebrate -> next tier in ladder!
    }

    // Stays on TTU after reaching the top of the ladder
    expect(engine.getOverlaySnapshot().tierId).toBe('ttu');
  });

  it('emits vip_support shoutout for non-qualifying warm-up gifts and enforces One-Shot Shield (50% HP cap) when enabled', () => {
    const nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { db, repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      ALL_DEFAULT_TIERS,
      makeSettings({ activeTierId: 'rose_trial' }),
      { now: () => nowMs },
    );
    engine.hydrate();

    const events: OverlayDeltaEvent[] = [];
    engine.on('overlay_event', (ev: OverlayDeltaEvent) => events.push(ev));

    // Lion (29,999) during 1-Coin Rose Vault -> 0 HP damage, logged for IRD, emits vip_support!
    engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uWhale',
        handle: '@whalevip',
        giftName: 'Lion',
        unitCoins: 29999,
        deltaCount: 1,
        occurredAt: new Date(nowMs),
      }),
    );
    expect(engine.getOverlaySnapshot().damageDealt).toBe(0);
    expect(events).toContainEqual({
      type: 'vip_support',
      data: {
        handle: '@whalevip',
        giftName: 'Lion',
        totalCoins: 29999,
        damageMode: 'one_coin_only',
      },
    });

    // Switch to Galaxy Vault (2,600 HP) and enable One-Shot Shield (50% = 1,300 max HP hit)
    // Safe Arcade Mode defaults to true (TikTok-safe) and toggles cleanly via queue_tier
    expect(engine.getOverlaySnapshot().safeArcadeMode).toBe(true);
    expect(engine.getOverlaySnapshot().showAvatars).toBe(true);
    engine.applyAdminCommand(makeCommand('queue_tier', { safeArcadeMode: false, showAvatars: false }));
    expect(engine.getOverlaySnapshot().safeArcadeMode).toBe(false);
    expect(engine.getOverlaySnapshot().showAvatars).toBe(false);
    engine.applyAdminCommand(makeCommand('queue_tier', { tierId: 'galaxy', oneShotShield: true, safeArcadeMode: true, showAvatars: true }));
    expect(engine.getOverlaySnapshot().oneShotShield).toBe(true);
    expect(engine.getOverlaySnapshot().safeArcadeMode).toBe(true);
    expect(engine.getOverlaySnapshot().showAvatars).toBe(true);

    // Lion (29,999) deals max 1,300 HP (50% of 2,600) so vault stays active, while @whalevip gets full 29,999 MVP DMG!
    const res = engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uWhale',
        handle: '@whalevip',
        giftName: 'Lion',
        unitCoins: 29999,
        deltaCount: 1,
        occurredAt: new Date(nowMs + 1000),
      }),
    );
    expect(res.accepted).toBe(true);
    expect(res.crackedNow).toBe(false);
    const snap = engine.getOverlaySnapshot();
    expect(snap.phase).toBe('active');
    expect(snap.damageDealt).toBe(1300);
    expect(snap.mvpHandle).toBe('@whalevip');
    expect(snap.raiders[0]?.dmg).toBe(29999);
    expect(events.some((e) => e.type === 'gift_hit' && e.data.shieldCapped === true)).toBe(true);

    // Both Lions recorded in gift_events for 100% IRD accuracy
    expect(
      (db.prepare('SELECT SUM(total_coins) AS total FROM gift_events').get() as { total: number }).total,
    ).toBe(59998);
  });

  it('hybrid smart auto-scale scales UP on active clears, scales DOWN when viewers/gifters drop, and steps down idle 0-damage vaults only', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      ALL_DEFAULT_TIERS,
      makeSettings({
        activeTierId: 'galaxy',
        overtimeDurationSec: 10,
        celebrateDurationSec: 5,
        autoRolloverNextVault: true,
      }),
      { now: () => nowMs },
    );
    engine.hydrate();

    // Enable Hybrid Smart Auto-Scale with floor = rose_trial
    engine.applyAdminCommand(
      makeCommand('queue_tier', { scalingMode: 'smart', scaleFloorTierId: 'rose_trial' }),
    );
    engine.updateViewerCount(60, false); // supports Whale (40+ viewers)

    // 3 gifters crack Galaxy fast (within 30s) -> should scale UP to Whale!
    engine.ingestGift(makeGiftInput({ tiktokUserId: 'u1', handle: '@p1', unitCoins: 500, occurredAt: new Date(nowMs) }));
    engine.ingestGift(makeGiftInput({ tiktokUserId: 'u2', handle: '@p2', unitCoins: 500, occurredAt: new Date(nowMs + 5_000) }));
    engine.ingestGift(makeGiftInput({ tiktokUserId: 'u3', handle: '@p3', unitCoins: 1600, occurredAt: new Date(nowMs + 10_000) }));

    expect(engine.getOverlaySnapshot().queuedTierId).toBe('whale');

    nowMs += 20_000;
    engine.tick(nowMs); // overtime -> celebrate
    nowMs += 6_000;
    engine.tick(nowMs); // celebrate -> Whale!
    expect(engine.getOverlaySnapshot().tierId).toBe('whale');

    // Now simulate viewers dropping to 10 (below Whale's 40-viewer floor!) while Whale has 0 damage
    engine.updateViewerCount(10, false);
    nowMs += 16_000; // past 15s viewer-drop grace period
    engine.tick(nowMs);
    // Untouched 0-damage Whale cleanly steps down 1 tier to Galaxy!
    expect(engine.getOverlaySnapshot().tierId).toBe('galaxy');

    // Now someone spends 100 coins on Galaxy -> MUST NEVER step down mid-progress even if idle!
    engine.ingestGift(makeGiftInput({ tiktokUserId: 'u1', handle: '@p1', unitCoins: 100, occurredAt: new Date(nowMs) }));
    nowMs += 300_000;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().tierId).toBe('galaxy');
    expect(engine.getOverlaySnapshot().damageDealt).toBe(100);

    // When Galaxy eventually finishes with only 1 gifter and 10 viewers -> rolls DOWN to rose_trial (floor)!
    engine.ingestGift(makeGiftInput({ tiktokUserId: 'u1', handle: '@p1', unitCoins: 2500, occurredAt: new Date(nowMs) }));
    expect(engine.getOverlaySnapshot().queuedTierId).toBe('rose_trial');
    nowMs += 12_000;
    engine.tick(nowMs);
    nowMs += 6_000;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().tierId).toBe('rose_trial');

    // Never steps below configured floor (rose_trial) even after 5 minutes idle
    nowMs += 300_000;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().tierId).toBe('rose_trial');
  });

  it('enforces Production Beta soft-launch tier cap (Free Likes, 1-Coin Rose, Galaxy), BETA-### codes, and safe switching to Real mode', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { db, repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      ALL_DEFAULT_TIERS,
      makeSettings({
        activeTierId: 'whale',
        overtimeDurationSec: 10,
        celebrateDurationSec: 5,
        autoRolloverNextVault: true,
      }),
      { now: () => nowMs },
    );
    engine.hydrate();

    expect(engine.getOverlaySnapshot().runMode).toBe('real');
    expect(engine.getOverlaySnapshot().tierId).toBe('whale');

    // Switch untouched 0-damage live run into Production Beta -> steps down to Galaxy & tags BETA-001
    engine.applyAdminCommand(makeCommand('set_run_mode', { mode: 'beta' }));
    const betaSnap = engine.getOverlaySnapshot();
    expect(betaSnap.runMode).toBe('beta');
    expect(betaSnap.vaultCode).toBe('BETA-001');
    expect(betaSnap.tierId).toBe('galaxy');
    expect(engine.getSettings().runMode).toBe('beta');

    // High tiers are locked in Production Beta
    expect(() =>
      engine.applyAdminCommand(makeCommand('queue_tier', { tierId: 'whale' })),
    ).toThrow(/Production Beta/i);
    expect(() =>
      engine.applyAdminCommand(makeCommand('start_next_vault', { tierId: 'ttu' })),
    ).toThrow(/Production Beta/i);

    // Auto-Ladder in Beta caps at Galaxy (does not queue Whale)
    engine.applyAdminCommand(makeCommand('queue_tier', { scalingMode: 'ladder' }));
    expect(engine.getOverlaySnapshot().queuedTierId).toBeNull();

    // Real TikTok gift during Beta is synced to outbox for NZ IRD compliance (isSimulated = false)
    engine.ingestGift(
      makeGiftInput({
        tiktokUserId: 'uBetaFan',
        handle: '@betafan',
        unitCoins: 2600,
        occurredAt: new Date(nowMs),
      }),
    );
    expect(repo.countPendingOutbox()).toBeGreaterThan(0);

    // Switching to Real mode mid-round preserves current BETA-001 audit tag, then opens Real VD-002 on rollover
    engine.applyAdminCommand(makeCommand('set_run_mode', { mode: 'real' }));
    expect(engine.getActiveRun(false).vaultCode).toBe('BETA-001');
    expect(engine.getActiveRun(false).runMode).toBe('beta');

    nowMs += 11_000;
    engine.tick(nowMs); // overtime -> celebrate
    nowMs += 6_000;
    engine.tick(nowMs); // celebrate -> Real mode next vault!

    const realNext = engine.getOverlaySnapshot();
    expect(realNext.runMode).toBe('real');
    expect(realNext.vaultCode).toBe('VD-002');
    // Now Whale & TTU are unlocked!
    expect(() =>
      engine.applyAdminCommand(makeCommand('queue_tier', { tierId: 'ttu' })),
    ).not.toThrow();
    expect(engine.getOverlaySnapshot().tierId).toBe('ttu');

    // Verify BETA-001 persisted with run_mode='beta' in SQLite
    const betaRow = db
      .prepare("SELECT vault_code, run_mode FROM vault_runs WHERE vault_code = 'BETA-001'")
      .get() as { vault_code: string; run_mode: string };
    expect(betaRow).toEqual({ vault_code: 'BETA-001', run_mode: 'beta' });
  });

  it('respects manual Queue Tier selections on an old 0-damage vault without Smart Auto-Scale stepping it back down', () => {
    let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
    const { repo } = createRepo();
    const engine = new VaultEngine(
      repo,
      ALL_DEFAULT_TIERS,
      makeSettings({ activeTierId: 'likes_warmup' }),
      { now: () => nowMs },
    );
    engine.hydrate();

    // Vault sits idle for 20 minutes with 0 viewers
    nowMs += 20 * 60_000;
    engine.updateViewerCount(0, false);

    // Host manually selects Galaxy Vault -> applies immediately and stays locked on Galaxy
    engine.applyAdminCommand(makeCommand('queue_tier', { tierId: 'galaxy' }));
    expect(engine.getOverlaySnapshot().tierId).toBe('galaxy');

    // Subsequent ticks (1s, 30s, 5 minutes later) must NOT yank the host's manual pick back down
    nowMs += 1_000;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().tierId).toBe('galaxy');

    nowMs += 300_000;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().tierId).toBe('galaxy');

    // Re-enabling Smart Auto-Scale unlocks automatic step-down again
    engine.applyAdminCommand(makeCommand('queue_tier', { scalingMode: 'smart' }));
    nowMs += 1_000;
    engine.tick(nowMs);
    expect(engine.getOverlaySnapshot().tierId).toBe('rose_trial');
  });
});
