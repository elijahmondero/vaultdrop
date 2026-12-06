import { describe, expect, it } from 'vitest';
import { StreakDeduplicator, type StreakTickInput } from '../streak.js';

function makeTick(overrides: Partial<StreakTickInput> = {}): StreakTickInput {
  return {
    tiktokUserId: 'user-1',
    giftId: 5655,
    giftType: 1,
    repeatCount: 1,
    repeatEnd: false,
    groupId: 'grp-1',
    occurredAtMs: 1_000,
    ...overrides,
  };
}

describe('StreakDeduplicator', () => {
  it('computes exact deltas for rising combo 1 -> 3 -> 5 -> 5(repeatEnd) totaling 5', () => {
    const dedup = new StreakDeduplicator();

    const r1 = dedup.ingest(makeTick({ repeatCount: 1, repeatEnd: false, occurredAtMs: 1_000 }));
    const r2 = dedup.ingest(makeTick({ repeatCount: 3, repeatEnd: false, occurredAtMs: 1_200 }));
    const r3 = dedup.ingest(makeTick({ repeatCount: 5, repeatEnd: false, occurredAtMs: 1_400 }));
    const r4 = dedup.ingest(makeTick({ repeatCount: 5, repeatEnd: true, occurredAtMs: 1_600 }));

    expect([r1.deltaCount, r2.deltaCount, r3.deltaCount, r4.deltaCount]).toEqual([1, 2, 2, 0]);
    expect(r1.deltaCount + r2.deltaCount + r3.deltaCount + r4.deltaCount).toBe(5);
    expect(new Set([r1.idempotencyKey, r2.idempotencyKey, r3.idempotencyKey]).size).toBe(3);
  });

  it('returns deltaCount 0 on out-of-order ticks and duplicate repeatEnd packets', () => {
    const dedup = new StreakDeduplicator();

    expect(dedup.ingest(makeTick({ repeatCount: 1, occurredAtMs: 1_000 })).deltaCount).toBe(1);
    expect(dedup.ingest(makeTick({ repeatCount: 5, occurredAtMs: 1_100 })).deltaCount).toBe(4);

    // Out-of-order lower repeatCount arriving mid-streak
    expect(dedup.ingest(makeTick({ repeatCount: 3, occurredAtMs: 1_150 })).deltaCount).toBe(0);

    // Final repeatEnd matching current count
    expect(
      dedup.ingest(makeTick({ repeatCount: 5, repeatEnd: true, occurredAtMs: 1_300 })).deltaCount,
    ).toBe(0);

    // Duplicate repeatEnd arriving right after
    expect(
      dedup.ingest(makeTick({ repeatCount: 5, repeatEnd: true, occurredAtMs: 1_350 })).deltaCount,
    ).toBe(0);

    // Out-of-order tick arriving after repeatEnd with same groupId
    expect(
      dedup.ingest(makeTick({ repeatCount: 3, repeatEnd: false, occurredAtMs: 1_400 })).deltaCount,
    ).toBe(0);

    // Duplicate repeatEnd of a 1-hit combo without groupId
    expect(
      dedup.ingest(
        makeTick({
          tiktokUserId: 'user-single-tap',
          groupId: undefined,
          repeatCount: 1,
          repeatEnd: true,
          occurredAtMs: 2_000,
        }),
      ).deltaCount,
    ).toBe(1);
    expect(
      dedup.ingest(
        makeTick({
          tiktokUserId: 'user-single-tap',
          groupId: undefined,
          repeatCount: 1,
          repeatEnd: true,
          occurredAtMs: 2_050,
        }),
      ).deltaCount,
    ).toBe(0);
  });

  it('starts fresh after repeatEnd for a new groupId or ungrouped repeatCount 1', () => {
    const dedup = new StreakDeduplicator();

    // Grouped streak ends, then a new groupId begins
    expect(dedup.ingest(makeTick({ groupId: 'grp-a', repeatCount: 4, repeatEnd: true })).deltaCount).toBe(4);
    expect(dedup.ingest(makeTick({ groupId: 'grp-b', repeatCount: 1, repeatEnd: false })).deltaCount).toBe(1);

    // Ungrouped streak ends, duplicate repeatEnd is ignored, then repeatCount 1 starts fresh
    expect(
      dedup.ingest(
        makeTick({
          tiktokUserId: 'user-ungrouped',
          groupId: undefined,
          repeatCount: 3,
          repeatEnd: false,
          occurredAtMs: 3_000,
        }),
      ).deltaCount,
    ).toBe(3);
    expect(
      dedup.ingest(
        makeTick({
          tiktokUserId: 'user-ungrouped',
          groupId: undefined,
          repeatCount: 5,
          repeatEnd: true,
          occurredAtMs: 3_200,
        }),
      ).deltaCount,
    ).toBe(2);
    expect(
      dedup.ingest(
        makeTick({
          tiktokUserId: 'user-ungrouped',
          groupId: undefined,
          repeatCount: 5,
          repeatEnd: true,
          occurredAtMs: 3_300,
        }),
      ).deltaCount,
    ).toBe(0);
    expect(
      dedup.ingest(
        makeTick({
          tiktokUserId: 'user-ungrouped',
          groupId: undefined,
          repeatCount: 1,
          repeatEnd: false,
          occurredAtMs: 3_500,
        }),
      ).deltaCount,
    ).toBe(1);
  });

  it('treats non-streak gifts (giftType !== 1) as standalone events with deterministic unique keys', () => {
    const dedup = new StreakDeduplicator();

    const first = dedup.ingest(
      makeTick({
        giftId: 9001,
        giftType: 2,
        repeatCount: 3,
        repeatEnd: true,
        groupId: 'whale-1',
        occurredAtMs: 5_000,
      }),
    );
    const second = dedup.ingest(
      makeTick({
        giftId: 9001,
        giftType: 2,
        repeatCount: 3,
        repeatEnd: true,
        groupId: 'whale-2',
        occurredAtMs: 5_000,
      }),
    );
    const replayFirst = dedup.ingest(
      makeTick({
        giftId: 9001,
        giftType: 2,
        repeatCount: 3,
        repeatEnd: true,
        groupId: 'whale-1',
        occurredAtMs: 5_000,
      }),
    );
    const fallbackTimestamp = dedup.ingest(
      makeTick({
        giftId: 9001,
        giftType: 0,
        repeatCount: 0,
        repeatEnd: true,
        groupId: undefined,
        occurredAtMs: 6_500,
      }),
    );

    expect(first.deltaCount).toBe(3);
    expect(second.deltaCount).toBe(3);
    expect(first.idempotencyKey).not.toBe(second.idempotencyKey);
    expect(replayFirst.idempotencyKey).toBe(first.idempotencyKey);
    expect(fallbackTimestamp.deltaCount).toBe(1);
    expect(fallbackTimestamp.idempotencyKey).toContain('6500');
  });

  it('produces identical deterministic idempotency keys across replays and prunes stale entries', () => {
    const dedupA = new StreakDeduplicator({ streakTimeoutMs: 1000 });
    const dedupB = new StreakDeduplicator({ streakTimeoutMs: 1000 });

    const ticks: StreakTickInput[] = [
      makeTick({ groupId: undefined, repeatCount: 1, occurredAtMs: 1_000 }),
      makeTick({ groupId: undefined, repeatCount: 4, occurredAtMs: 1_300 }),
    ];

    const resA = ticks.map((t) => dedupA.ingest(t));
    const resB = ticks.map((t) => dedupB.ingest(t));
    expect(resA).toEqual(resB);

    // Not yet stale at +1000ms (1300 + 1000 = 2300)
    dedupA.prune(2_300);
    expect(
      dedupA.ingest(makeTick({ groupId: undefined, repeatCount: 4, occurredAtMs: 2_300 }))
        .deltaCount,
    ).toBe(0);

    // Strictly older than streakTimeoutMs -> pruned, so next tick starts a fresh window
    dedupA.prune(3_301);
    const afterPrune = dedupA.ingest(
      makeTick({ groupId: undefined, repeatCount: 1, occurredAtMs: 3_301 }),
    );
    expect(afterPrune.deltaCount).toBe(1);
    expect(afterPrune.idempotencyKey).not.toBe(resA[0].idempotencyKey);
  });
});
