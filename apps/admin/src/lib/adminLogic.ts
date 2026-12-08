import {
  round2,
  type AdminSettings,
  type EngineHeartbeat,
  type ExpenseCategory,
  type ExpenseCurrency,
  type WinnerPayout,
} from '@vaultdrop/shared';

export interface HeartbeatClassification {
  status: 'online' | 'degraded' | 'offline';
  ageSec: number | null;
  bannerText: string | null;
}

const OFFLINE_BANNER_TEXT = 'Local Engine Offline — check Windows streaming PC';
const DEGRADED_BANNER_TEXT = 'Local Engine Heartbeat Delayed';

/**
 * Classify local engine heartbeat freshness for the persistent Dead-Man Switch:
 * - `< 20s`: `online`
 * - `20s .. 45s`: `degraded`
 * - `> 45s`, `null`, or invalid timestamp: `offline`
 */
export function classifyHeartbeat(
  heartbeat: EngineHeartbeat | null,
  nowMs: number,
): HeartbeatClassification {
  if (!heartbeat || !heartbeat.updatedAt) {
    return {
      status: 'offline',
      ageSec: null,
      bannerText: OFFLINE_BANNER_TEXT,
    };
  }

  const updatedMs = Date.parse(heartbeat.updatedAt);
  if (Number.isNaN(updatedMs)) {
    return {
      status: 'offline',
      ageSec: null,
      bannerText: OFFLINE_BANNER_TEXT,
    };
  }

  const rawAgeSec = Math.max(0, (nowMs - updatedMs) / 1000);
  const ageSec = Math.floor(rawAgeSec);

  if (rawAgeSec > 45) {
    return {
      status: 'offline',
      ageSec,
      bannerText: OFFLINE_BANNER_TEXT,
    };
  }

  if (rawAgeSec >= 20) {
    return {
      status: 'degraded',
      ageSec,
      bannerText: DEGRADED_BANNER_TEXT,
    };
  }

  return {
    status: 'online',
    ageSec,
    bannerText: null,
  };
}

/**
 * Build the OBS overlay `broadcast_verified_drop` command payload for a verified payout.
 */
export function buildVerifyBroadcastPayload(payout: WinnerPayout): {
  handle: string;
  prize: string;
} {
  return {
    handle: payout.winnerHandle.trim(),
    prize: `${payout.prizeGiftName.trim()} (${payout.prizeCoins.toLocaleString('en-US')})`,
  };
}

/**
 * Validate a void reason before voiding a winner payout (minimum 3 non-whitespace characters).
 */
export function validateVoidReason(
  reason: string,
): { ok: true; reason: string } | { ok: false; error: string } {
  const trimmed = reason.trim();
  if (trimmed.length < 3) {
    return {
      ok: false,
      error: 'Void reason must be at least 3 characters.',
    };
  }
  return { ok: true, reason: trimmed };
}

/**
 * Validate inputs for creating a manual `network_bonus` payout row.
 */
export function validateNetworkBonusInput(input: {
  vaultRunId: string;
  winnerHandle: string;
  prizeGiftName: string;
  prizeCoins: number;
}): { ok: true } | { ok: false; error: string } {
  if (!input.vaultRunId.trim()) {
    return { ok: false, error: 'Please select a vault run.' };
  }
  if (!input.winnerHandle.trim()) {
    return { ok: false, error: 'Winner handle is required.' };
  }
  if (!input.prizeGiftName.trim()) {
    return { ok: false, error: 'Prize gift name is required.' };
  }
  if (
    !Number.isFinite(input.prizeCoins) ||
    !Number.isInteger(input.prizeCoins) ||
    input.prizeCoins <= 0
  ) {
    return { ok: false, error: 'Prize coins must be a positive whole number.' };
  }
  return { ok: true };
}

/**
 * Compute estimated USD and NZD swap cost for a prize coin amount under current settings.
 */
export function computeEstimatedSwapCost(
  prizeCoins: number,
  settings: Pick<AdminSettings, 'nzdPerUsd' | 'exchangeYieldRate'>,
): { estSwapUsd: number; estSwapNzd: number } {
  const coinsPerUsd = settings.exchangeYieldRate * 200;
  const rawSwapUsd = coinsPerUsd > 0 ? prizeCoins / coinsPerUsd : 0;
  return {
    estSwapUsd: round2(rawSwapUsd),
    estSwapNzd: round2(rawSwapUsd * settings.nzdPerUsd),
  };
}

/**
 * Format uptime seconds into a concise display label (e.g. `42s`, `12m`, `1h 05m`).
 */
export function formatUptime(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  if (mins < 60) return `${mins}m ${String(safe % 60).padStart(2, '0')}s`;
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return `${hours}h ${String(remMins).padStart(2, '0')}m`;
}

const VALID_EXPENSE_CATEGORIES = new Set<ExpenseCategory>([
  'ai_api',
  'software_saas',
  'hardware_gear',
  'internet_power',
  'music_assets',
  'other',
]);

/**
 * Validate inputs for recording a business operating expense for NZ IRD deductions.
 */
export function validateOperatingExpenseInput(input: {
  incurredOn: string;
  category: ExpenseCategory;
  vendor: string;
  description: string;
  currency: ExpenseCurrency;
  originalAmount: number;
  fxNzdPerUsd: number;
  businessUsePct: number;
}): { ok: true } | { ok: false; error: string } {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.incurredOn.trim())) {
    return { ok: false, error: 'Incurred date must be in YYYY-MM-DD format.' };
  }
  if (!VALID_EXPENSE_CATEGORIES.has(input.category)) {
    return { ok: false, error: 'Please select a valid expense category.' };
  }
  if (input.vendor.trim().length < 2) {
    return { ok: false, error: 'Vendor / supplier name is required.' };
  }
  if (input.description.trim().length < 2) {
    return { ok: false, error: 'Expense description is required.' };
  }
  if (input.currency !== 'NZD' && input.currency !== 'USD') {
    return { ok: false, error: 'Currency must be NZD or USD.' };
  }
  if (!Number.isFinite(input.originalAmount) || input.originalAmount <= 0) {
    return { ok: false, error: 'Amount must be greater than zero.' };
  }
  if (
    input.currency === 'USD' &&
    (!Number.isFinite(input.fxNzdPerUsd) || input.fxNzdPerUsd <= 0 || input.fxNzdPerUsd > 20)
  ) {
    return { ok: false, error: 'FX rate (NZD/USD) must be a positive number.' };
  }
  if (
    !Number.isFinite(input.businessUsePct) ||
    input.businessUsePct <= 0 ||
    input.businessUsePct > 100
  ) {
    return { ok: false, error: 'Business use % must be between 1 and 100.' };
  }
  return { ok: true };
}

const SAFE_TIKTOK_USERNAME_RE = /^[A-Za-z0-9._-]{1,40}$/;

/**
 * Build a safe `https://www.tiktok.com/@<handle>` profile URL for a winner handle,
 * returning `null` if the handle contains unexpected characters.
 */
export function buildTikTokProfileUrl(handle: string): string | null {
  const clean = handle.trim().replace(/^@+/, '');
  if (!SAFE_TIKTOK_USERNAME_RE.test(clean)) {
    return null;
  }
  return `https://www.tiktok.com/@${clean}`;
}

/**
 * Build a friendly, TikTok-compliant thank-you message to paste into a manual DM.
 */
export function buildWinnerShoutoutMessage(input: {
  winnerHandle: string;
  role: WinnerPayout['role'];
  vaultCode?: string | null;
}): string {
  const clean = input.winnerHandle.trim();
  const handle = clean.startsWith('@') ? clean : `@${clean}`;
  const title =
    input.role === 'mvp'
      ? '#1 MVP Crown'
      : input.role === 'final_blow'
        ? 'Boss Slayer (Final Hit)'
        : 'Hall of Fame VIP';
  const codePart = input.vaultCode?.trim() ? ` (${input.vaultCode.trim()})` : '';
  return `Hey ${handle}! Huge congrats on claiming ${title} in VaultDrop${codePart} — thanks so much for hanging out with Pip and the squad on LIVE!`;
}
