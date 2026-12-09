export type SkinKey = 'christmas' | 'newyear' | 'cyber';

export type ChatEffectKind = 'pet' | 'confetti' | 'zap' | 'dance' | 'bubbles';

export type ExchangeYieldMode = 'inapp' | 'cashout_gst';

export type AdapterMode = 'tiktok_connector' | 'tikfinity' | 'simulator';

export type HeartbeatTikTokStatus =
  | 'connected'
  | 'connecting'
  | 'reconnecting'
  | 'disconnected'
  | 'simulator';

export type VaultPhase =
  | 'active'
  | 'overtime'
  | 'celebrate'
  | 'completed'
  | 'archived';

export type PayoutRole = 'mvp' | 'final_blow' | 'network_bonus';

export type PayoutStatus = 'pending' | 'gifted' | 'verified' | 'void';

export type DamageMode = 'all_gifts' | 'likes_only' | 'one_coin_only';

export type TierScalingMode = 'manual' | 'ladder' | 'smart';

export type RunMode = 'sandbox' | 'beta' | 'real';

export type ExpenseCategory =
  | 'ai_api'
  | 'software_saas'
  | 'hardware_gear'
  | 'internet_power'
  | 'music_assets'
  | 'other';

export type ExpenseCurrency = 'NZD' | 'USD';

export interface OperatingExpense {
  id: string;
  /** NZ business / invoice date (`YYYY-MM-DD`). */
  incurredOn: string;
  category: ExpenseCategory;
  vendor: string;
  description: string;
  currency: ExpenseCurrency;
  originalAmount: number;
  fxNzdPerUsd: number;
  amountNzd: number;
  /** Deductible business-use percentage (1 to 100). */
  businessUsePct: number;
  deductibleNzd: number;
  gstIncluded: boolean;
  invoiceRef?: string | null;
  notes?: string | null;
  createdBy?: string | null;
  createdAt: string;
}

export type AdminCommandType =
  | 'swap_skin'
  | 'queue_tier'
  | 'reset_vault'
  | 'start_next_vault'
  | 'broadcast_verified_drop'
  | 'switch_adapter'
  | 'simulate_gift'
  | 'sim_control'
  | 'set_run_mode'
  | 'cohost_control';

export interface VaultTier {
  id: string;
  sortOrder: number;
  name: string;
  prizeName: string;
  mvpCoins: number;
  finalName: string;
  finalCoins: number;
  netCoins: number;
  targetHp: number;
  damageMode?: DamageMode;
  isActive: boolean;
  updatedAt?: string;
}

export interface AdminSettings {
  id: number;
  nzdPerUsd: number;
  exchangeYieldMode: ExchangeYieldMode;
  exchangeYieldRate: number;
  nzMarginalTaxRate: number;
  nzAccLevyRate: number;
  activeSkin: SkinKey;
  activeTierId: string;
  overtimeDurationSec: number;
  celebrateDurationSec: number;
  autoRolloverNextVault: boolean;
  allowSameUserDoubleWin: boolean;
  runMode?: 'beta' | 'real';
  updatedAt?: string;
}

export interface VaultRun {
  id: string;
  vaultCode: string;
  tierId: string;
  tierSnapshot: VaultTier;
  status: VaultPhase;
  isSimulated: boolean;
  runMode?: RunMode;
  targetHp: number;
  damageDealt: number;
  overtimeCoins: number;
  mvpHandle: string | null;
  mvpUserId: string | null;
  mvpDamage: number;
  finalBlowHandle: string | null;
  finalBlowUserId: string | null;
  finalBlowGiftName: string | null;
  finalBlowCoins: number | null;
  fxNzdPerUsdSnapshot: number;
  exchangeYieldSnapshot: number;
  taxRateSnapshot: number;
  startedAt: string;
  crackedAt?: string | null;
  finalizedAt?: string | null;
  archivedAt?: string | null;
}

export interface GiftEvent {
  id: string;
  idempotencyKey: string;
  vaultRunId: string;
  tiktokUserId: string;
  handle: string;
  giftId: number;
  giftName: string;
  deltaCount: number;
  unitCoins: number;
  totalCoins: number;
  phase: 'active' | 'overtime';
  isSimulated: boolean;
  source: AdapterMode;
  fxNzdPerUsdSnapshot: number;
  occurredAt: string;
  syncedAt?: string | null;
}

export interface WinnerPayout {
  id: string;
  vaultRunId: string;
  role: PayoutRole;
  winnerHandle: string;
  winnerTiktokId: string | null;
  prizeGiftName: string;
  prizeCoins: number;
  status: PayoutStatus;
  estSwapUsd: number;
  estSwapNzd: number;
  actualSwapUsd?: number | null;
  actualSwapNzd?: number | null;
  proofNote?: string | null;
  createdAt: string;
  giftedAt?: string | null;
  verifiedAt?: string | null;
  updatedBy?: string | null;
}

export interface AdminCommand {
  id: string;
  commandType: AdminCommandType;
  payload: Record<string, unknown>;
  status: 'pending' | 'applied' | 'failed';
  errorMessage?: string | null;
  createdAt: string;
  appliedAt?: string | null;
}

export interface EngineHeartbeat {
  engineId: string;
  tiktokStatus: HeartbeatTikTokStatus;
  tiktokUsername: string | null;
  adapterMode: AdapterMode;
  activeVaultRunId: string | null;
  unsyncedOutboxCount: number;
  eventsLastMin: number;
  reconnectCount: number;
  lastGiftAt: string | null;
  localUptimeSec: number;
  appVersion: string;
  updatedAt: string;
}

export interface EngineAlert {
  id: string;
  severity: 'info' | 'warn' | 'error';
  category: 'tiktok' | 'supabase' | 'game' | 'accounting';
  message: string;
  context?: Record<string, unknown> | null;
  acknowledged: boolean;
  createdAt: string;
}

export interface OverlayRaider {
  handle: string;
  tiktokUserId: string;
  dmg: number;
  firstReachedAt: string;
  lastHitAt: string;
  avatarUrl?: string | null;
}

export interface OverlaySnapshot {
  vaultRunId: string;
  vaultCode: string;
  tierId: string;
  tierName: string;
  damageMode?: DamageMode;
  prizeName: string;
  mvpCoins: number;
  finalName: string;
  finalCoins: number;
  skin: SkinKey;
  phase: VaultPhase;
  isSimulated: boolean;
  runMode?: RunMode;
  targetHp: number;
  damageDealt: number;
  overtimeCoins: number;
  overtimeLeftSec: number;
  celebrateLeftSec: number;
  likes: number;
  frenzyLeftSec: number;
  mvpHandle: string | null;
  finalBlowHandle: string | null;
  finalBlowGiftName: string | null;
  raiders: OverlayRaider[];
  verifiedTicker: Array<{ handle: string; prize: string }>;
  queuedTierId: string | null;
  queuedTierName?: string | null;
  tierScalingMode?: TierScalingMode;
  viewerCount?: number | null;
  oneShotShield?: boolean;
  safeArcadeMode?: boolean;
  showAvatars?: boolean;
  cohostEnabled?: boolean;
  pausedForManualStart: boolean;
}

export type OverlayDeltaEvent =
  | { type: 'snapshot'; data: OverlaySnapshot }
  | {
      type: 'gift_hit';
      data: {
        vaultRunId: string;
        handle: string;
        tiktokUserId: string;
        avatarUrl?: string | null;
        giftName: string;
        unitCoins: number;
        deltaCount: number;
        totalCoins: number;
        damageAmount?: number;
        shieldCapped?: boolean;
        phase: 'active' | 'overtime';
        damageDealt: number;
        overtimeCoins: number;
        mvpHandle: string | null;
        dethronedHandle: string | null;
        finalBlowHandle: string | null;
      };
    }
  | {
      type: 'vip_support';
      data: {
        handle: string;
        giftName: string;
        totalCoins: number;
        damageMode: DamageMode;
      };
    }
  | {
      type: 'like_update';
      data: {
        likes: number;
        totalLikes?: number;
        deltaLikes?: number;
        handle?: string;
        avatarUrl?: string | null;
      };
    }
  | { type: 'frenzy_start'; data: { durationSec: number; likes: number } }
  | {
      type: 'overtime_start';
      data: {
        vaultRunId: string;
        overtimeLeftSec: number;
        finalBlowHandle: string;
        finalBlowGiftName: string;
        overtimeCoins: number;
      };
    }
  | {
      type: 'vault_finalized';
      data: {
        vaultRunId: string;
        vaultCode: string;
        mvpHandle: string | null;
        finalBlowHandle: string | null;
        celebrateLeftSec: number;
        verifiedDrop?: { handle: string; prize: string };
      };
    }
  | { type: 'skin_changed'; data: { skin: SkinKey } }
  | { type: 'verified_drop'; data: { handle: string; prize: string } }
  | { type: 'vault_reset'; data: { snapshot: OverlaySnapshot } }
  | {
      type: 'cohost_speak';
      data: {
        id: string;
        text: string;
        mood: 'happy' | 'hype' | 'shock' | 'celebrate';
        audioUrl: string | null;
        durationSec: number;
      };
    }
  | {
      type: 'cohost_state';
      data: {
        enabled: boolean;
      };
    }
  | {
      type: 'chat_effect';
      data: {
        effect: ChatEffectKind;
        handle: string;
        triggeredAt: string;
      };
    }
  | {
      type: 'chat_message';
      data: {
        handle: string;
        text: string;
        receivedAt: string;
      };
    };

export interface VaultEconomics {
  totalCoins: number;
  coinsBudget: number;
  grossUsd: number;
  grossNzd: number;
  swapCostUsd: number;
  swapCostNzd: number;
  preTaxNetNzd: number;
  taxReserveNzd: number;
  afterTaxProfitNzd: number;
  fundedPct: number;
}

export interface TierProjection extends VaultEconomics {
  tierId: string;
  tierName: string;
  targetHp: number;
  breakevenHp: number;
  isUnderfunded: boolean;
}

export interface PeriodIrdSummary {
  startIso: string;
  endIso: string;
  totalCoinsIn: number;
  coinsInMain: number;
  coinsInOt: number;
  grossUsd: number;
  grossNzd: number;
  realizedPrizeExpenseUsd: number;
  realizedPrizeExpenseNzd: number;
  operatingExpenseNzd: number;
  operatingExpenseCount: number;
  totalDeductibleExpensesNzd: number;
  preTaxNetNzd: number;
  taxReserveNzd: number;
  afterTaxProfitNzd: number;
  rolling12mTurnoverNzd: number;
  gstThresholdPct: number;
  giftCount: number;
  payoutCount: number;
}
