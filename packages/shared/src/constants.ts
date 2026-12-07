import type {
  AdminSettings,
  ExchangeYieldMode,
  ExpenseCategory,
  VaultTier,
} from './types.js';

export const EXPENSE_CATEGORY_LABELS: Readonly<Record<ExpenseCategory, string>> = {
  ai_api: 'Cloud & API Bills',
  software_saas: 'Software & Subscriptions',
  hardware_gear: 'Gear & Equipment',
  internet_power: 'Internet & Power (Home Office)',
  music_assets: 'Art, Music & Assets',
  other: 'Other Business Expense',
};

export const CREATOR_USD_PER_COIN = 0.005;

export const NZ_GST_THRESHOLD_NZD = 60000;

export const EXCHANGE_YIELD_RATES: Readonly<Record<ExchangeYieldMode, number>> = {
  inapp: 0.47,
  cashout_gst: 0.4,
};

export const WARMUP_TIERS: {
  likes_warmup: VaultTier;
  rose_trial: VaultTier;
} = {
  likes_warmup: {
    id: 'likes_warmup',
    sortOrder: -1,
    name: 'Free Likes Vault',
    prizeName: 'Ranking Only',
    mvpCoins: 0,
    finalName: 'Final Tap',
    finalCoins: 0,
    netCoins: 0,
    targetHp: 5000,
    damageMode: 'likes_only',
    isActive: true,
  },
  rose_trial: {
    id: 'rose_trial',
    sortOrder: 0,
    name: '1-Coin Rose Vault',
    prizeName: 'Doughnut',
    mvpCoins: 30,
    finalName: 'Rose',
    finalCoins: 1,
    netCoins: 5,
    targetHp: 100,
    damageMode: 'one_coin_only',
    isActive: true,
  },
};

export const DEFAULT_TIERS: {
  galaxy: VaultTier;
  whale: VaultTier;
  interstellar: VaultTier;
  lion: VaultTier;
  ttu: VaultTier;
} = {
  galaxy: {
    id: 'galaxy',
    sortOrder: 1,
    name: 'Galaxy Vault',
    prizeName: 'Galaxy',
    mvpCoins: 1000,
    finalName: 'Cap',
    finalCoins: 99,
    netCoins: 60,
    targetHp: 2600,
    damageMode: 'all_gifts',
    isActive: true,
  },
  whale: {
    id: 'whale',
    sortOrder: 2,
    name: 'Whale Vault',
    prizeName: 'Whale Diving',
    mvpCoins: 2150,
    finalName: 'Sunglasses',
    finalCoins: 199,
    netCoins: 150,
    targetHp: 5600,
    damageMode: 'all_gifts',
    isActive: true,
  },
  interstellar: {
    id: 'interstellar',
    sortOrder: 3,
    name: 'Interstellar Vault',
    prizeName: 'Interstellar',
    mvpCoins: 10000,
    finalName: 'Money Gun',
    finalCoins: 500,
    netCoins: 800,
    targetHp: 26000,
    damageMode: 'all_gifts',
    isActive: true,
  },
  lion: {
    id: 'lion',
    sortOrder: 4,
    name: 'Lion Vault',
    prizeName: 'Lion',
    mvpCoins: 29999,
    finalName: 'Galaxy',
    finalCoins: 1000,
    netCoins: 2500,
    targetHp: 78000,
    damageMode: 'all_gifts',
    isActive: true,
  },
  ttu: {
    id: 'ttu',
    sortOrder: 5,
    name: 'TTU Vault',
    prizeName: 'TTU Banner',
    mvpCoins: 44999,
    finalName: 'Whale',
    finalCoins: 2150,
    netCoins: 4851,
    targetHp: 123000,
    damageMode: 'all_gifts',
    isActive: true,
  },
};

export const ALL_DEFAULT_TIERS: Record<string, VaultTier> = {
  ...WARMUP_TIERS,
  ...DEFAULT_TIERS,
};

/** Tiers permitted while Production Beta Testing Mode is active (safe soft-launch). */
export const BETA_ALLOWED_TIER_IDS: ReadonlyArray<string> = [
  'likes_warmup',
  'rose_trial',
  'galaxy',
];

export const DEFAULT_ADMIN_SETTINGS: AdminSettings = {
  id: 1,
  nzdPerUsd: 1.86,
  exchangeYieldMode: 'inapp',
  exchangeYieldRate: EXCHANGE_YIELD_RATES.inapp,
  nzMarginalTaxRate: 0.33,
  nzAccLevyRate: 0.016,
  activeSkin: 'christmas',
  activeTierId: 'galaxy',
  overtimeDurationSec: 180,
  celebrateDurationSec: 6,
  autoRolloverNextVault: true,
  allowSameUserDoubleWin: true,
};
