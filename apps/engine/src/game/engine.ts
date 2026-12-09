import { EventEmitter } from 'node:events';
import crypto from 'node:crypto';
import {
  BETA_ALLOWED_TIER_IDS,
  round2,
  type AdapterMode,
  type AdminCommand,
  type AdminSettings,
  type DamageMode,
  type GiftEvent,
  type OverlayDeltaEvent,
  type OverlaySnapshot,
  type RunMode,
  type SkinKey,
  type TierScalingMode,
  type VaultPhase,
  type VaultRun,
  type VaultTier,
  type WinnerPayout,
} from '@vaultdrop/shared';
import type { RaiderRecord, VaultRepository } from '../storage/repository.js';

export type GiftIngestInput = {
  tiktokUserId: string;
  handle: string;
  giftId: number;
  giftName: string;
  unitCoins: number;
  deltaCount: number;
  idempotencyKey: string;
  source: AdapterMode;
  isSimulated: boolean;
  occurredAt?: Date;
  avatarUrl?: string | null;
};

export type GiftIngestResult = {
  accepted: boolean;
  reason?:
    | 'duplicate'
    | 'simulated_blocked_in_live'
    | 'live_blocked_in_sandbox'
    | 'celebrating'
    | 'zero_delta';
  runId?: string;
  phase?: VaultPhase;
  crackedNow?: boolean;
};

type ActiveHitEntry = {
  handle: string;
  tiktokUserId: string;
  giftName: string;
  totalCoins: number;
};

export type EngineSettingsChangedEvent = {
  activeSkin: SkinKey;
  activeTierId: string;
  runMode?: 'beta' | 'real';
};

type SlotState = {
  isSimulated: boolean;
  run: VaultRun;
  raiders: RaiderRecord[];
  overtimeLeftSec: number;
  celebrateLeftSec: number;
  likes: number;
  frenzyLeftSec: number;
  queuedTierId: string | null;
  tierScalingMode: TierScalingMode;
  scaleFloorTierId: string;
  manualTierLocked: boolean;
  viewerCount: number | null;
  oneShotShield: boolean;
  pausedForManualStart: boolean;
  verifiedTicker: Array<{ handle: string; prize: string }>;
  activePhaseHitHistory: ActiveHitEntry[];
  lastTickMs: number;
};

const VALID_SKINS = new Set<SkinKey>(['christmas', 'newyear', 'cyber']);
const VALID_ADAPTERS = new Set<AdapterMode>(['tiktok_connector', 'tikfinity', 'simulator']);
const VALID_SCALING_MODES = new Set<TierScalingMode>(['manual', 'ladder', 'smart']);
const VALID_LIVE_RUN_MODES = new Set<'beta' | 'real'>(['beta', 'real']);
const BETA_ALLOWED_SET = new Set<string>(BETA_ALLOWED_TIER_IDS);
const MAX_VERIFIED_TICKER = 5;
const FRENZY_DURATION_SEC = 6.0;
const LIKES_PER_FRENZY = 1000;
const LIVE_IDLE_STEPDOWN_SEC = 180;
const SIM_IDLE_STEPDOWN_SEC = 25;
const VIEWER_DROP_GRACE_SEC = 15;

const TIER_MIN_VIEWERS: Readonly<Record<string, number>> = {
  likes_warmup: 0,
  rose_trial: 5,
  galaxy: 15,
  whale: 40,
  interstellar: 90,
  lion: 180,
  ttu: 300,
};

function computeTaxRate(settings: AdminSettings): number {
  return Math.round((settings.nzMarginalTaxRate + settings.nzAccLevyRate) * 1_000_000) / 1_000_000;
}

function computePayoutSwapCost(
  prizeCoins: number,
  settings: AdminSettings,
): { estSwapUsd: number; estSwapNzd: number } {
  const coinsPerUsd = settings.exchangeYieldRate * 200;
  const rawSwapUsd = coinsPerUsd > 0 ? prizeCoins / coinsPerUsd : 0;
  return {
    estSwapUsd: round2(rawSwapUsd),
    estSwapNzd: round2(rawSwapUsd * settings.nzdPerUsd),
  };
}

function compareRaiders(a: RaiderRecord, b: RaiderRecord): number {
  if (b.dmg !== a.dmg) {
    return b.dmg - a.dmg;
  }
  const aTime = Date.parse(a.firstReachedAt);
  const bTime = Date.parse(b.firstReachedAt);
  if (!Number.isNaN(aTime) && !Number.isNaN(bTime) && aTime !== bTime) {
    return aTime - bTime;
  }
  if (a.firstReachedAt !== b.firstReachedAt) {
    return a.firstReachedAt < b.firstReachedAt ? -1 : 1;
  }
  if (a.handle !== b.handle) {
    return a.handle < b.handle ? -1 : 1;
  }
  return 0;
}

function cloneRun(run: VaultRun): VaultRun {
  return {
    ...run,
    tierSnapshot: { ...run.tierSnapshot },
  };
}

function formatVaultCode(num: number, runMode: RunMode): string {
  const prefix = runMode === 'sandbox' ? 'SIM' : runMode === 'beta' ? 'BETA' : 'VD';
  return `${prefix}-${String(num).padStart(3, '0')}`;
}

function isSameRaider(
  a: { handle: string; tiktokUserId: string | null },
  b: { handle: string | null; tiktokUserId: string | null },
): boolean {
  if (a.tiktokUserId && b.tiktokUserId) {
    return a.tiktokUserId === b.tiktokUserId;
  }
  return a.handle === b.handle;
}

/**
 * Authoritative VaultDrop game engine managing the 3-phase vault lifecycle
 * (`active -> overtime -> celebrate`), deterministic MVP tie-breaking,
 * live/sandbox slot isolation, and crash-restart overtime recovery.
 */
export class VaultEngine extends EventEmitter {
  private readonly repo: VaultRepository;
  private readonly tiers: Record<string, VaultTier>;
  private readonly now: () => number;
  private readonly simOvertimeDurationSec: number;
  private settings: AdminSettings;
  private adapterMode: AdapterMode;
  private liveSlot: SlotState | null = null;
  private sandboxSlot: SlotState | null = null;
  private sandboxVaultSeq = 0;
  private cohostEnabled = true;
  private safeArcadeMode = true;
  private showAvatars = true;
  private readonly avatarByHandle = new Map<string, string>();

  constructor(
    repo: VaultRepository,
    tiers: Record<string, VaultTier>,
    settings: AdminSettings,
    options?: { now?: () => number; adapterMode?: AdapterMode; simOvertimeDurationSec?: number },
  ) {
    super();
    this.repo = repo;
    this.tiers = { ...tiers };
    this.settings = { ...settings };
    this.now = options?.now ?? (() => Date.now());
    this.adapterMode = options?.adapterMode ?? 'tiktok_connector';
    this.simOvertimeDurationSec = options?.simOvertimeDurationSec ?? 15;
  }

  private getOvertimeDurationSec(slot: SlotState): number {
    return slot.isSimulated ? this.simOvertimeDurationSec : this.settings.overtimeDurationSec;
  }

  private getDamageMode(run: VaultRun): DamageMode {
    return run.tierSnapshot.damageMode ?? 'all_gifts';
  }

  private emitOverlay(event: OverlayDeltaEvent): void {
    this.emit('overlay_event', event);
  }

  /**
   * Broadcast a non-state overlay event (such as AI Co-Host commentary) to all OBS clients.
   */
  emitExternalOverlayEvent(event: OverlayDeltaEvent): void {
    this.emitOverlay(event);
  }

  /**
   * Track whether the AI Co-Host mascot is enabled so snapshots stay consistent on reload.
   */
  setCohostEnabled(enabled: boolean): void {
    this.cohostEnabled = Boolean(enabled);
  }

  private rememberAvatar(handle: string, avatarUrl: string | null | undefined): string | null {
    const key = handle.trim().toLowerCase();
    const cleanUrl = typeof avatarUrl === 'string' && avatarUrl.startsWith('/overlay/avatar/') ? avatarUrl : null;
    if (key && cleanUrl) {
      this.avatarByHandle.set(key, cleanUrl);
      if (this.avatarByHandle.size > 500) {
        const oldest = this.avatarByHandle.keys().next().value;
        if (oldest !== undefined) {
          this.avatarByHandle.delete(oldest);
        }
      }
      return cleanUrl;
    }
    return key ? (this.avatarByHandle.get(key) ?? null) : null;
  }

  private getLiveRunMode(): 'beta' | 'real' {
    return this.settings.runMode === 'beta' ? 'beta' : 'real';
  }

  private getSlotRunMode(slot: SlotState): RunMode {
    if (slot.isSimulated) return 'sandbox';
    return slot.run.runMode ?? this.getLiveRunMode();
  }

  private isTierAllowedForSlot(slot: SlotState, tierId: string): boolean {
    if (slot.isSimulated || this.getLiveRunMode() !== 'beta') {
      return true;
    }
    return BETA_ALLOWED_SET.has(tierId);
  }

  private emitSettingsChanged(): void {
    this.emit('settings_changed', {
      activeSkin: this.settings.activeSkin,
      activeTierId: this.settings.activeTierId,
      ...(this.settings.runMode !== undefined ? { runMode: this.settings.runMode } : {}),
    } satisfies EngineSettingsChangedEvent);
  }

  private requireHydratedLiveSlot(): SlotState {
    if (!this.liveSlot) {
      throw new Error('VaultEngine has not been hydrated; call hydrate() first');
    }
    return this.liveSlot;
  }

  private isSandboxMode(): boolean {
    return this.adapterMode === 'simulator';
  }

  private activeSlot(): SlotState {
    return this.isSandboxMode() ? this.ensureSandboxSlot() : this.requireHydratedLiveSlot();
  }

  private getOrderedActiveTiers(slot?: SlotState): VaultTier[] {
    return Object.values(this.tiers)
      .filter((t) => t.isActive && (!slot || this.isTierAllowedForSlot(slot, t.id)))
      .sort((a, b) => a.sortOrder - b.sortOrder);
  }

  private getMinViewersForTier(tierId: string): number {
    return TIER_MIN_VIEWERS[tierId] ?? 0;
  }

  private getNextLadderTier(currentTierId: string, slot?: SlotState): VaultTier | null {
    const ordered = this.getOrderedActiveTiers(slot);
    const idx = ordered.findIndex((t) => t.id === currentTierId);
    if (idx < 0 || idx + 1 >= ordered.length) {
      return null;
    }
    return { ...ordered[idx + 1] };
  }

  private getPreviousTier(
    currentTierId: string,
    floorTierId: string,
    slot?: SlotState,
  ): VaultTier | null {
    const ordered = this.getOrderedActiveTiers(slot);
    const idx = ordered.findIndex((t) => t.id === currentTierId);
    const floorIdx = Math.max(0, ordered.findIndex((t) => t.id === floorTierId));
    if (idx <= floorIdx || idx <= 0) {
      return null;
    }
    return { ...ordered[idx - 1] };
  }

  /**
   * Hybrid Smart Auto-Scale (Gifters + Clear Speed + Live Viewer Count):
   * - Scales UP (+1) when a vault clears with strong activity and meets viewer floor
   * - Scales DOWN (-1) when a vault drags slowly, has <=2 gifters on paid tiers,
   *   or live viewer count drops below the current tier's floor (never below scaleFloorTierId)
   * - Holds current tier otherwise.
   */
  private computeSmartNextTier(slot: SlotState, nowMs: number): VaultTier | null {
    const currentId = slot.run.tierId;
    const currentTier = this.tiers[currentId];
    if (!currentTier) return null;

    const viewers = slot.viewerCount;
    const currentMinViewers = this.getMinViewersForTier(currentId);
    const uniqueGifters = slot.raiders.length;
    const startMs = Date.parse(slot.run.startedAt);
    const endMs = slot.run.crackedAt ? Date.parse(slot.run.crackedAt) : nowMs;
    const clearSec =
      !Number.isNaN(startMs) && !Number.isNaN(endMs) ? Math.max(0, (endMs - startMs) / 1000) : 0;

    // 1. Scale DOWN if room viewers fell below current tier floor, or round was slow / sparse
    const viewerTooLow = viewers !== null && viewers < currentMinViewers;
    const roundTooSlow = slot.run.crackedAt != null && clearSec >= 600;
    const tooFewGifters =
      slot.run.crackedAt != null && uniqueGifters <= 2 && currentTier.sortOrder >= 1;

    if (viewerTooLow || roundTooSlow || tooFewGifters) {
      const lower = this.getPreviousTier(currentId, slot.scaleFloorTierId, slot);
      if (lower) {
        return lower;
      }
      return null;
    }

    // 2. Scale UP if vault cleared strongly and meets next tier's viewer floor
    const next = this.getNextLadderTier(currentId, slot);
    if (!next) {
      return null;
    }
    const nextMinViewers = this.getMinViewersForTier(next.id);
    const viewersSupportUpgrade = viewers === null || viewers >= nextMinViewers;
    const strongClear =
      uniqueGifters >= 6 ||
      (uniqueGifters >= 3 && slot.run.crackedAt != null && clearSec <= 180);

    if (strongClear && viewersSupportUpgrade) {
      return next;
    }

    return null;
  }

  private resolveEffectiveAutoNextTier(slot: SlotState, nowMs: number): VaultTier | null {
    if (slot.queuedTierId) {
      return this.tiers[slot.queuedTierId] && this.isTierAllowedForSlot(slot, slot.queuedTierId)
        ? { ...this.tiers[slot.queuedTierId] }
        : null;
    }
    if (slot.tierScalingMode === 'ladder') {
      return this.getNextLadderTier(slot.run.tierId, slot);
    }
    if (slot.tierScalingMode === 'smart') {
      return this.computeSmartNextTier(slot, nowMs);
    }
    return null;
  }

  private resolveTierOrDefault(tierId: string, isSimulated = false): VaultTier {
    const direct = this.tiers[tierId];
    if (direct && (isSimulated || this.getLiveRunMode() !== 'beta' || BETA_ALLOWED_SET.has(direct.id))) {
      return { ...direct };
    }
    if (!isSimulated && this.getLiveRunMode() === 'beta') {
      const betaDefault = this.tiers.galaxy ?? this.tiers.rose_trial ?? this.tiers.likes_warmup;
      if (betaDefault) {
        return { ...betaDefault };
      }
    }
    const first = Object.values(this.tiers)[0];
    if (!first) {
      throw new Error('No vault tiers configured');
    }
    return { ...first };
  }

  private requireTier(tierId: unknown, slot?: SlotState): VaultTier {
    if (typeof tierId !== 'string' || !(tierId in this.tiers)) {
      throw new Error(`Unknown vault tier: ${String(tierId)}`);
    }
    if (slot && !this.isTierAllowedForSlot(slot, tierId)) {
      throw new Error(
        `Tier "${tierId}" is locked in Production Beta mode (allowed: Free Likes, 1-Coin Rose, Galaxy). Switch to Real Mode to unlock higher tiers.`,
      );
    }
    return { ...this.tiers[tierId] };
  }

  private nextVaultCode(isSimulated: boolean): string {
    if (isSimulated) {
      this.sandboxVaultSeq += 1;
      return formatVaultCode(this.sandboxVaultSeq, 'sandbox');
    }
    return formatVaultCode(this.repo.getNextVaultNumber(), this.getLiveRunMode());
  }

  private buildFreshRun(tier: VaultTier, isSimulated: boolean, nowMs: number): VaultRun {
    const runMode: RunMode = isSimulated ? 'sandbox' : this.getLiveRunMode();
    return {
      id: crypto.randomUUID(),
      vaultCode: this.nextVaultCode(isSimulated),
      tierId: tier.id,
      tierSnapshot: { ...tier },
      status: 'active',
      isSimulated,
      runMode,
      targetHp: tier.targetHp,
      damageDealt: 0,
      overtimeCoins: 0,
      mvpHandle: null,
      mvpUserId: null,
      mvpDamage: 0,
      finalBlowHandle: null,
      finalBlowUserId: null,
      finalBlowGiftName: null,
      finalBlowCoins: null,
      fxNzdPerUsdSnapshot: this.settings.nzdPerUsd,
      exchangeYieldSnapshot: this.settings.exchangeYieldRate,
      taxRateSnapshot: computeTaxRate(this.settings),
      startedAt: new Date(nowMs).toISOString(),
      crackedAt: null,
      finalizedAt: null,
      archivedAt: null,
    };
  }

  private createSlot(run: VaultRun, raiders: RaiderRecord[], nowMs: number): SlotState {
    return {
      isSimulated: run.isSimulated,
      run,
      raiders: [...raiders].sort(compareRaiders),
      overtimeLeftSec: 0,
      celebrateLeftSec: 0,
      likes: 0,
      frenzyLeftSec: 0,
      queuedTierId: null,
      tierScalingMode: 'smart',
      scaleFloorTierId: 'likes_warmup',
      manualTierLocked: false,
      viewerCount: null,
      oneShotShield: false,
      pausedForManualStart: false,
      verifiedTicker: [],
      activePhaseHitHistory: [],
      lastTickMs: nowMs,
    };
  }

  private hydrateSlot(isSimulated: boolean): SlotState {
    const nowMs = this.now();
    const loaded = this.repo.loadLatestActiveRun(isSimulated);

    if (!loaded) {
      const tier = this.resolveTierOrDefault(this.settings.activeTierId);
      const run = this.buildFreshRun(tier, isSimulated, nowMs);
      this.repo.saveRun(run, !isSimulated);
      return this.createSlot(run, [], nowMs);
    }

    if (isSimulated) {
      const match = /(\d+)$/.exec(loaded.run.vaultCode);
      if (match) {
        this.sandboxVaultSeq = Math.max(this.sandboxVaultSeq, Number.parseInt(match[1], 10));
      }
    }

    return this.createSlot(loaded.run, loaded.raiders, nowMs);
  }

  private recoverSlotTimers(slot: SlotState): void {
    const nowMs = this.now();
    if (slot.run.status === 'overtime') {
      const crackedMs = slot.run.crackedAt ? Date.parse(slot.run.crackedAt) : Number.NaN;
      const elapsedSec = Number.isNaN(crackedMs) ? 0 : Math.max(0, (nowMs - crackedMs) / 1000);
      slot.overtimeLeftSec = Math.max(0, this.getOvertimeDurationSec(slot) - elapsedSec);
      if (slot.overtimeLeftSec <= 0) {
        this.finalizeSlotVault(slot, nowMs);
      }
    } else if (slot.run.status === 'celebrate') {
      const finalizedMs = slot.run.finalizedAt ? Date.parse(slot.run.finalizedAt) : Number.NaN;
      const elapsedSec = Number.isNaN(finalizedMs) ? 0 : Math.max(0, (nowMs - finalizedMs) / 1000);
      slot.celebrateLeftSec = Math.max(0, this.settings.celebrateDurationSec - elapsedSec);
      if (slot.celebrateLeftSec <= 0) {
        this.completeCelebrate(slot, nowMs);
      }
    }
  }

  private ensureSandboxSlot(): SlotState {
    if (!this.sandboxSlot) {
      this.sandboxSlot = this.hydrateSlot(true);
      this.recoverSlotTimers(this.sandboxSlot);
    }
    return this.sandboxSlot;
  }

  /**
   * Hydrate persisted settings and active live vault state from SQLite,
   * finalizing expired overtime or celebrate phases that elapsed while offline.
   */
  hydrate(): void {
    const savedSettings = this.repo.loadSettings();
    if (savedSettings) {
      this.settings = { ...savedSettings };
    }
    this.liveSlot = this.hydrateSlot(false);
    this.recoverSlotTimers(this.liveSlot);
    if (this.isSandboxMode()) {
      this.sandboxSlot = this.hydrateSlot(true);
      this.recoverSlotTimers(this.sandboxSlot);
    }
  }

  /**
   * Return the current active ingestion adapter mode.
   */
  getAdapterMode(): AdapterMode {
    return this.adapterMode;
  }

  /**
   * Switch between live adapters (`tiktok_connector` / `tikfinity`) and the
   * isolated `simulator` sandbox slot without disturbing the paused live vault.
   */
  setAdapterMode(mode: AdapterMode): void {
    this.requireHydratedLiveSlot();
    if (!VALID_ADAPTERS.has(mode)) {
      throw new Error(`Invalid adapter mode: ${String(mode)}`);
    }
    this.adapterMode = mode;
    if (mode === 'simulator') {
      const alreadyExisted = this.sandboxSlot !== null;
      const sandbox = this.ensureSandboxSlot();
      if (alreadyExisted) {
        this.recoverSlotTimers(sandbox);
      }
      sandbox.lastTickMs = this.now();
    } else if (this.liveSlot) {
      this.recoverSlotTimers(this.liveSlot);
      this.liveSlot.lastTickMs = this.now();
    }
    this.emitOverlay({ type: 'snapshot', data: this.getOverlaySnapshot() });
  }

  /**
   * Validate, persist atomically, and apply one deduplicated gift hit to the active slot.
   */
  ingestGift(input: GiftIngestInput): GiftIngestResult {
    const live = this.requireHydratedLiveSlot();

    if (input.isSimulated && !this.isSandboxMode()) {
      return { accepted: false, reason: 'simulated_blocked_in_live' };
    }
    if (!input.isSimulated && this.isSandboxMode()) {
      return { accepted: false, reason: 'live_blocked_in_sandbox' };
    }

    const slot = this.isSandboxMode() ? this.ensureSandboxSlot() : live;

    if (
      !Number.isFinite(input.deltaCount) ||
      !Number.isFinite(input.unitCoins) ||
      input.deltaCount <= 0 ||
      input.unitCoins <= 0
    ) {
      return {
        accepted: false,
        reason: 'zero_delta',
        runId: slot.run.id,
        phase: slot.run.status,
      };
    }

    if (
      slot.run.status === 'celebrate' ||
      slot.run.status === 'completed' ||
      slot.run.status === 'archived'
    ) {
      return {
        accepted: false,
        reason: 'celebrating',
        runId: slot.run.id,
        phase: slot.run.status,
      };
    }

    const occurredMs = input.occurredAt ? input.occurredAt.getTime() : this.now();
    const occurredAtIso = new Date(occurredMs).toISOString();
    const unitCoinsInt = Math.floor(input.unitCoins);
    const deltaCountInt = Math.floor(input.deltaCount);
    const totalCoins = unitCoinsInt * deltaCountInt;
    const giftPhase: 'active' | 'overtime' = slot.run.status === 'overtime' ? 'overtime' : 'active';
    const handle = input.handle.trim() || input.tiktokUserId;
    const prevMvpHandle = slot.run.mvpHandle;
    const damageMode = this.getDamageMode(slot.run);
    const dealsDamage =
      damageMode === 'all_gifts' || (damageMode === 'one_coin_only' && unitCoinsInt === 1);

    // Build candidate raider list without mutating live state prior to DB commit
    const candidateRaiders = slot.raiders.map((r) => ({ ...r }));
    const candidateRun = cloneRun(slot.run);
    let crackedNow = false;
    let shieldCapped = false;

    if (dealsDamage) {
      const existingRaider = candidateRaiders.find((r) => r.handle === handle);
      if (existingRaider) {
        existingRaider.tiktokUserId = input.tiktokUserId;
        existingRaider.dmg += totalCoins;
        if (totalCoins > 0) {
          existingRaider.firstReachedAt = occurredAtIso;
        }
        existingRaider.lastHitAt = occurredAtIso;
      } else {
        candidateRaiders.push({
          handle,
          tiktokUserId: input.tiktokUserId,
          dmg: totalCoins,
          firstReachedAt: occurredAtIso,
          lastHitAt: occurredAtIso,
        });
      }
      candidateRaiders.sort(compareRaiders);
      const topRaider = candidateRaiders[0] ?? null;

      candidateRun.mvpHandle = topRaider?.handle ?? null;
      candidateRun.mvpUserId = topRaider?.tiktokUserId ?? null;
      candidateRun.mvpDamage = topRaider?.dmg ?? 0;

      if (giftPhase === 'active') {
        const maxSingleHitHp = slot.oneShotShield
          ? Math.max(1, Math.ceil(candidateRun.targetHp * 0.5))
          : totalCoins;
        const hpHit = Math.min(totalCoins, maxSingleHitHp);
        shieldCapped = slot.oneShotShield && totalCoins > maxSingleHitHp;
        const nextDamage = candidateRun.damageDealt + hpHit;
        if (nextDamage >= candidateRun.targetHp) {
          const overflow = Math.max(0, totalCoins - (candidateRun.targetHp - candidateRun.damageDealt));
          candidateRun.damageDealt = candidateRun.targetHp;
          candidateRun.overtimeCoins += overflow;
          candidateRun.status = 'overtime';
          candidateRun.crackedAt = occurredAtIso;
          candidateRun.finalBlowHandle = handle;
          candidateRun.finalBlowUserId = input.tiktokUserId;
          candidateRun.finalBlowGiftName = input.giftName;
          candidateRun.finalBlowCoins = totalCoins;
          crackedNow = true;
        } else {
          candidateRun.damageDealt = nextDamage;
        }
      } else {
        candidateRun.overtimeCoins += totalCoins;
      }
    }

    const giftEvent: GiftEvent = {
      id: crypto.randomUUID(),
      idempotencyKey: input.idempotencyKey,
      vaultRunId: candidateRun.id,
      tiktokUserId: input.tiktokUserId,
      handle,
      giftId: input.giftId,
      giftName: input.giftName,
      deltaCount: deltaCountInt,
      unitCoins: unitCoinsInt,
      totalCoins,
      phase: giftPhase,
      isSimulated: slot.isSimulated,
      source: input.source,
      fxNzdPerUsdSnapshot: this.settings.nzdPerUsd,
      occurredAt: occurredAtIso,
      syncedAt: null,
    };

    const committed = this.repo.recordGiftAtomically({
      run: candidateRun,
      gift: giftEvent,
      ...(dealsDamage
        ? {
            raiderDelta: {
              handle,
              tiktokUserId: input.tiktokUserId,
              dmg: totalCoins,
              hitAt: occurredAtIso,
            },
          }
        : {}),
      enqueueSync: !slot.isSimulated,
    });

    if (!committed) {
      return {
        accepted: false,
        reason: 'duplicate',
        runId: slot.run.id,
        phase: slot.run.status,
      };
    }

    if (!dealsDamage) {
      this.emitOverlay({
        type: 'vip_support',
        data: {
          handle,
          giftName: input.giftName,
          totalCoins,
          damageMode,
        },
      });
      return {
        accepted: true,
        runId: candidateRun.id,
        phase: candidateRun.status,
        crackedNow: false,
      };
    }

    slot.run = candidateRun;
    slot.raiders = candidateRaiders;
    if (giftPhase === 'active') {
      slot.activePhaseHitHistory.push({
        handle,
        tiktokUserId: input.tiktokUserId,
        giftName: input.giftName,
        totalCoins,
      });
    }
    if (crackedNow) {
      slot.overtimeLeftSec = this.getOvertimeDurationSec(slot);
      slot.lastTickMs = occurredMs;
    }

    const dethronedHandle =
      candidateRun.mvpHandle && prevMvpHandle && candidateRun.mvpHandle !== prevMvpHandle
        ? prevMvpHandle
        : null;

    const resolvedAvatarUrl = this.rememberAvatar(handle, input.avatarUrl);
    this.emitOverlay({
      type: 'gift_hit',
      data: {
        vaultRunId: candidateRun.id,
        handle,
        tiktokUserId: input.tiktokUserId,
        ...(resolvedAvatarUrl ? { avatarUrl: resolvedAvatarUrl } : {}),
        giftName: input.giftName,
        unitCoins: giftEvent.unitCoins,
        deltaCount: giftEvent.deltaCount,
        totalCoins,
        damageAmount: totalCoins,
        ...(shieldCapped ? { shieldCapped: true } : {}),
        phase: giftPhase,
        damageDealt: candidateRun.damageDealt,
        overtimeCoins: candidateRun.overtimeCoins,
        mvpHandle: candidateRun.mvpHandle,
        dethronedHandle,
        finalBlowHandle: candidateRun.finalBlowHandle,
      },
    });

    if (crackedNow) {
      this.emitOverlay({
        type: 'overtime_start',
        data: {
          vaultRunId: candidateRun.id,
          overtimeLeftSec: slot.overtimeLeftSec,
          finalBlowHandle: candidateRun.finalBlowHandle!,
          finalBlowGiftName: candidateRun.finalBlowGiftName!,
          overtimeCoins: candidateRun.overtimeCoins,
        },
      });
    }

    return {
      accepted: true,
      runId: candidateRun.id,
      phase: candidateRun.status,
      crackedNow,
    };
  }

  /**
   * Accumulate free viewer likes on the active slot and trigger a 6.0s Community
   * Frenzy whenever 1,000 likes are reached. When the active vault uses `likes_only`
   * damage mode (ranking-only warm-up), each like also deals 1 DMG without creating
   * synthetic coin/gift revenue rows.
   */
  ingestLikes(input: {
    handle: string;
    count: number;
    isSimulated: boolean;
    tiktokUserId?: string;
    avatarUrl?: string | null;
  }): void {
    const live = this.requireHydratedLiveSlot();
    if (input.isSimulated !== this.isSandboxMode()) {
      return;
    }
    if (!Number.isFinite(input.count) || input.count <= 0) {
      return;
    }

    const likeCount = Math.floor(input.count);
    if (likeCount <= 0) {
      return;
    }

    const slot = this.isSandboxMode() ? this.ensureSandboxSlot() : live;
    const nowMs = this.now();
    slot.likes += likeCount;

    let triggeredFrenzy = false;
    while (slot.likes >= LIKES_PER_FRENZY) {
      slot.likes -= LIKES_PER_FRENZY;
      slot.frenzyLeftSec = FRENZY_DURATION_SEC;
      slot.lastTickMs = Math.max(slot.lastTickMs, nowMs);
      triggeredFrenzy = true;
    }

    const likeHandle = input.handle.trim() || '@Tapper';
    const resolvedLikeAvatar = this.rememberAvatar(likeHandle, input.avatarUrl);
    this.emitOverlay({
      type: 'like_update',
      data: {
        likes: slot.likes,
        deltaLikes: likeCount,
        handle: likeHandle,
        ...(resolvedLikeAvatar ? { avatarUrl: resolvedLikeAvatar } : {}),
      },
    });
    if (triggeredFrenzy) {
      this.emitOverlay({
        type: 'frenzy_start',
        data: { durationSec: FRENZY_DURATION_SEC, likes: slot.likes },
      });
    }

    if (
      this.getDamageMode(slot.run) !== 'likes_only' ||
      (slot.run.status !== 'active' && slot.run.status !== 'overtime')
    ) {
      return;
    }

    const occurredAtIso = new Date(nowMs).toISOString();
    const handle = input.handle.trim() || '@Tapper';
    const tiktokUserId = input.tiktokUserId?.trim() || `like:${handle}`;
    const likePhase: 'active' | 'overtime' = slot.run.status === 'overtime' ? 'overtime' : 'active';
    const prevMvpHandle = slot.run.mvpHandle;

    const candidateRaiders = slot.raiders.map((r) => ({ ...r }));
    const existingRaider = candidateRaiders.find((r) => r.handle === handle);
    if (existingRaider) {
      existingRaider.tiktokUserId = tiktokUserId;
      existingRaider.dmg += likeCount;
      existingRaider.firstReachedAt = occurredAtIso;
      existingRaider.lastHitAt = occurredAtIso;
    } else {
      candidateRaiders.push({
        handle,
        tiktokUserId,
        dmg: likeCount,
        firstReachedAt: occurredAtIso,
        lastHitAt: occurredAtIso,
      });
    }
    candidateRaiders.sort(compareRaiders);
    const topRaider = candidateRaiders[0] ?? null;

    const candidateRun = cloneRun(slot.run);
    candidateRun.mvpHandle = topRaider?.handle ?? null;
    candidateRun.mvpUserId = topRaider?.tiktokUserId ?? null;
    candidateRun.mvpDamage = topRaider?.dmg ?? 0;

    let crackedNow = false;
    if (likePhase === 'active') {
      const nextDamage = candidateRun.damageDealt + likeCount;
      if (nextDamage >= candidateRun.targetHp) {
        candidateRun.damageDealt = candidateRun.targetHp;
        candidateRun.status = 'overtime';
        candidateRun.crackedAt = occurredAtIso;
        candidateRun.finalBlowHandle = handle;
        candidateRun.finalBlowUserId = tiktokUserId;
        candidateRun.finalBlowGiftName = 'Tap Likes';
        candidateRun.finalBlowCoins = 0;
        crackedNow = true;
      } else {
        candidateRun.damageDealt = nextDamage;
      }
    }

    this.repo.recordLikeDamageAtomically({
      run: candidateRun,
      raiderDelta: {
        handle,
        tiktokUserId,
        dmg: likeCount,
        hitAt: occurredAtIso,
      },
      enqueueSync: !slot.isSimulated,
    });

    slot.run = candidateRun;
    slot.raiders = candidateRaiders;
    if (likePhase === 'active') {
      slot.activePhaseHitHistory.push({
        handle,
        tiktokUserId,
        giftName: 'Tap Likes',
        totalCoins: 0,
      });
    }
    if (crackedNow) {
      slot.overtimeLeftSec = this.getOvertimeDurationSec(slot);
      slot.lastTickMs = nowMs;
    }

    const dethronedHandle =
      candidateRun.mvpHandle && prevMvpHandle && candidateRun.mvpHandle !== prevMvpHandle
        ? prevMvpHandle
        : null;

    this.emitOverlay({
      type: 'gift_hit',
      data: {
        vaultRunId: candidateRun.id,
        handle,
        tiktokUserId,
        ...(resolvedLikeAvatar ? { avatarUrl: resolvedLikeAvatar } : {}),
        giftName: 'Tap Likes',
        unitCoins: 0,
        deltaCount: likeCount,
        totalCoins: 0,
        damageAmount: likeCount,
        phase: likePhase,
        damageDealt: candidateRun.damageDealt,
        overtimeCoins: candidateRun.overtimeCoins,
        mvpHandle: candidateRun.mvpHandle,
        dethronedHandle,
        finalBlowHandle: candidateRun.finalBlowHandle,
      },
    });

    if (crackedNow) {
      this.emitOverlay({
        type: 'overtime_start',
        data: {
          vaultRunId: candidateRun.id,
          overtimeLeftSec: slot.overtimeLeftSec,
          finalBlowHandle: candidateRun.finalBlowHandle!,
          finalBlowGiftName: candidateRun.finalBlowGiftName!,
          overtimeCoins: candidateRun.overtimeCoins,
        },
      });
    }
  }

  /**
   * Record the latest live or simulated viewer count (`roomUser` event) for Smart Auto-Scale.
   */
  updateViewerCount(count: number, isSimulated: boolean): void {
    const live = this.requireHydratedLiveSlot();
    if (isSimulated !== this.isSandboxMode()) {
      return;
    }
    if (!Number.isFinite(count) || count < 0) {
      return;
    }
    const slot = this.isSandboxMode() ? this.ensureSandboxSlot() : live;
    const nextCount = Math.floor(count);
    const prevNextId = this.resolveEffectiveAutoNextTier(slot, this.now())?.id ?? null;
    slot.viewerCount = nextCount;
    const afterNextId = this.resolveEffectiveAutoNextTier(slot, this.now())?.id ?? null;
    if (afterNextId !== prevNextId) {
      this.emitOverlay({ type: 'snapshot', data: this.buildSnapshotForSlot(slot) });
    }
  }

  /**
   * Advance active-slot timers (`frenzyLeftSec`, `overtimeLeftSec`, `celebrateLeftSec`),
   * idle smart step-down on 0-damage vaults, and trigger phase transitions when timers expire.
   */
  tick(nowMs?: number): void {
    const slot = this.activeSlot();
    const effectiveNowMs = nowMs ?? this.now();
    const dtSec = Math.max(0, (effectiveNowMs - slot.lastTickMs) / 1000);
    slot.lastTickMs = effectiveNowMs;

    if (slot.frenzyLeftSec > 0) {
      slot.frenzyLeftSec = Math.max(0, slot.frenzyLeftSec - dtSec);
    }

    // Hybrid Smart Auto-Scale: safely step down an untouched 0-damage active vault if idle or viewers dropped
    // (never overrides a tier the host explicitly picked manually for the current round!)
    if (
      slot.tierScalingMode === 'smart' &&
      !slot.manualTierLocked &&
      slot.run.status === 'active' &&
      slot.run.damageDealt === 0 &&
      slot.run.overtimeCoins === 0 &&
      !slot.queuedTierId
    ) {
      const startMs = Date.parse(slot.run.startedAt);
      const idleElapsedSec = Number.isNaN(startMs) ? 0 : Math.max(0, (effectiveNowMs - startMs) / 1000);
      const idleThresholdSec = slot.isSimulated ? SIM_IDLE_STEPDOWN_SEC : LIVE_IDLE_STEPDOWN_SEC;
      const minViewers = this.getMinViewersForTier(slot.run.tierId);
      const viewerDroppedIdle =
        slot.viewerCount !== null &&
        slot.viewerCount < minViewers &&
        idleElapsedSec >= VIEWER_DROP_GRACE_SEC;

      if (idleElapsedSec >= idleThresholdSec || viewerDroppedIdle) {
        const lowerTier = this.getPreviousTier(slot.run.tierId, slot.scaleFloorTierId, slot);
        if (lowerTier) {
          const nowIso = new Date(effectiveNowMs).toISOString();
          slot.run = {
            ...cloneRun(slot.run),
            tierId: lowerTier.id,
            tierSnapshot: lowerTier,
            targetHp: lowerTier.targetHp,
            startedAt: nowIso,
          };
          this.repo.saveRun(slot.run, !slot.isSimulated);
          if (!slot.isSimulated) {
            this.settings = { ...this.settings, activeTierId: lowerTier.id, updatedAt: nowIso };
            this.repo.saveSettings(this.settings);
            this.emitSettingsChanged();
          }
          this.emitOverlay({
            type: 'vault_reset',
            data: { snapshot: this.buildSnapshotForSlot(slot) },
          });
        }
      }
    }

    if (slot.run.status === 'overtime') {
      if (slot.run.crackedAt) {
        const elapsedSec = Math.max(0, (effectiveNowMs - Date.parse(slot.run.crackedAt)) / 1000);
        slot.overtimeLeftSec = Math.max(0, this.getOvertimeDurationSec(slot) - elapsedSec);
      } else {
        slot.overtimeLeftSec = Math.max(0, slot.overtimeLeftSec - dtSec);
      }
      if (slot.overtimeLeftSec <= 0) {
        this.finalizeSlotVault(slot, effectiveNowMs);
      }
    } else if (slot.run.status === 'celebrate') {
      if (slot.run.finalizedAt) {
        const elapsedSec = Math.max(0, (effectiveNowMs - Date.parse(slot.run.finalizedAt)) / 1000);
        slot.celebrateLeftSec = Math.max(0, this.settings.celebrateDurationSec - elapsedSec);
      } else {
        slot.celebrateLeftSec = Math.max(0, slot.celebrateLeftSec - dtSec);
      }
      if (slot.celebrateLeftSec <= 0) {
        this.completeCelebrate(slot, effectiveNowMs);
      }
    }
  }

  /**
   * Execute a remote or local `AdminCommand` deterministically.
   */
  applyAdminCommand(cmd: AdminCommand): void {
    const slot = this.activeSlot();
    const nowMs = this.now();
    const nowIso = new Date(nowMs).toISOString();

    switch (cmd.commandType) {
      case 'swap_skin': {
        const skin = cmd.payload.skin as SkinKey;
        if (!VALID_SKINS.has(skin)) {
          throw new Error(`Invalid skin: ${String(cmd.payload.skin)}`);
        }
        this.settings = { ...this.settings, activeSkin: skin, updatedAt: nowIso };
        this.repo.saveSettings(this.settings);
        this.emitOverlay({ type: 'skin_changed', data: { skin } });
        this.emitSettingsChanged();
        return;
      }

      case 'queue_tier': {
        let updatedOption = false;
        if (typeof cmd.payload.scalingMode === 'string') {
          const requestedMode = cmd.payload.scalingMode as TierScalingMode;
          if (!VALID_SCALING_MODES.has(requestedMode)) {
            throw new Error(`Invalid scalingMode: ${String(cmd.payload.scalingMode)}`);
          }
          slot.tierScalingMode = requestedMode;
          if (requestedMode === 'smart') {
            slot.manualTierLocked = false;
          }
          updatedOption = true;
        } else if (typeof cmd.payload.autoEscalate === 'boolean') {
          slot.tierScalingMode = cmd.payload.autoEscalate ? 'ladder' : 'manual';
          updatedOption = true;
        }
        if (typeof cmd.payload.scaleFloorTierId === 'string' && cmd.payload.scaleFloorTierId in this.tiers) {
          slot.scaleFloorTierId = cmd.payload.scaleFloorTierId;
          updatedOption = true;
        }
        if (typeof cmd.payload.oneShotShield === 'boolean') {
          slot.oneShotShield = cmd.payload.oneShotShield;
          updatedOption = true;
        }
        if (typeof cmd.payload.safeArcadeMode === 'boolean') {
          this.safeArcadeMode = cmd.payload.safeArcadeMode;
          updatedOption = true;
        }
        if (typeof cmd.payload.showAvatars === 'boolean') {
          this.showAvatars = cmd.payload.showAvatars;
          updatedOption = true;
        }
        if (updatedOption && cmd.payload.tierId === undefined) {
          this.emitOverlay({ type: 'snapshot', data: this.buildSnapshotForSlot(slot) });
          return;
        }
        if (cmd.payload.tierId === null || cmd.payload.tierId === '') {
          slot.queuedTierId = null;
          this.emitOverlay({ type: 'snapshot', data: this.buildSnapshotForSlot(slot) });
          return;
        }
        const tier = this.requireTier(cmd.payload.tierId, slot);
        if (!slot.isSimulated) {
          this.settings = { ...this.settings, activeTierId: tier.id, updatedAt: nowIso };
          this.repo.saveSettings(this.settings);
          this.emitSettingsChanged();
        }

        if (
          slot.run.status === 'active' &&
          slot.run.damageDealt === 0 &&
          slot.run.overtimeCoins === 0
        ) {
          slot.run = {
            ...slot.run,
            tierId: tier.id,
            tierSnapshot: tier,
            targetHp: tier.targetHp,
            startedAt: nowIso,
          };
          slot.queuedTierId = null;
          slot.manualTierLocked = true;
          this.repo.saveRun(slot.run, !slot.isSimulated);
        } else {
          slot.queuedTierId = tier.id;
        }
        this.emitOverlay({ type: 'snapshot', data: this.buildSnapshotForSlot(slot) });
        return;
      }

      case 'reset_vault': {
        this.handleResetVault(slot, nowMs);
        return;
      }

      case 'start_next_vault': {
        if (typeof cmd.payload.tierId === 'string' && cmd.payload.tierId.length > 0) {
          const tier = this.requireTier(cmd.payload.tierId, slot);
          slot.queuedTierId = tier.id;
          if (!slot.isSimulated) {
            this.settings = { ...this.settings, activeTierId: tier.id, updatedAt: nowIso };
            this.repo.saveSettings(this.settings);
          }
        }
        this.handleStartNextVault(slot, nowMs);
        return;
      }

      case 'broadcast_verified_drop': {
        const handle = cmd.payload.handle;
        const prize = cmd.payload.prize;
        if (typeof handle !== 'string' || !handle.trim() || typeof prize !== 'string' || !prize.trim()) {
          throw new Error('broadcast_verified_drop requires non-empty handle and prize');
        }
        const entry = { handle: handle.trim(), prize: prize.trim() };
        this.prependTicker(slot, entry);
        if (this.liveSlot && slot !== this.liveSlot) {
          this.prependTicker(this.liveSlot, entry);
        }
        this.emitOverlay({ type: 'verified_drop', data: entry });
        return;
      }

      case 'switch_adapter': {
        this.setAdapterMode(cmd.payload.mode as AdapterMode);
        return;
      }

      case 'simulate_gift': {
        if (!this.isSandboxMode()) {
          throw new Error('simulate_gift is rejected while live adapter mode is active');
        }
        const handle = cmd.payload.handle;
        const giftName = cmd.payload.giftName;
        const rawUnitCoins = cmd.payload.unitCoins ?? cmd.payload.coins;
        const rawDelta = cmd.payload.deltaCount ?? cmd.payload.count ?? 1;
        if (
          typeof handle !== 'string' ||
          !handle.trim() ||
          typeof giftName !== 'string' ||
          !giftName.trim() ||
          typeof rawUnitCoins !== 'number' ||
          rawUnitCoins <= 0
        ) {
          throw new Error('simulate_gift requires handle, giftName, and positive unitCoins');
        }
        const tiktokUserId =
          typeof cmd.payload.tiktokUserId === 'string' && cmd.payload.tiktokUserId.trim()
            ? cmd.payload.tiktokUserId.trim()
            : `sim:${handle.trim()}`;
        const giftId = typeof cmd.payload.giftId === 'number' ? cmd.payload.giftId : 0;
        const idempotencyKey =
          typeof cmd.payload.idempotencyKey === 'string' && cmd.payload.idempotencyKey.trim()
            ? cmd.payload.idempotencyKey.trim()
            : `sim:${crypto.randomUUID()}`;

        this.ingestGift({
          tiktokUserId,
          handle: handle.trim(),
          giftId,
          giftName: giftName.trim(),
          unitCoins: rawUnitCoins,
          deltaCount: typeof rawDelta === 'number' ? rawDelta : 1,
          idempotencyKey,
          source: 'simulator',
          isSimulated: true,
          occurredAt: new Date(nowMs),
        });
        return;
      }

      case 'sim_control': {
        if (!this.isSandboxMode()) {
          throw new Error('sim_control is rejected while live adapter mode is active');
        }
        const action = cmd.payload.action;
        if (typeof action !== 'string' || !action.trim()) {
          throw new Error('sim_control requires a non-empty action');
        }
        return;
      }

      case 'set_run_mode': {
        const requested = cmd.payload.mode as 'beta' | 'real';
        if (!VALID_LIVE_RUN_MODES.has(requested)) {
          throw new Error(`Invalid run mode: ${String(cmd.payload.mode)} (expected 'beta' or 'real')`);
        }
        this.applyLiveRunModeChange(requested, nowMs, true);
        return;
      }

      case 'cohost_control': {
        if (typeof cmd.payload.enabled === 'boolean') {
          this.cohostEnabled = cmd.payload.enabled;
        }
        return;
      }
    }
  }

  private applyLiveRunModeChange(
    nextMode: 'beta' | 'real',
    nowMs: number,
    emitSettingsEvent: boolean,
  ): void {
    const nowIso = new Date(nowMs).toISOString();
    let nextActiveTierId = this.settings.activeTierId;
    if (nextMode === 'beta' && !BETA_ALLOWED_SET.has(nextActiveTierId)) {
      nextActiveTierId = this.tiers.galaxy
        ? 'galaxy'
        : (this.getOrderedActiveTiers()[0]?.id ?? nextActiveTierId);
    }

    this.settings = {
      ...this.settings,
      runMode: nextMode,
      activeTierId: nextActiveTierId,
      updatedAt: nowIso,
    };
    this.repo.saveSettings(this.settings);
    if (emitSettingsEvent) {
      this.emitSettingsChanged();
    }

    if (this.liveSlot) {
      if (
        nextMode === 'beta' &&
        this.liveSlot.queuedTierId &&
        !BETA_ALLOWED_SET.has(this.liveSlot.queuedTierId)
      ) {
        this.liveSlot.queuedTierId = null;
      }

      // Safely update untouched 0-damage live run in place; never rewrite in-progress real runs
      if (
        this.liveSlot.run.status === 'active' &&
        this.liveSlot.run.damageDealt === 0 &&
        this.liveSlot.run.overtimeCoins === 0
      ) {
        const tier = this.resolveTierOrDefault(this.liveSlot.run.tierId, false);
        const numMatch = /(\d+)$/.exec(this.liveSlot.run.vaultCode);
        const vaultNum = numMatch ? Number.parseInt(numMatch[1], 10) : 1;
        this.liveSlot.run = {
          ...cloneRun(this.liveSlot.run),
          vaultCode: formatVaultCode(vaultNum, nextMode),
          runMode: nextMode,
          tierId: tier.id,
          tierSnapshot: tier,
          targetHp: tier.targetHp,
        };
        this.repo.saveRun(this.liveSlot.run, true);
      }

      if (!this.isSandboxMode()) {
        this.emitOverlay({ type: 'snapshot', data: this.buildSnapshotForSlot(this.liveSlot) });
      }
    }
  }

  /**
   * Return a clean OBS overlay snapshot with zero accounting, tax, or credential fields.
   */
  getOverlaySnapshot(): OverlaySnapshot {
    return this.buildSnapshotForSlot(this.activeSlot());
  }

  private buildSnapshotForSlot(slot: SlotState): OverlaySnapshot {
    const { run } = slot;
    const autoNext = this.resolveEffectiveAutoNextTier(slot, this.now());
    return {
      vaultRunId: run.id,
      vaultCode: run.vaultCode,
      tierId: run.tierId,
      tierName: run.tierSnapshot.name,
      damageMode: this.getDamageMode(run),
      prizeName: run.tierSnapshot.prizeName,
      mvpCoins: run.tierSnapshot.mvpCoins,
      finalName: run.tierSnapshot.finalName,
      finalCoins: run.tierSnapshot.finalCoins,
      skin: this.settings.activeSkin,
      phase: run.status,
      isSimulated: slot.isSimulated,
      runMode: this.getSlotRunMode(slot),
      targetHp: run.targetHp,
      damageDealt: run.damageDealt,
      overtimeCoins: run.overtimeCoins,
      overtimeLeftSec: slot.overtimeLeftSec,
      celebrateLeftSec: slot.celebrateLeftSec,
      likes: slot.likes,
      frenzyLeftSec: slot.frenzyLeftSec,
      mvpHandle: run.mvpHandle,
      finalBlowHandle: run.finalBlowHandle,
      finalBlowGiftName: run.finalBlowGiftName,
      raiders: slot.raiders.map((r) => {
        const av = this.avatarByHandle.get(r.handle.trim().toLowerCase());
        return av ? { ...r, avatarUrl: av } : { ...r };
      }),
      verifiedTicker: slot.verifiedTicker.map((item) => ({ ...item })),
      queuedTierId: autoNext?.id ?? null,
      queuedTierName: autoNext?.name ?? null,
      tierScalingMode: slot.tierScalingMode,
      viewerCount: slot.viewerCount,
      oneShotShield: slot.oneShotShield,
      safeArcadeMode: this.safeArcadeMode,
      showAvatars: this.showAvatars,
      cohostEnabled: this.cohostEnabled,
      pausedForManualStart: slot.pausedForManualStart,
    };
  }

  /**
   * Return a copy of the active `VaultRun` for the requested slot (or current active slot).
   */
  getActiveRun(isSimulated?: boolean): VaultRun {
    if (isSimulated === undefined) {
      return cloneRun(this.activeSlot().run);
    }
    const slot = isSimulated ? this.ensureSandboxSlot() : this.requireHydratedLiveSlot();
    return cloneRun(slot.run);
  }

  /**
   * Return a copy of the current `AdminSettings`.
   */
  getSettings(): AdminSettings {
    return { ...this.settings };
  }

  /**
   * Merge and persist updated `AdminSettings` (e.g. synced from Supabase `admin_settings`),
   * preserving a valid `activeTierId` in `this.tiers` and emitting `skin_changed` when `activeSkin` changes.
   */
  updateSettings(next: AdminSettings): void {
    const prevSkin = this.settings.activeSkin;
    const prevRunMode = this.getLiveRunMode();
    const validSkin = VALID_SKINS.has(next.activeSkin)
      ? next.activeSkin
      : this.settings.activeSkin;
    const validRunMode: 'beta' | 'real' =
      next.runMode === 'beta' || next.runMode === 'real' ? next.runMode : prevRunMode;
    const validTierId =
      typeof next.activeTierId === 'string' && next.activeTierId in this.tiers
        ? next.activeTierId
        : this.settings.activeTierId in this.tiers
          ? this.settings.activeTierId
          : (Object.keys(this.tiers)[0] ?? this.settings.activeTierId);

    this.settings = {
      ...this.settings,
      ...next,
      id: 1,
      activeSkin: validSkin,
      activeTierId: validTierId,
      ...(next.runMode !== undefined || this.settings.runMode !== undefined
        ? { runMode: validRunMode }
        : {}),
      updatedAt: next.updatedAt ?? new Date(this.now()).toISOString(),
    };
    this.repo.saveSettings(this.settings);

    if (validRunMode !== prevRunMode) {
      this.applyLiveRunModeChange(validRunMode, this.now(), false);
    }

    if (this.settings.activeSkin !== prevSkin) {
      this.emitOverlay({
        type: 'skin_changed',
        data: { skin: this.settings.activeSkin },
      });
    }
  }

  private prependTicker(slot: SlotState, entry: { handle: string; prize: string }): void {
    slot.verifiedTicker.unshift(entry);
    if (slot.verifiedTicker.length > MAX_VERIFIED_TICKER) {
      slot.verifiedTicker.length = MAX_VERIFIED_TICKER;
    }
  }

  private resolveFallbackActiveHitter(
    slot: SlotState,
    mvp: RaiderRecord,
  ): { handle: string; tiktokUserId: string; giftName: string | null; totalCoins: number | null } | null {
    for (let i = slot.activePhaseHitHistory.length - 1; i >= 0; i -= 1) {
      const hit = slot.activePhaseHitHistory[i];
      if (!isSameRaider(hit, { handle: mvp.handle, tiktokUserId: mvp.tiktokUserId })) {
        return hit;
      }
    }

    // Post-crash durable lookup across active-phase gift_events (even if hitter also gifted in overtime)
    const persisted = this.repo.getLastActivePhaseGiftExcluding(slot.run.id, mvp.handle);
    if (persisted) {
      return persisted;
    }

    // Defensive fallback if raiders exist without corresponding gift_events rows
    const crackedMs = slot.run.crackedAt ? Date.parse(slot.run.crackedAt) : Number.POSITIVE_INFINITY;
    const activeCandidates = slot.raiders
      .filter((r) => !isSameRaider(r, { handle: mvp.handle, tiktokUserId: mvp.tiktokUserId }))
      .filter((r) => Date.parse(r.lastHitAt) <= crackedMs)
      .sort((a, b) => Date.parse(b.lastHitAt) - Date.parse(a.lastHitAt));

    const chosen = activeCandidates[0];
    if (!chosen) {
      return null;
    }
    return {
      handle: chosen.handle,
      tiktokUserId: chosen.tiktokUserId,
      giftName: slot.run.finalBlowGiftName ?? null,
      totalCoins: slot.run.finalBlowCoins ?? null,
    };
  }

  private finalizeSlotVault(slot: SlotState, nowMs: number): void {
    const nowIso = new Date(nowMs).toISOString();
    const sortedRaiders = [...slot.raiders].sort(compareRaiders);
    slot.raiders = sortedRaiders;
    const mvp = sortedRaiders[0] ?? null;

    let finalBlowHandle = slot.run.finalBlowHandle ?? mvp?.handle ?? null;
    let finalBlowUserId = slot.run.finalBlowUserId ?? mvp?.tiktokUserId ?? null;
    let finalBlowGiftName = slot.run.finalBlowGiftName ?? null;
    let finalBlowCoins = slot.run.finalBlowCoins ?? null;

    if (
      !this.settings.allowSameUserDoubleWin &&
      mvp &&
      finalBlowHandle &&
      isSameRaider(mvp, { handle: finalBlowHandle, tiktokUserId: finalBlowUserId })
    ) {
      const fallback = this.resolveFallbackActiveHitter(slot, mvp);
      if (fallback) {
        finalBlowHandle = fallback.handle;
        finalBlowUserId = fallback.tiktokUserId;
        finalBlowGiftName = fallback.giftName;
        finalBlowCoins = fallback.totalCoins;
      }
    }

    const finalizedRun: VaultRun = {
      ...cloneRun(slot.run),
      status: 'celebrate',
      mvpHandle: mvp?.handle ?? null,
      mvpUserId: mvp?.tiktokUserId ?? null,
      mvpDamage: mvp?.dmg ?? 0,
      finalBlowHandle,
      finalBlowUserId,
      finalBlowGiftName,
      finalBlowCoins,
      fxNzdPerUsdSnapshot: this.settings.nzdPerUsd,
      exchangeYieldSnapshot: this.settings.exchangeYieldRate,
      taxRateSnapshot: computeTaxRate(this.settings),
      finalizedAt: nowIso,
    };

    const payouts: WinnerPayout[] = [];
    if (!slot.isSimulated && mvp) {
      const tier = finalizedRun.tierSnapshot;
      if (tier.mvpCoins > 0) {
        const mvpSwap = computePayoutSwapCost(tier.mvpCoins, this.settings);
        payouts.push({
          id: crypto.randomUUID(),
          vaultRunId: finalizedRun.id,
          role: 'mvp',
          winnerHandle: mvp.handle,
          winnerTiktokId: mvp.tiktokUserId,
          prizeGiftName: tier.prizeName,
          prizeCoins: tier.mvpCoins,
          status: 'pending',
          estSwapUsd: mvpSwap.estSwapUsd,
          estSwapNzd: mvpSwap.estSwapNzd,
          actualSwapUsd: null,
          actualSwapNzd: null,
          proofNote: null,
          createdAt: nowIso,
          giftedAt: null,
          verifiedAt: null,
          updatedBy: null,
        });
      }

      if (finalBlowHandle && tier.finalCoins > 0) {
        const finalSwap = computePayoutSwapCost(tier.finalCoins, this.settings);
        payouts.push({
          id: crypto.randomUUID(),
          vaultRunId: finalizedRun.id,
          role: 'final_blow',
          winnerHandle: finalBlowHandle,
          winnerTiktokId: finalBlowUserId,
          prizeGiftName: tier.finalName,
          prizeCoins: tier.finalCoins,
          status: 'pending',
          estSwapUsd: finalSwap.estSwapUsd,
          estSwapNzd: finalSwap.estSwapNzd,
          actualSwapUsd: null,
          actualSwapNzd: null,
          proofNote: null,
          createdAt: nowIso,
          giftedAt: null,
          verifiedAt: null,
          updatedBy: null,
        });
      }
    }

    this.repo.finalizeVaultAtomically({
      run: finalizedRun,
      payouts,
      enqueueSync: !slot.isSimulated,
    });

    slot.run = finalizedRun;
    slot.overtimeLeftSec = 0;
    slot.celebrateLeftSec = this.settings.celebrateDurationSec;
    slot.lastTickMs = nowMs;

    let verifiedDrop: { handle: string; prize: string } | undefined;
    if (mvp && finalizedRun.tierSnapshot.mvpCoins > 0) {
      verifiedDrop = {
        handle: mvp.handle,
        prize: `${finalizedRun.tierSnapshot.prizeName} (${finalizedRun.tierSnapshot.mvpCoins.toLocaleString()})`,
      };
      this.prependTicker(slot, verifiedDrop);
    }

    this.emitOverlay({
      type: 'vault_finalized',
      data: {
        vaultRunId: finalizedRun.id,
        vaultCode: finalizedRun.vaultCode,
        mvpHandle: finalizedRun.mvpHandle,
        finalBlowHandle: finalizedRun.finalBlowHandle,
        celebrateLeftSec: slot.celebrateLeftSec,
        ...(verifiedDrop ? { verifiedDrop } : {}),
      },
    });
  }

  private completeCelebrate(slot: SlotState, nowMs: number): void {
    const completedRun: VaultRun = {
      ...cloneRun(slot.run),
      status: 'completed',
    };
    this.repo.saveRun(completedRun, !slot.isSimulated);
    slot.run = completedRun;
    slot.celebrateLeftSec = 0;

    if (this.settings.autoRolloverNextVault) {
      this.spawnNextVault(slot, nowMs);
    } else {
      slot.pausedForManualStart = true;
      this.emitOverlay({ type: 'snapshot', data: this.buildSnapshotForSlot(slot) });
    }
  }

  private spawnNextVault(slot: SlotState, nowMs: number): void {
    const prevTierId = this.settings.activeTierId;
    const hadQueuedTier = slot.queuedTierId !== null;
    const autoNext = !hadQueuedTier ? this.resolveEffectiveAutoNextTier(slot, nowMs) : null;
    const defaultTierId = slot.isSimulated ? slot.run.tierId : this.settings.activeTierId;
    const nextTierId = slot.queuedTierId ?? autoNext?.id ?? defaultTierId;
    const tier = this.resolveTierOrDefault(nextTierId, slot.isSimulated);
    const freshRun = this.buildFreshRun(tier, slot.isSimulated, nowMs);
    this.repo.saveRun(freshRun, !slot.isSimulated);

    slot.run = freshRun;
    slot.raiders = [];
    slot.overtimeLeftSec = 0;
    slot.celebrateLeftSec = 0;
    slot.frenzyLeftSec = 0;
    slot.queuedTierId = null;
    slot.manualTierLocked = hadQueuedTier;
    slot.pausedForManualStart = false;
    slot.activePhaseHitHistory = [];
    slot.lastTickMs = nowMs;

    if (!slot.isSimulated && (hadQueuedTier || tier.id !== prevTierId)) {
      if (this.settings.activeTierId !== tier.id) {
        this.settings = {
          ...this.settings,
          activeTierId: tier.id,
          updatedAt: new Date(nowMs).toISOString(),
        };
        this.repo.saveSettings(this.settings);
      }
      this.emitSettingsChanged();
    }

    this.emitOverlay({
      type: 'vault_reset',
      data: { snapshot: this.buildSnapshotForSlot(slot) },
    });
  }

  private handleResetVault(slot: SlotState, nowMs: number): void {
    const hasProgress = slot.run.damageDealt > 0 || slot.run.overtimeCoins > 0;
    const nowIso = new Date(nowMs).toISOString();

    if (slot.run.status === 'celebrate') {
      const completedRun: VaultRun = {
        ...cloneRun(slot.run),
        status: 'completed',
      };
      this.repo.saveRun(completedRun, !slot.isSimulated);
      slot.likes = 0;
      this.spawnNextVault(slot, nowMs);
      return;
    }

    if (slot.run.status === 'completed') {
      slot.likes = 0;
      this.spawnNextVault(slot, nowMs);
      return;
    }

    if (!slot.isSimulated && hasProgress) {
      const archivedRun: VaultRun = {
        ...cloneRun(slot.run),
        status: 'archived',
        archivedAt: nowIso,
        fxNzdPerUsdSnapshot: this.settings.nzdPerUsd,
        exchangeYieldSnapshot: this.settings.exchangeYieldRate,
        taxRateSnapshot: computeTaxRate(this.settings),
      };
      this.repo.saveRun(archivedRun, true);
      this.spawnNextVault(slot, nowMs);
      return;
    }

    if (!slot.isSimulated && slot.run.status === 'active') {
      // Zero-coin active live run: replace cleanly in-place so VD-### does not advance unnecessarily
      const prevTierId = this.settings.activeTierId;
      const hadQueuedTier = slot.queuedTierId !== null;
      const tier = this.resolveTierOrDefault(slot.queuedTierId ?? this.settings.activeTierId);
      const resetRun = {
        ...cloneRun(slot.run),
        tierId: tier.id,
        tierSnapshot: tier,
        targetHp: tier.targetHp,
        fxNzdPerUsdSnapshot: this.settings.nzdPerUsd,
        exchangeYieldSnapshot: this.settings.exchangeYieldRate,
        taxRateSnapshot: computeTaxRate(this.settings),
        startedAt: nowIso,
      };
      this.repo.saveRun(resetRun, true);
      slot.run = resetRun;
      slot.raiders = [];
      slot.likes = 0;
      slot.frenzyLeftSec = 0;
      slot.overtimeLeftSec = 0;
      slot.celebrateLeftSec = 0;
      slot.queuedTierId = null;
      slot.pausedForManualStart = false;
      slot.activePhaseHitHistory = [];
      slot.lastTickMs = nowMs;
      if (hadQueuedTier || tier.id !== prevTierId) {
        if (this.settings.activeTierId !== tier.id) {
          this.settings = { ...this.settings, activeTierId: tier.id, updatedAt: nowIso };
          this.repo.saveSettings(this.settings);
        }
        this.emitSettingsChanged();
      }
      this.emitOverlay({
        type: 'vault_reset',
        data: { snapshot: this.buildSnapshotForSlot(slot) },
      });
      return;
    }

    // Simulated run (active or overtime): archive locally without outbox sync
    const archivedSim: VaultRun = {
      ...cloneRun(slot.run),
      status: 'archived',
      archivedAt: nowIso,
    };
    this.repo.saveRun(archivedSim, false);
    slot.likes = 0;
    this.spawnNextVault(slot, nowMs);
  }

  private handleStartNextVault(slot: SlotState, nowMs: number): void {
    const nowIso = new Date(nowMs).toISOString();
    if (slot.run.status === 'celebrate') {
      const completedRun: VaultRun = {
        ...cloneRun(slot.run),
        status: 'completed',
      };
      this.repo.saveRun(completedRun, !slot.isSimulated);
    } else if (slot.run.status === 'active' || slot.run.status === 'overtime') {
      const archivedRun: VaultRun = {
        ...cloneRun(slot.run),
        status: 'archived',
        archivedAt: nowIso,
        fxNzdPerUsdSnapshot: this.settings.nzdPerUsd,
        exchangeYieldSnapshot: this.settings.exchangeYieldRate,
        taxRateSnapshot: computeTaxRate(this.settings),
      };
      this.repo.saveRun(archivedRun, !slot.isSimulated);
    }
    this.spawnNextVault(slot, nowMs);
  }
}
