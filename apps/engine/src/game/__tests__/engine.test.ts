import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_TIERS,
  type AdminCommand,
  type AdminCommandType,
  type AdminSettings,
  type OverlayDeltaEvent,
} from '@vaultdrop/shared';
import { openVaultDb } from '../../storage/db.js';
import { VaultRepository } from '../../storage/repository.js';
import { VaultEngine, type GiftIngestInput } from '../engine.js';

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
});
