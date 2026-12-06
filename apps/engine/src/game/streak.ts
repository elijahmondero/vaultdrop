export type StreakTickInput = {
  tiktokUserId: string;
  giftId: number;
  giftType: number;
  repeatCount: number;
  repeatEnd: boolean;
  groupId?: string;
  occurredAtMs: number;
};

export type StreakDeltaResult = {
  deltaCount: number;
  idempotencyKey: string;
};

type StreakEntry = {
  streakKey: string;
  lastCount: number;
  ended: boolean;
  lastTickAtMs: number;
};

const DEFAULT_STREAK_TIMEOUT_MS = 15_000;

/**
 * Deduplicates incremental TikTok gift combo ticks (`giftType === 1`) into
 * monotonic damage deltas and deterministic idempotency keys, while passing
 * non-streak gifts through as standalone hits.
 */
export class StreakDeduplicator {
  private readonly streakTimeoutMs: number;
  private readonly entries = new Map<string, StreakEntry>();
  private readonly ungroupedSeq = new Map<string, number>();

  constructor(options?: { streakTimeoutMs?: number }) {
    this.streakTimeoutMs = options?.streakTimeoutMs ?? DEFAULT_STREAK_TIMEOUT_MS;
  }

  /**
   * Process one incoming gift tick and return only the newly earned combo delta
   * (`0` for out-of-order packets or duplicate `repeatEnd` notifications).
   */
  ingest(tick: StreakTickInput): StreakDeltaResult {
    const hasGroupId = typeof tick.groupId === 'string' && tick.groupId.length > 0;
    const rawCount = Number.isFinite(tick.repeatCount) ? Math.floor(tick.repeatCount) : 0;

    if (tick.giftType !== 1) {
      const deltaCount = Math.max(1, rawCount);
      const scopeKey = hasGroupId ? tick.groupId! : String(tick.occurredAtMs);
      return {
        deltaCount,
        idempotencyKey: `gift:${tick.tiktokUserId}:${tick.giftId}:single:${scopeKey}:${tick.repeatCount}`,
      };
    }

    const pairKey = `${tick.tiktokUserId}:${tick.giftId}`;
    const mapKey = hasGroupId ? `${pairKey}:grp:${tick.groupId}` : `${pairKey}:ungrouped`;
    let entry = this.entries.get(mapKey);

    if (hasGroupId) {
      if (!entry) {
        entry = {
          streakKey: `grp:${tick.groupId}`,
          lastCount: 0,
          ended: false,
          lastTickAtMs: tick.occurredAtMs,
        };
        this.entries.set(mapKey, entry);
      }
    } else {
      const isStale =
        entry !== undefined && tick.occurredAtMs - entry.lastTickAtMs > this.streakTimeoutMs;
      const isNewComboAfterEnd =
        entry !== undefined &&
        entry.ended &&
        tick.repeatCount === 1 &&
        !(tick.repeatEnd && entry.lastCount === 1);

      if (!entry || isStale || isNewComboAfterEnd) {
        const nextSeq = (this.ungroupedSeq.get(pairKey) ?? 0) + 1;
        this.ungroupedSeq.set(pairKey, nextSeq);
        entry = {
          streakKey: `w${nextSeq}`,
          lastCount: 0,
          ended: false,
          lastTickAtMs: tick.occurredAtMs,
        };
        this.entries.set(mapKey, entry);
      }
    }

    const prevCount = entry.lastCount;
    const newCount = Math.max(0, rawCount);
    const deltaCount = entry.ended ? 0 : Math.max(0, newCount - prevCount);

    if (deltaCount > 0) {
      entry.lastCount = newCount;
    }
    if (tick.repeatEnd) {
      entry.ended = true;
    }
    entry.lastTickAtMs = Math.max(entry.lastTickAtMs, tick.occurredAtMs);

    return {
      deltaCount,
      idempotencyKey: `gift:${tick.tiktokUserId}:${tick.giftId}:${entry.streakKey}:${prevCount}:${newCount}`,
    };
  }

  /**
   * Evict stale streak tombstones older than `streakTimeoutMs` relative to `nowMs`.
   */
  prune(nowMs: number): void {
    for (const [key, entry] of this.entries) {
      if (nowMs - entry.lastTickAtMs > this.streakTimeoutMs) {
        this.entries.delete(key);
      }
    }
  }
}
