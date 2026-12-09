import type { AdapterMode } from '@vaultdrop/shared';
import type { VaultEngine } from '../game/engine.js';
import type { StreakDeduplicator } from '../game/streak.js';
import type { JsonlLogger } from '../observability/logger.js';

export const RECONNECT_BACKOFF_MS: readonly number[] = [2000, 5000, 15000, 30000];

export type AdapterAlertHandler = (
  severity: 'warn' | 'error',
  msg: string,
  ctx?: Record<string, unknown>,
) => void;

export type NormalizedGiftEvent = {
  tiktokUserId: string;
  handle: string;
  giftId: number;
  giftName: string;
  unitCoins: number;
  giftType: number;
  repeatCount: number;
  repeatEnd: boolean;
  groupId?: string;
  occurredAtMs: number;
  avatarUrl?: string | null;
};

/**
 * Compute capped exponential reconnect delay (`2s -> 5s -> 15s -> 30s`).
 */
export function getReconnectDelayMs(backoffIndex: number): number {
  const clamped = Math.max(0, Math.min(backoffIndex, RECONNECT_BACKOFF_MS.length - 1));
  return RECONNECT_BACKOFF_MS[clamped];
}

/**
 * Format an arbitrary thrown/emitted error value into a concise single-line string.
 */
export function formatAdapterError(err: unknown): string {
  if (err instanceof Error) {
    return err.message || err.name;
  }
  if (err && typeof err === 'object') {
    const rec = err as Record<string, unknown>;
    if ('exception' in rec) {
      const inner = formatAdapterError(rec.exception);
      const info = typeof rec.info === 'string' && rec.info ? `${rec.info}: ` : '';
      return `${info}${inner}`;
    }
    if (typeof rec.reason === 'string' && rec.reason) {
      return rec.reason;
    }
    if (typeof rec.message === 'string' && rec.message) {
      return rec.message;
    }
  }
  return String(err ?? 'Unknown adapter error');
}

/**
 * Parse a finite integer from numeric or trimmed string values, returning `fallback` on empty/non-numeric inputs.
 */
export function toFiniteInt(value: unknown, fallback = 0): number {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? Math.floor(value) : fallback;
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (trimmed === '') {
      return fallback;
    }
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? Math.floor(parsed) : fallback;
  }
  return fallback;
}

/**
 * Extract a non-empty identifier string from string or finite numeric values.
 */
export function asIdString(value: unknown): string {
  if (typeof value === 'string') {
    return value.trim();
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  return '';
}

/**
 * Normalize a viewer handle to `@`-prefixed form, falling back to `fallbackId`.
 */
export function formatTikTokHandle(raw: unknown, fallbackId: string): string {
  const candidate = typeof raw === 'string' ? raw.trim() : '';
  const base = candidate || fallbackId.trim() || 'viewer';
  return base.startsWith('@') ? base : `@${base}`;
}

/**
 * Route a normalized live gift packet through `StreakDeduplicator` and into `VaultEngine`.
 */
export function ingestNormalizedGift(params: {
  gift: NormalizedGiftEvent;
  source: Exclude<AdapterMode, 'simulator'>;
  dedup: StreakDeduplicator;
  engine: VaultEngine;
  logger: JsonlLogger;
}): void {
  const { gift, source, dedup, engine, logger } = params;
  const { deltaCount, idempotencyKey } = dedup.ingest({
    tiktokUserId: gift.tiktokUserId,
    giftId: gift.giftId,
    giftType: gift.giftType,
    repeatCount: gift.repeatCount,
    repeatEnd: gift.repeatEnd,
    groupId: gift.groupId,
    occurredAtMs: gift.occurredAtMs,
  });

  if (deltaCount <= 0) {
    return;
  }

  if (!Number.isFinite(gift.unitCoins) || gift.unitCoins <= 0) {
    logger.warn('tiktok', 'Ignoring gift with missing or zero diamondCount', {
      source,
      giftId: gift.giftId,
      giftName: gift.giftName,
      handle: gift.handle,
    });
    return;
  }

  const result = engine.ingestGift({
    tiktokUserId: gift.tiktokUserId,
    handle: gift.handle,
    giftId: gift.giftId,
    giftName: gift.giftName,
    unitCoins: gift.unitCoins,
    deltaCount,
    idempotencyKey,
    source,
    isSimulated: false,
    occurredAt: new Date(gift.occurredAtMs),
    ...(gift.avatarUrl ? { avatarUrl: gift.avatarUrl } : {}),
  });

  if (!result.accepted && result.reason !== 'duplicate') {
    logger.warn('tiktok', 'Gift rejected by VaultEngine', {
      source,
      reason: result.reason,
      handle: gift.handle,
      giftName: gift.giftName,
    });
  }
}
