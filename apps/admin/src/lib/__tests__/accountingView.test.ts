import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  calculatePeriodIrdSummary,
  type GiftEvent,
  type WinnerPayout,
} from '@vaultdrop/shared';
import {
  classifyGstSeverity,
  filterRealizedPayoutsForCsv,
  resolveActiveVaultSummaryEndIso,
  resolveCustomDateRange,
  resolvePeriodRange,
} from '../accountingView.js';
import { toSupabaseAdminSettingsPatch } from '../supabase.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const repoRoot = path.resolve(__dirname, '..', '..', '..', '..', '..');
const workflowPath = path.join(
  repoRoot,
  '.github',
  'workflows',
  'deploy-admin.yml',
);

describe('classifyGstSeverity', () => {
  it('returns normal below 75%', () => {
    expect(classifyGstSeverity(0)).toBe('normal');
    expect(classifyGstSeverity(74.9)).toBe('normal');
    expect(classifyGstSeverity(74.999)).toBe('normal');
    expect(classifyGstSeverity(-5)).toBe('normal');
    expect(classifyGstSeverity(Number.NaN)).toBe('normal');
  });

  it('returns warn from 75% up to strictly below 90%', () => {
    expect(classifyGstSeverity(75)).toBe('warn');
    expect(classifyGstSeverity(82.5)).toBe('warn');
    expect(classifyGstSeverity(89.9)).toBe('warn');
    expect(classifyGstSeverity(89.999)).toBe('warn');
  });

  it('returns critical at 90% and above', () => {
    expect(classifyGstSeverity(90)).toBe('critical');
    expect(classifyGstSeverity(100)).toBe('critical');
    expect(classifyGstSeverity(120)).toBe('critical');
  });
});

describe('resolvePeriodRange (Pacific/Auckland)', () => {
  it('resolves today in Pacific/Auckland during NZDT (+13)', () => {
    // 2026-12-06T12:00:00.000Z is 2026-12-07 01:00:00 NZDT (+13)
    const now = new Date('2026-12-06T12:00:00.000Z');
    const range = resolvePeriodRange('today', now);
    expect(range.startIso).toBe('2026-12-06T11:00:00.000Z');
    expect(range.endIso).toBe('2026-12-07T10:59:59.999Z');
    expect(range.label).toContain('2026-12-07');
  });

  it('resolves today in Pacific/Auckland during NZST (+12)', () => {
    // 2026-07-15T11:30:00.000Z is 2026-07-15 23:30:00 NZST (+12)
    const now = new Date('2026-07-15T11:30:00.000Z');
    const range = resolvePeriodRange('today', now);
    expect(range.startIso).toBe('2026-07-14T12:00:00.000Z');
    expect(range.endIso).toBe('2026-07-15T11:59:59.999Z');
    expect(range.label).toContain('2026-07-15');
  });

  it('handles NZDT -> NZST fallback and NZST -> NZDT spring-forward days accurately', () => {
    // 2026-04-05: 00:00 is +13, 23:59:59.999 is +12 (25-hour day)
    const fallBackDay = resolvePeriodRange(
      'today',
      new Date('2026-04-05T05:00:00.000Z'),
    );
    expect(fallBackDay.startIso).toBe('2026-04-04T11:00:00.000Z');
    expect(fallBackDay.endIso).toBe('2026-04-05T11:59:59.999Z');

    // 2026-09-27: 00:00 is +12, 23:59:59.999 is +13 (23-hour day)
    const springForwardDay = resolvePeriodRange(
      'today',
      new Date('2026-09-27T05:00:00.000Z'),
    );
    expect(springForwardDay.startIso).toBe('2026-09-26T12:00:00.000Z');
    expect(springForwardDay.endIso).toBe('2026-09-27T10:59:59.999Z');
  });

  it('resolves this_month across NZDT, DST-transition April, and leap February', () => {
    const dec = resolvePeriodRange(
      'this_month',
      new Date('2026-12-06T12:00:00.000Z'),
    );
    expect(dec.startIso).toBe('2026-11-30T11:00:00.000Z');
    expect(dec.endIso).toBe('2026-12-31T10:59:59.999Z');
    expect(dec.label).toContain('2026-12');

    // April 2026 starts in NZDT (+13) and ends in NZST (+12)
    const apr = resolvePeriodRange(
      'this_month',
      new Date('2026-04-15T00:00:00.000Z'),
    );
    expect(apr.startIso).toBe('2026-03-31T11:00:00.000Z');
    expect(apr.endIso).toBe('2026-04-30T11:59:59.999Z');

    // Leap year February 2024
    const febLeap = resolvePeriodRange(
      'this_month',
      new Date('2024-02-15T00:00:00.000Z'),
    );
    expect(febLeap.startIso).toBe('2024-01-31T11:00:00.000Z');
    expect(febLeap.endIso).toBe('2024-02-29T10:59:59.999Z');
  });

  it('resolves nz_tax_year (1 Apr - 31 Mar Pacific/Auckland) using getNzTaxYearBounds', () => {
    const midYear = resolvePeriodRange(
      'nz_tax_year',
      new Date('2026-12-06T11:00:00.000Z'),
    );
    expect(midYear.startIso).toBe('2026-03-31T11:00:00.000Z');
    expect(midYear.endIso).toBe('2027-03-31T10:59:59.999Z');
    expect(midYear.label).toContain('2026-2027');

    // Last millisecond of 2025-2026 tax year (2026-03-31 23:59:59.999 NZDT)
    const prevYearBoundary = resolvePeriodRange(
      'nz_tax_year',
      new Date('2026-03-31T10:59:59.999Z'),
    );
    expect(prevYearBoundary.startIso).toBe('2025-03-31T11:00:00.000Z');
    expect(prevYearBoundary.endIso).toBe('2026-03-31T10:59:59.999Z');
    expect(prevYearBoundary.label).toContain('2025-2026');
  });

  it('resolves custom YYYY-MM-DD ranges in Pacific/Auckland', () => {
    const custom = resolveCustomDateRange('2026-12-01', '2026-12-07');
    expect(custom.startIso).toBe('2026-11-30T11:00:00.000Z');
    expect(custom.endIso).toBe('2026-12-07T10:59:59.999Z');
    expect(custom.label).toBe('2026-12-01 – 2026-12-07 NZT');
  });
});

describe('toSupabaseAdminSettingsPatch', () => {
  it('maps partial camelCase AdminSettings fields to snake_case without changing id', () => {
    const patch = toSupabaseAdminSettingsPatch({
      id: 999,
      nzdPerUsd: 1.92,
      exchangeYieldMode: 'cashout_gst',
      exchangeYieldRate: 0.4,
      nzMarginalTaxRate: 0.39,
      nzAccLevyRate: 0.017,
      overtimeDurationSec: 240,
      autoRolloverNextVault: false,
      allowSameUserDoubleWin: false,
    });

    expect(patch).toEqual({
      nzd_per_usd: 1.92,
      exchange_yield_mode: 'cashout_gst',
      exchange_yield_rate: 0.4,
      nz_marginal_tax_rate: 0.39,
      nz_acc_levy_rate: 0.017,
      overtime_duration_sec: 240,
      auto_rollover_next_vault: false,
      allow_same_user_double_win: false,
    });
    expect(patch).not.toHaveProperty('id');
  });
});

describe('.github/workflows/deploy-admin.yml security & structure', () => {
  it('exists, passes only VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY, and never references service-role secrets', () => {
    expect(fs.existsSync(workflowPath)).toBe(true);
    const yaml = fs.readFileSync(workflowPath, 'utf8');

    const forbiddenSnake = ['service', 'role'].join('_');
    const forbiddenEnv = ['SUPABASE', 'SERVICE', 'ROLE', 'KEY'].join('_');

    expect(yaml.toLowerCase()).not.toContain(forbiddenSnake);
    expect(yaml.toUpperCase()).not.toContain(forbiddenEnv);

    expect(yaml).toContain('secrets.VITE_SUPABASE_URL');
    expect(yaml).toContain('secrets.VITE_SUPABASE_ANON_KEY');
    expect(yaml).toContain('actions/upload-pages-artifact@v3');
    expect(yaml).toContain('actions/deploy-pages@v4');
    expect(yaml).toContain('pages: write');
    expect(yaml).toContain('id-token: write');
    expect(yaml).toContain('node-version');
    expect(yaml).toContain('22');
  });
});

function makeTestPayout(overrides: Partial<WinnerPayout> = {}): WinnerPayout {
  return {
    id: 'p-1',
    vaultRunId: 'run-1',
    role: 'mvp',
    winnerHandle: '@KiwiRaider',
    winnerTiktokId: 'u-1',
    prizeGiftName: 'Galaxy',
    prizeCoins: 1000,
    status: 'pending',
    estSwapUsd: 10.64,
    estSwapNzd: 19.79,
    actualSwapUsd: null,
    actualSwapNzd: null,
    proofNote: null,
    createdAt: '2026-12-06T12:10:00.000Z',
    giftedAt: null,
    verifiedAt: null,
    updatedBy: null,
    ...overrides,
  };
}

describe('resolveActiveVaultSummaryEndIso', () => {
  it('extends beyond finalizedAt/archivedAt to include payouts gifted after vault finalization', () => {
    const finalizedAt = '2026-12-06T12:10:00.000Z';
    const giftedAfterFinalize = '2026-12-06T12:25:00.000Z';
    const nowIso = '2026-12-06T12:30:00.000Z';

    const payouts: WinnerPayout[] = [
      makeTestPayout({
        id: 'p-post-finalize',
        status: 'gifted',
        actualSwapUsd: 10.64,
        actualSwapNzd: 19.79,
        giftedAt: giftedAfterFinalize,
      }),
      makeTestPayout({
        id: 'p-void-later',
        status: 'void',
        giftedAt: '2026-12-06T12:40:00.000Z',
      }),
    ];

    const endIso = resolveActiveVaultSummaryEndIso({
      nowIso,
      finalizedAt,
      archivedAt: null,
      payouts,
    });
    expect(endIso).toBe(nowIso);

    // Also protects against minor clock skew if giftedAt is ahead of browser nowIso
    const skewedEndIso = resolveActiveVaultSummaryEndIso({
      nowIso: '2026-12-06T12:20:00.000Z',
      finalizedAt,
      archivedAt: null,
      payouts,
    });
    expect(skewedEndIso).toBe(giftedAfterFinalize);

    // Verify calculatePeriodIrdSummary counts the post-finalization payout
    const gifts: GiftEvent[] = [
      {
        id: 'g-1',
        idempotencyKey: 'k-1',
        vaultRunId: 'run-1',
        tiktokUserId: 'u-1',
        handle: '@KiwiRaider',
        giftId: 6200,
        giftName: 'Galaxy',
        deltaCount: 1,
        unitCoins: 2600,
        totalCoins: 2600,
        phase: 'active',
        isSimulated: false,
        source: 'tiktok_connector',
        fxNzdPerUsdSnapshot: 1.86,
        occurredAt: '2026-12-06T12:05:00.000Z',
      },
    ];

    const summary = calculatePeriodIrdSummary({
      gifts,
      payouts,
      startIso: '2026-12-06T12:00:00.000Z',
      endIso,
      marginalTaxRate: 0.33,
      accLevyRate: 0.016,
      referenceNowIso: nowIso,
    });

    expect(summary.realizedPrizeExpenseNzd).toBeCloseTo(19.79, 2);
    expect(summary.payoutCount).toBe(1);
    expect(summary.preTaxNetNzd).toBeCloseTo(24.18 - 19.79, 2);
  });
});

describe('filterRealizedPayoutsForCsv', () => {
  const pendingNoGift = makeTestPayout({
    id: 'p-pending',
    status: 'pending',
    giftedAt: null,
  });
  const pendingWithBlankGift = makeTestPayout({
    id: 'p-pending-blank',
    status: 'pending',
    giftedAt: '',
  });
  const giftedAfterFinalize = makeTestPayout({
    id: 'p-gifted',
    status: 'gifted',
    giftedAt: '2026-12-06T12:25:00.000Z',
  });
  const verifiedPayout = makeTestPayout({
    id: 'p-verified',
    status: 'verified',
    giftedAt: '2026-12-06T12:26:00.000Z',
    verifiedAt: '2026-12-06T12:28:00.000Z',
  });
  const voidPayout = makeTestPayout({
    id: 'p-void',
    status: 'void',
    giftedAt: '2026-12-06T12:20:00.000Z',
  });
  const outOfRangePayout = makeTestPayout({
    id: 'p-old',
    status: 'gifted',
    giftedAt: '2026-12-01T00:00:00.000Z',
  });

  it('excludes un-gifted pending and void payouts in active_vault preset while keeping gifted/verified payouts', () => {
    const result = filterRealizedPayoutsForCsv({
      preset: 'active_vault',
      payouts: [
        pendingNoGift,
        pendingWithBlankGift,
        giftedAfterFinalize,
        verifiedPayout,
        voidPayout,
      ],
      startIso: '2026-12-06T12:00:00.000Z',
      endIso: '2026-12-06T12:30:00.000Z',
    });

    expect(result.map((p) => p.id)).toEqual(['p-gifted', 'p-verified']);
  });

  it('filters date-range presets strictly by giftedAt within [startIso, endIso] and excludes pending/void', () => {
    const result = filterRealizedPayoutsForCsv({
      preset: 'today',
      payouts: [
        pendingNoGift,
        giftedAfterFinalize,
        verifiedPayout,
        voidPayout,
        outOfRangePayout,
      ],
      startIso: '2026-12-06T11:00:00.000Z',
      endIso: '2026-12-07T10:59:59.999Z',
    });

    expect(result.map((p) => p.id)).toEqual(['p-gifted', 'p-verified']);
  });
});

describe('AccountingTab tax & ACC input step precision', () => {
  it('uses step="0.01" on both NZ Marginal Tax Rate and NZ ACC Levy Rate inputs', () => {
    const accountingTabPath = path.join(
      repoRoot,
      'apps',
      'admin',
      'src',
      'components',
      'AccountingTab.tsx',
    );
    const source = fs.readFileSync(accountingTabPath, 'utf8');
    expect(source).toMatch(/NZ Marginal Tax Rate \(%\)[\s\S]*?step="0\.01"/);
    expect(source).toMatch(/NZ ACC Levy Rate \(%\)[\s\S]*?step="0\.01"/);
    expect(source).not.toMatch(/NZ Marginal Tax Rate \(%\)[\s\S]*?<input[^>]*step="0\.1"/);
    expect(source).not.toMatch(/NZ ACC Levy Rate \(%\)[\s\S]*?<input[^>]*step="0\.1"/);
  });
});
