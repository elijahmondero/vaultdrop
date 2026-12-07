import crypto from 'node:crypto';
import type { HeartbeatTikTokStatus } from '@vaultdrop/shared';
import type { VaultEngine } from '../game/engine.js';
import type { JsonlLogger } from '../observability/logger.js';
import type { AdapterStatus, GiftAdapter } from './types.js';

export interface SimulatorAdapterOptions {
  engine: VaultEngine;
  logger: JsonlLogger;
  username?: string;
  now?: () => number;
}

const AUTO_CROWD_INTERVAL_MS = 650;
const REALISTIC_PACE_INTERVAL_MS = 1900;
const RUSH_100_INTERVAL_MS = 180;
const RUSH_100_PLAYER_COUNT = 100;
const RUSH_100_GIFTS_PER_TICK = 2;

const CROWD_HANDLES = [
  '@KiwiRaider',
  '@NightOwlNZ',
  '@TuiSniper',
  '@AotearoaAce',
  '@VaultBreaker',
  '@SouthernStar',
  '@ManaWolf',
  '@SilverFern',
] as const;

const SIM_GIFTS_SMALL: ReadonlyArray<{ giftId: number; giftName: string; unitCoins: number }> = [
  { giftId: 5655, giftName: 'Rose', unitCoins: 1 },
  { giftId: 5879, giftName: 'Doughnut', unitCoins: 30 },
  { giftId: 5880, giftName: 'Cap', unitCoins: 99 },
  { giftId: 6064, giftName: 'Hand Heart', unitCoins: 100 },
];

const SIM_GIFTS: ReadonlyArray<{ giftId: number; giftName: string; unitCoins: number }> = [
  { giftId: 5655, giftName: 'Rose', unitCoins: 1 },
  { giftId: 5879, giftName: 'Doughnut', unitCoins: 30 },
  { giftId: 6064, giftName: 'Hand Heart', unitCoins: 100 },
  { giftId: 6102, giftName: 'Corgi', unitCoins: 299 },
  { giftId: 6155, giftName: 'Money Gun', unitCoins: 500 },
  { giftId: 6200, giftName: 'Galaxy', unitCoins: 1000 },
];

const SIM_GIFTS_MEGA: ReadonlyArray<{ giftId: number; giftName: string; unitCoins: number }> = [
  { giftId: 6064, giftName: 'Hand Heart', unitCoins: 100 },
  { giftId: 6102, giftName: 'Corgi', unitCoins: 299 },
  { giftId: 6155, giftName: 'Money Gun', unitCoins: 500 },
  { giftId: 6200, giftName: 'Galaxy', unitCoins: 1000 },
  { giftId: 6250, giftName: 'Whale', unitCoins: 2150 },
];

/**
 * Isolated sandbox ingestion adapter for testing and demo streams.
 * Always marks events with `source: 'simulator'` and `isSimulated: true`.
 */
export class SimulatorAdapter implements GiftAdapter {
  readonly mode = 'simulator' as const;

  private readonly engine: VaultEngine;
  private readonly logger: JsonlLogger;
  private readonly username: string;
  private readonly now: () => number;

  private state: HeartbeatTikTokStatus = 'disconnected';
  private lastEventAt: string | null = null;
  private autoCrowdTimer: ReturnType<typeof setInterval> | null = null;
  private realisticPaceTimer: ReturnType<typeof setInterval> | null = null;
  private rush100Timer: ReturnType<typeof setInterval> | null = null;
  private crowdTick = 0;
  private realisticTick = 0;
  private rushPlayerCursor = 0;

  constructor(options: SimulatorAdapterOptions) {
    this.engine = options.engine;
    this.logger = options.logger;
    this.username = (options.username ?? 'simulator').trim() || 'simulator';
    this.now = options.now ?? (() => Date.now());
  }

  /**
   * Mark the simulator adapter active (`state = 'simulator'`).
   */
  async start(): Promise<void> {
    this.state = 'simulator';
    this.logger.info('system', 'SimulatorAdapter started', { username: this.username });
  }

  /**
   * Stop any active Auto-Crowd or 100-Player Rush intervals cleanly.
   */
  async stop(): Promise<void> {
    if (this.autoCrowdTimer !== null) {
      clearInterval(this.autoCrowdTimer);
      this.autoCrowdTimer = null;
    }
    if (this.realisticPaceTimer !== null) {
      clearInterval(this.realisticPaceTimer);
      this.realisticPaceTimer = null;
    }
    if (this.rush100Timer !== null) {
      clearInterval(this.rush100Timer);
      this.rush100Timer = null;
    }
    this.state = 'disconnected';
    this.logger.info('system', 'SimulatorAdapter stopped', { username: this.username });
  }

  /**
   * Return current simulator adapter status.
   */
  getStatus(): AdapterStatus {
    return {
      mode: this.mode,
      state: this.state,
      username: this.username,
      reconnectCount: 0,
      lastEventAt: this.lastEventAt,
      lastError: null,
    };
  }

  /**
   * Fire a single simulated gift strictly into the sandbox slot (`isSimulated: true`).
   */
  fireSingleGift(handle: string, giftName: string, unitCoins: number, count = 1): void {
    const cleanHandle = handle.trim() || '@SimViewer';
    const nowMs = this.now();
    this.lastEventAt = new Date(nowMs).toISOString();

    const matched = SIM_GIFTS.find((g) => g.giftName.toLowerCase() === giftName.trim().toLowerCase());
    this.engine.ingestGift({
      tiktokUserId: `sim:${cleanHandle}`,
      handle: cleanHandle,
      giftId: matched?.giftId ?? 0,
      giftName: giftName.trim() || 'Simulated Gift',
      unitCoins,
      deltaCount: Math.floor(count),
      idempotencyKey: `sim:${crypto.randomUUID()}`,
      source: 'simulator',
      isSimulated: true,
      occurredAt: new Date(nowMs),
    });
  }

  /**
   * Fire simulated viewer likes strictly into the sandbox slot (`isSimulated: true`).
   */
  fireLikes(handle: string, count: number): void {
    const cleanHandle = handle.trim() || '@SimViewer';
    this.lastEventAt = new Date(this.now()).toISOString();
    this.engine.ingestLikes({
      handle: cleanHandle,
      count,
      isSimulated: true,
    });
  }

  private fireModeAwareHit(handle: string, giftIndex: number): void {
    let damageMode = 'all_gifts';
    let targetHp = 2600;
    try {
      const run = this.engine.getActiveRun(true);
      if (run.status === 'celebrate' || run.status === 'completed' || run.status === 'archived') {
        return;
      }
      damageMode = run.tierSnapshot.damageMode ?? 'all_gifts';
      targetHp = run.targetHp;
    } catch {
      damageMode = 'all_gifts';
    }

    if (damageMode === 'likes_only') {
      const burst = 10 + ((giftIndex * 3) % 12);
      this.fireLikes(handle, burst);
      return;
    }

    // Sprinkle realistic background viewer likes so Free Likes Frenzy stays alive on gift tiers too
    if (giftIndex % 5 === 0) {
      this.fireLikes(handle, 30 + ((giftIndex * 7) % 35));
    }

    if (damageMode === 'one_coin_only') {
      this.fireSingleGift(handle, 'Rose', 1, 1);
      return;
    }

    const pool =
      targetHp <= 6000
        ? SIM_GIFTS_SMALL
        : targetHp >= 60000
          ? SIM_GIFTS_MEGA
          : SIM_GIFTS;
    const gift = pool[giftIndex % pool.length];
    this.fireSingleGift(handle, gift.giftName, gift.unitCoins, 1);
  }

  /**
   * Start realistic periodic Auto-Crowd stream (`650ms` interval) if not already running.
   */
  startAutoCrowd(): boolean {
    if (this.autoCrowdTimer !== null) {
      return true;
    }
    this.autoCrowdTimer = setInterval(() => {
      const handle = CROWD_HANDLES[this.crowdTick % CROWD_HANDLES.length];
      const idx = this.crowdTick % (SIM_GIFTS.length - 1);
      this.crowdTick += 1;
      this.fireModeAwareHit(handle, idx);
    }, AUTO_CROWD_INTERVAL_MS);
    return true;
  }

  /**
   * Stop Auto-Crowd stream if running.
   */
  stopAutoCrowd(): boolean {
    if (this.autoCrowdTimer !== null) {
      clearInterval(this.autoCrowdTimer);
      this.autoCrowdTimer = null;
    }
    return false;
  }

  /**
   * Simulate a TikTok `roomUser` viewer count update in sandbox mode.
   */
  setViewerCount(count: number): void {
    this.engine.updateViewerCount(count, true);
  }

  /**
   * Start realistic small-room live stream pace (`1900ms` interval, gentle gifts & likes).
   */
  startRealisticPace(): boolean {
    if (this.realisticPaceTimer !== null) {
      return true;
    }
    this.setViewerCount(14);
    this.realisticPaceTimer = setInterval(() => {
      const handle = CROWD_HANDLES[this.realisticTick % CROWD_HANDLES.length];
      const idx = this.realisticTick;
      this.realisticTick += 1;
      let damageMode = 'all_gifts';
      try {
        const run = this.engine.getActiveRun(true);
        if (run.status === 'celebrate' || run.status === 'completed' || run.status === 'archived') {
          return;
        }
        damageMode = run.tierSnapshot.damageMode ?? 'all_gifts';
      } catch {
        damageMode = 'all_gifts';
      }
      if (damageMode === 'likes_only') {
        this.fireLikes(handle, 12 + ((idx * 5) % 18));
        return;
      }
      if (idx % 2 === 0) {
        this.fireLikes(handle, 25 + ((idx * 9) % 35));
      }
      if (damageMode === 'one_coin_only') {
        this.fireSingleGift(handle, 'Rose', 1, 1);
        return;
      }
      const gift = SIM_GIFTS_SMALL[idx % SIM_GIFTS_SMALL.length];
      this.fireSingleGift(handle, gift.giftName, gift.unitCoins, 1);
    }, REALISTIC_PACE_INTERVAL_MS);
    return true;
  }

  /**
   * Stop realistic small-room pace if running.
   */
  stopRealisticPace(): boolean {
    if (this.realisticPaceTimer !== null) {
      clearInterval(this.realisticPaceTimer);
      this.realisticPaceTimer = null;
    }
    return false;
  }

  /**
   * Toggle realistic periodic Auto-Crowd gift stream (`650ms` interval).
   * Returns `true` when active, `false` when stopped.
   */
  toggleAutoCrowd(): boolean {
    if (this.autoCrowdTimer !== null) {
      return this.stopAutoCrowd();
    }
    return this.startAutoCrowd();
  }

  /**
   * Start 100-player rush (`@Raider01`..`@Raider100`, `180ms` interval, 2 hits/tick) if not already running.
   */
  startRush100(): boolean {
    if (this.rush100Timer !== null) {
      return true;
    }
    this.setViewerCount(320);
    this.rush100Timer = setInterval(() => {
      for (let i = 0; i < RUSH_100_GIFTS_PER_TICK; i += 1) {
        const playerNum = (this.rushPlayerCursor % RUSH_100_PLAYER_COUNT) + 1;
        const handle = `@Raider${String(playerNum).padStart(2, '0')}`;
        const giftIdx = this.rushPlayerCursor + i;
        this.rushPlayerCursor += 1;
        this.fireModeAwareHit(handle, giftIdx);
      }
    }, RUSH_100_INTERVAL_MS);
    return true;
  }

  /**
   * Stop 100-player rush if running.
   */
  stopRush100(): boolean {
    if (this.rush100Timer !== null) {
      clearInterval(this.rush100Timer);
      this.rush100Timer = null;
    }
    return false;
  }

  /**
   * Toggle 100-player TTU rush (`@Raider01`..`@Raider100`, `180ms` interval, 2 gifts/tick).
   * Returns `true` when active, `false` when stopped.
   */
  toggleRush100(): boolean {
    if (this.rush100Timer !== null) {
      return this.stopRush100();
    }
    return this.startRush100();
  }
}
