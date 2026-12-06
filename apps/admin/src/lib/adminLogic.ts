import {
  round2,
  type AdminSettings,
  type EngineHeartbeat,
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
