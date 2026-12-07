import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TIERS,
  DEFAULT_ADMIN_SETTINGS,
  CREATOR_USD_PER_COIN,
  NZ_GST_THRESHOLD_NZD,
  EXCHANGE_YIELD_RATES,
  calculateVaultEconomics,
  calculateTierProjection,
  computeOperatingExpenseAmounts,
  getNzTaxYearBounds,
  calculatePeriodIrdSummary,
} from '../index.js';

describe('constants & calculateVaultEconomics', () => {
  it('exposes exact default tiers and NZ constants', () => {
    expect(CREATOR_USD_PER_COIN).toBe(0.005);
    expect(NZ_GST_THRESHOLD_NZD).toBe(60000);
    expect(EXCHANGE_YIELD_RATES).toEqual({ inapp: 0.47, cashout_gst: 0.4 });
    expect(Object.keys(DEFAULT_TIERS)).toEqual([
      'galaxy',
      'whale',
      'interstellar',
      'lion',
      'ttu',
    ]);
    expect(DEFAULT_TIERS.ttu.targetHp).toBe(123000);
    expect(DEFAULT_TIERS.ttu.mvpCoins).toBe(44999);
    expect(DEFAULT_TIERS.ttu.finalCoins).toBe(2150);
    expect(DEFAULT_TIERS.ttu.netCoins).toBe(4851);
    expect(DEFAULT_ADMIN_SETTINGS.nzdPerUsd).toBe(1.86);
    expect(DEFAULT_ADMIN_SETTINGS.overtimeDurationSec).toBe(180);
  });

  it('matches Tier 5 numbers at crack (123,000 HP, 52,000 budget, 0.47 yield, 1.86 FX)', () => {
    const econ = calculateVaultEconomics({
      coinsInMain: 123000,
      coinsInOt: 0,
      coinsBudget: 52000,
      nzdPerUsd: 1.86,
      yieldRate: 0.47,
      marginalTaxRate: 0.33,
      accLevyRate: 0.016,
    });
    expect(econ.grossUsd).toBeCloseTo(615.0, 2);
    expect(econ.grossNzd).toBeCloseTo(1143.9, 2);
    expect(econ.swapCostUsd).toBeCloseTo(553.19, 2);
    expect(econ.swapCostNzd).toBeCloseTo(1028.94, 2);
    expect(econ.preTaxNetNzd).toBeCloseTo(114.96, 2);
    expect(econ.taxReserveNzd).toBeCloseTo(39.78, 2);
    expect(econ.afterTaxProfitNzd).toBeCloseTo(75.18, 2);
  });

  it('treats overtime coins as 100% pure extra gross revenue with zero tax reserve when pre-tax net <= 0', () => {
    const withOt = calculateVaultEconomics({
      coinsInMain: 2600,
      coinsInOt: 1000,
      coinsBudget: 1159,
      nzdPerUsd: 1.86,
      yieldRate: 0.47,
      marginalTaxRate: 0.33,
      accLevyRate: 0.016,
    });
    expect(withOt.totalCoins).toBe(3600);
    expect(withOt.grossUsd).toBeCloseTo(18.0, 2);
    expect(withOt.preTaxNetNzd).toBeCloseTo(10.55, 2);

    const partial = calculateVaultEconomics({
      coinsInMain: 500,
      coinsInOt: 0,
      coinsBudget: 1159,
      nzdPerUsd: 1.86,
      yieldRate: 0.47,
      marginalTaxRate: 0.33,
      accLevyRate: 0.016,
    });
    expect(partial.preTaxNetNzd).toBeLessThan(0);
    expect(partial.taxReserveNzd).toBe(0);
  });

  it('flags negative margin under 0.40 Cashout+GST yield on DEFAULT_TIERS.galaxy', () => {
    const proj = calculateTierProjection(DEFAULT_TIERS.galaxy, {
      nzdPerUsd: 1.86,
      exchangeYieldRate: 0.4,
      nzMarginalTaxRate: 0.33,
      nzAccLevyRate: 0.016,
    });
    expect(proj.breakevenHp).toBe(2898);
    expect(proj.isUnderfunded).toBe(true);
    expect(proj.preTaxNetNzd).toBeLessThan(0);
    expect(proj.taxReserveNzd).toBe(0);
  });

  it('projects all 5 default tiers positively under default 0.47 In-App Exchange', () => {
    for (const tier of Object.values(DEFAULT_TIERS)) {
      const proj = calculateTierProjection(tier, DEFAULT_ADMIN_SETTINGS);
      expect(proj.isUnderfunded).toBe(false);
      expect(proj.preTaxNetNzd).toBeGreaterThan(0);
      expect(proj.afterTaxProfitNzd).toBeGreaterThan(0);
    }
  });
});

describe('getNzTaxYearBounds & calculatePeriodIrdSummary', () => {
  it('computes Pacific/Auckland NZ tax year bounds (1 Apr to 31 Mar)', () => {
    const bounds = getNzTaxYearBounds(new Date('2026-12-06T11:00:00Z'));
    expect(bounds.label).toBe('2026-2027');
    expect(bounds.startIso).toBe('2026-03-31T11:00:00.000Z'); // 2026-04-01 00:00 NZDT (+13)
    expect(bounds.endIso).toBe('2027-03-31T10:59:59.999Z'); // 2027-03-31 23:59:59.999 NZDT (+13)

    const febBounds = getNzTaxYearBounds(new Date('2027-02-15T00:00:00Z'));
    expect(febBounds.label).toBe('2026-2027');
    expect(febBounds.startIso).toBe('2026-03-31T11:00:00.000Z');
    expect(febBounds.endIso).toBe('2027-03-31T10:59:59.999Z');

    const prevYearLastMs = getNzTaxYearBounds(new Date('2026-03-31T10:59:59.999Z'));
    expect(prevYearLastMs.label).toBe('2025-2026');
  });

  it('excludes simulated gifts, attributes income by occurredAt with per-gift FX, and deducts non-void payouts by giftedAt', () => {
    const summary = calculatePeriodIrdSummary({
      startIso: '2026-04-01T00:00:00.000Z',
      endIso: '2027-03-31T23:59:59.999Z',
      marginalTaxRate: 0.33,
      accLevyRate: 0.016,
      referenceNowIso: '2026-12-06T12:00:00.000Z',
      gifts: [
        {
          id: 'g1',
          idempotencyKey: 'k1',
          vaultRunId: 'r-uncracked',
          tiktokUserId: 'u1',
          handle: '@A',
          giftId: 1,
          giftName: 'Galaxy',
          deltaCount: 1,
          unitCoins: 1000,
          totalCoins: 1000,
          phase: 'active',
          isSimulated: false,
          source: 'tiktok_connector',
          fxNzdPerUsdSnapshot: 1.86,
          occurredAt: '2026-05-01T00:00:00.000Z',
        },
        {
          id: 'g2',
          idempotencyKey: 'k2',
          vaultRunId: 'r-sim',
          tiktokUserId: 'u2',
          handle: '@Sim',
          giftId: 1,
          giftName: 'Lion',
          deltaCount: 1,
          unitCoins: 29999,
          totalCoins: 29999,
          phase: 'active',
          isSimulated: true,
          source: 'simulator',
          fxNzdPerUsdSnapshot: 1.86,
          occurredAt: '2026-05-01T00:00:00.000Z',
        },
        {
          id: 'g-old',
          idempotencyKey: 'k-old',
          vaultRunId: 'r-old',
          tiktokUserId: 'u3',
          handle: '@Old',
          giftId: 1,
          giftName: 'Cap',
          deltaCount: 1,
          unitCoins: 99,
          totalCoins: 99,
          phase: 'active',
          isSimulated: false,
          source: 'tiktok_connector',
          fxNzdPerUsdSnapshot: 1.8,
          occurredAt: '2025-11-01T00:00:00.000Z',
        },
      ],
      payouts: [
        {
          id: 'p1',
          vaultRunId: 'r1',
          role: 'mvp',
          winnerHandle: '@A',
          winnerTiktokId: 'u1',
          prizeGiftName: 'Cap',
          prizeCoins: 99,
          status: 'gifted',
          estSwapUsd: 1.05,
          estSwapNzd: 1.96,
          actualSwapUsd: 1.1,
          actualSwapNzd: 2.05,
          giftedAt: '2026-05-02T00:00:00.000Z',
          createdAt: '2026-05-01T00:00:00.000Z',
        },
        {
          id: 'p2',
          vaultRunId: 'r1',
          role: 'final_blow',
          winnerHandle: '@B',
          winnerTiktokId: 'u2',
          prizeGiftName: 'Whale',
          prizeCoins: 2150,
          status: 'void',
          estSwapUsd: 22.87,
          estSwapNzd: 42.54,
          giftedAt: '2026-05-02T00:00:00.000Z',
          createdAt: '2026-05-01T00:00:00.000Z',
        },
        {
          id: 'p3',
          vaultRunId: 'r1',
          role: 'network_bonus',
          winnerHandle: '@C',
          winnerTiktokId: 'u3',
          prizeGiftName: 'Rose',
          prizeCoins: 1,
          status: 'pending',
          estSwapUsd: 0.01,
          estSwapNzd: 0.02,
          createdAt: '2026-05-01T00:00:00.000Z',
        },
      ],
    });

    expect(summary.totalCoinsIn).toBe(1000);
    expect(summary.grossNzd).toBeCloseTo(9.3, 2);
    expect(summary.realizedPrizeExpenseNzd).toBeCloseTo(2.05, 2);
    expect(summary.preTaxNetNzd).toBeCloseTo(7.25, 2);
    expect(summary.rolling12mTurnoverNzd).toBeCloseTo(9.3, 2);
    expect(summary.gstThresholdPct).toBeCloseTo((9.3 / 60000) * 100, 4);
  });

  it('uses estSwapNzd fallback when actualSwapNzd is absent and uses allGiftsForGst for rolling 12m turnover', () => {
    const summary = calculatePeriodIrdSummary({
      startIso: '2026-12-01T00:00:00.000Z',
      endIso: '2026-12-31T23:59:59.999Z',
      marginalTaxRate: 0.33,
      accLevyRate: 0.016,
      referenceNowIso: '2026-12-06T12:00:00.000Z',
      gifts: [],
      allGiftsForGst: [
        {
          id: 'g-prior',
          idempotencyKey: 'k-prior',
          vaultRunId: 'r-prior',
          tiktokUserId: 'u1',
          handle: '@Kiwi',
          giftId: 1,
          giftName: 'Lion',
          deltaCount: 1,
          unitCoins: 10000,
          totalCoins: 10000,
          phase: 'overtime',
          isSimulated: false,
          source: 'tikfinity',
          fxNzdPerUsdSnapshot: 2.0,
          occurredAt: '2026-06-01T00:00:00.000Z',
        },
      ],
      payouts: [
        {
          id: 'p-est',
          vaultRunId: 'r1',
          role: 'mvp',
          winnerHandle: '@Kiwi',
          winnerTiktokId: 'u1',
          prizeGiftName: 'Galaxy',
          prizeCoins: 1000,
          status: 'verified',
          estSwapUsd: 10.64,
          estSwapNzd: 19.79,
          giftedAt: '2026-12-05T00:00:00.000Z',
          createdAt: '2026-12-05T00:00:00.000Z',
        },
      ],
    });
    expect(summary.grossNzd).toBe(0);
    expect(summary.realizedPrizeExpenseNzd).toBeCloseTo(19.79, 2);
    expect(summary.taxReserveNzd).toBe(0);
    expect(summary.rolling12mTurnoverNzd).toBeCloseTo(100.0, 2);
    expect(summary.gstThresholdPct).toBeCloseTo((100 / 60000) * 100, 4);
  });

  it('computes operating expense USD->NZD + business-use % and deducts in-window expenses from pre-tax profit without lowering GST gross turnover', () => {
    const usdBill = computeOperatingExpenseAmounts({
      currency: 'USD',
      originalAmount: 10,
      fxNzdPerUsd: 1.86,
      businessUsePct: 100,
    });
    expect(usdBill).toEqual({
      fxNzdPerUsd: 1.86,
      amountNzd: 18.6,
      deductibleNzd: 18.6,
    });

    const partialNzdBill = computeOperatingExpenseAmounts({
      currency: 'NZD',
      originalAmount: 100,
      fxNzdPerUsd: 1.86, // normalized to 1 for NZD
      businessUsePct: 25,
    });
    expect(partialNzdBill).toEqual({
      fxNzdPerUsd: 1,
      amountNzd: 100,
      deductibleNzd: 25,
    });

    const summary = calculatePeriodIrdSummary({
      startIso: '2026-03-31T11:00:00.000Z', // 2026-04-01 NZDT
      endIso: '2027-03-31T10:59:59.999Z', // 2027-03-31 NZDT
      marginalTaxRate: 0.33,
      accLevyRate: 0.016,
      referenceNowIso: '2026-12-06T12:00:00.000Z',
      gifts: [
        {
          id: 'g1',
          idempotencyKey: 'k1',
          vaultRunId: 'r1',
          tiktokUserId: 'u1',
          handle: '@Kiwi',
          giftId: 1,
          giftName: 'Interstellar',
          deltaCount: 1,
          unitCoins: 10000,
          totalCoins: 10000,
          phase: 'active',
          isSimulated: false,
          source: 'tiktok_connector',
          fxNzdPerUsdSnapshot: 2.0,
          occurredAt: '2026-12-06T00:00:00.000Z',
        },
      ],
      payouts: [],
      operatingExpenses: [
        {
          id: 'e1',
          incurredOn: '2026-12-06',
          category: 'ai_api',
          vendor: 'Google Cloud / Gemini API',
          description: 'Zeek commentary TTS',
          currency: 'USD',
          originalAmount: 10,
          fxNzdPerUsd: 1.86,
          amountNzd: 18.6,
          businessUsePct: 100,
          deductibleNzd: 18.6,
          gstIncluded: false,
          createdAt: '2026-12-06T01:00:00.000Z',
        },
        {
          id: 'e-out-of-window',
          incurredOn: '2026-03-15',
          category: 'software_saas',
          vendor: 'Old Vendor',
          description: 'Prior tax year',
          currency: 'NZD',
          originalAmount: 50,
          fxNzdPerUsd: 1,
          amountNzd: 50,
          businessUsePct: 100,
          deductibleNzd: 50,
          gstIncluded: true,
          createdAt: '2026-03-15T01:00:00.000Z',
        },
      ],
    });

    expect(summary.grossNzd).toBeCloseTo(100, 2);
    expect(summary.operatingExpenseNzd).toBeCloseTo(18.6, 2);
    expect(summary.operatingExpenseCount).toBe(1);
    expect(summary.totalDeductibleExpensesNzd).toBeCloseTo(18.6, 2);
    expect(summary.preTaxNetNzd).toBeCloseTo(81.4, 2);
    expect(summary.taxReserveNzd).toBeCloseTo(28.16, 2);
    expect(summary.afterTaxProfitNzd).toBeCloseTo(53.24, 2);
    // Rolling 12m GST turnover remains gross income
    expect(summary.rolling12mTurnoverNzd).toBeCloseTo(100, 2);
  });
});
