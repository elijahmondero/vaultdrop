import { CREATOR_USD_PER_COIN, NZ_GST_THRESHOLD_NZD } from './constants.js';
import type {
  AdminSettings,
  ExpenseCurrency,
  GiftEvent,
  OperatingExpense,
  PeriodIrdSummary,
  TierProjection,
  VaultEconomics,
  VaultTier,
  WinnerPayout,
} from './types.js';

const NZ_TIME_ZONE = 'Pacific/Auckland';

const nzDateTimeFormatter = new Intl.DateTimeFormat('en-NZ', {
  timeZone: NZ_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

/** Round a monetary figure to 2 decimal places (cents). */
export function round2(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

/**
 * Compute gross NZD and business-use deductible NZD for an operating expense.
 * For `NZD` expenses, `fxNzdPerUsd` is normalized to `1`.
 */
export function computeOperatingExpenseAmounts(input: {
  currency: ExpenseCurrency;
  originalAmount: number;
  fxNzdPerUsd: number;
  businessUsePct: number;
}): { fxNzdPerUsd: number; amountNzd: number; deductibleNzd: number } {
  const effectiveFx = input.currency === 'USD' ? input.fxNzdPerUsd : 1;
  const rawAmountNzd = input.originalAmount * effectiveFx;
  const amountNzd = round2(rawAmountNzd);
  const clampedPct = Math.min(100, Math.max(0, input.businessUsePct));
  const deductibleNzd = round2(amountNzd * (clampedPct / 100));
  return {
    fxNzdPerUsd: effectiveFx,
    amountNzd,
    deductibleNzd,
  };
}

function getNzDateStringFromMs(ms: number): string {
  const { year, month, day } = getNzWallParts(new Date(ms));
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function getNzWallParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = nzDateTimeFormatter.formatToParts(date);
  const lookup = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find((p) => p.type === type)?.value ?? '0');
  return {
    year: lookup('year'),
    month: lookup('month'),
    day: lookup('day'),
    hour: lookup('hour'),
    minute: lookup('minute'),
    second: lookup('second'),
  };
}

/**
 * Convert a Pacific/Auckland wall-clock timestamp into a UTC epoch millisecond timestamp,
 * handling NZDT (+13) / NZST (+12) transitions without external timezone libraries.
 */
function nzWallTimeToUtcMs(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  second: number,
  ms: number,
): number {
  const targetWallUtc = Date.UTC(year, month - 1, day, hour, minute, second, 0);
  let utcGuess = targetWallUtc;
  for (let i = 0; i < 2; i += 1) {
    const p = getNzWallParts(new Date(utcGuess));
    const observedWallUtc = Date.UTC(
      p.year,
      p.month - 1,
      p.day,
      p.hour,
      p.minute,
      p.second,
      0,
    );
    utcGuess += targetWallUtc - observedWallUtc;
  }
  return utcGuess + ms;
}

/**
 * Compute self-funding economics, pre-tax cash reserve, NZ income tax + ACC reserve,
 * and estimated after-tax profit for a vault run or projection.
 */
export function calculateVaultEconomics(input: {
  coinsInMain: number;
  coinsInOt: number;
  coinsBudget: number;
  nzdPerUsd: number;
  yieldRate: number;
  marginalTaxRate: number;
  accLevyRate: number;
}): VaultEconomics {
  const totalCoins = input.coinsInMain + input.coinsInOt;
  const rawGrossUsd = totalCoins * CREATOR_USD_PER_COIN;
  const grossUsd = round2(rawGrossUsd);
  const grossNzd = round2(rawGrossUsd * input.nzdPerUsd);

  const coinsPerUsd = input.yieldRate * 200;
  const rawSwapCostUsd = coinsPerUsd > 0 ? input.coinsBudget / coinsPerUsd : 0;
  const swapCostUsd = round2(rawSwapCostUsd);
  const swapCostNzd = round2(rawSwapCostUsd * input.nzdPerUsd);

  const preTaxNetNzd = round2(grossNzd - swapCostNzd);
  const combinedTaxRate = Math.max(0, input.marginalTaxRate + input.accLevyRate);
  const taxReserveNzd = round2(Math.max(0, preTaxNetNzd) * combinedTaxRate);
  const afterTaxProfitNzd = round2(preTaxNetNzd - taxReserveNzd);
  const fundedPct =
    rawSwapCostUsd > 0 ? round2((rawGrossUsd / rawSwapCostUsd) * 100) : 100;

  return {
    totalCoins,
    coinsBudget: input.coinsBudget,
    grossUsd,
    grossNzd,
    swapCostUsd,
    swapCostNzd,
    preTaxNetNzd,
    taxReserveNzd,
    afterTaxProfitNzd,
    fundedPct,
  };
}

/**
 * Project self-funding margin and break-even HP for a VaultTier under current admin settings.
 */
export function calculateTierProjection(
  tier: VaultTier,
  settings: Pick<
    AdminSettings,
    'nzdPerUsd' | 'exchangeYieldRate' | 'nzMarginalTaxRate' | 'nzAccLevyRate'
  >,
): TierProjection {
  const coinsBudget = tier.mvpCoins + tier.finalCoins + tier.netCoins;
  const isLikesOnly = tier.damageMode === 'likes_only';
  const economics = calculateVaultEconomics({
    coinsInMain: isLikesOnly ? 0 : tier.targetHp,
    coinsInOt: 0,
    coinsBudget,
    nzdPerUsd: settings.nzdPerUsd,
    yieldRate: settings.exchangeYieldRate,
    marginalTaxRate: settings.nzMarginalTaxRate,
    accLevyRate: settings.nzAccLevyRate,
  });
  const breakevenHp =
    !isLikesOnly && settings.exchangeYieldRate > 0
      ? Math.ceil(coinsBudget / settings.exchangeYieldRate)
      : 0;

  return {
    ...economics,
    tierId: tier.id,
    tierName: tier.name,
    targetHp: tier.targetHp,
    breakevenHp,
    isUnderfunded: isLikesOnly
      ? coinsBudget > 0
      : economics.preTaxNetNzd < 0 || tier.targetHp < breakevenHp,
  };
}

/**
 * Return the Pacific/Auckland NZ standard tax year bounds (1 April 00:00:00.000 NZT
 * through 31 March 23:59:59.999 NZT) containing `referenceDate`.
 */
export function getNzTaxYearBounds(referenceDate: Date): {
  startIso: string;
  endIso: string;
  label: string;
} {
  const { year, month } = getNzWallParts(referenceDate);
  const startYear = month >= 4 ? year : year - 1;
  const endYear = startYear + 1;

  const startMs = nzWallTimeToUtcMs(startYear, 4, 1, 0, 0, 0, 0);
  const endMs = nzWallTimeToUtcMs(endYear, 3, 31, 23, 59, 59, 999);

  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    label: `${startYear}-${endYear}`,
  };
}

/**
 * Aggregate NZ IRD period income (by gift occurredAt with per-gift FX snapshot),
 * realized deductible prize expenses (non-void payouts by giftedAt), tax reserve,
 * and rolling 12-month GST threshold progress. Simulated events are always excluded.
 */
export function calculatePeriodIrdSummary(input: {
  gifts: GiftEvent[];
  payouts: WinnerPayout[];
  operatingExpenses?: OperatingExpense[];
  startIso: string;
  endIso: string;
  marginalTaxRate: number;
  accLevyRate: number;
  allGiftsForGst?: GiftEvent[];
  referenceNowIso?: string;
}): PeriodIrdSummary {
  const startMs = Date.parse(input.startIso);
  const endMs = Date.parse(input.endIso);
  const startNzDate = Number.isNaN(startMs) ? '' : getNzDateStringFromMs(startMs);
  const endNzDate = Number.isNaN(endMs) ? '' : getNzDateStringFromMs(endMs);

  let coinsInMain = 0;
  let coinsInOt = 0;
  let rawGrossUsd = 0;
  let rawGrossNzd = 0;
  let giftCount = 0;

  for (const gift of input.gifts) {
    if (gift.isSimulated) continue;
    const occurredMs = Date.parse(gift.occurredAt);
    if (Number.isNaN(occurredMs) || occurredMs < startMs || occurredMs > endMs) {
      continue;
    }
    giftCount += 1;
    if (gift.phase === 'overtime') {
      coinsInOt += gift.totalCoins;
    } else {
      coinsInMain += gift.totalCoins;
    }
    const giftUsd = gift.totalCoins * CREATOR_USD_PER_COIN;
    rawGrossUsd += giftUsd;
    rawGrossNzd += giftUsd * gift.fxNzdPerUsdSnapshot;
  }

  let rawExpenseUsd = 0;
  let rawExpenseNzd = 0;
  let payoutCount = 0;

  for (const payout of input.payouts) {
    if (payout.status === 'void' || !payout.giftedAt) continue;
    const giftedMs = Date.parse(payout.giftedAt);
    if (Number.isNaN(giftedMs) || giftedMs < startMs || giftedMs > endMs) {
      continue;
    }
    payoutCount += 1;
    rawExpenseUsd += payout.actualSwapUsd ?? payout.estSwapUsd;
    rawExpenseNzd += payout.actualSwapNzd ?? payout.estSwapNzd;
  }

  let rawOperatingExpenseNzd = 0;
  let operatingExpenseCount = 0;
  for (const expense of input.operatingExpenses ?? []) {
    if (
      !expense.incurredOn ||
      (startNzDate && expense.incurredOn < startNzDate) ||
      (endNzDate && expense.incurredOn > endNzDate)
    ) {
      continue;
    }
    operatingExpenseCount += 1;
    rawOperatingExpenseNzd += expense.deductibleNzd;
  }

  const totalCoinsIn = coinsInMain + coinsInOt;
  const grossUsd = round2(rawGrossUsd);
  const grossNzd = round2(rawGrossNzd);
  const realizedPrizeExpenseUsd = round2(rawExpenseUsd);
  const realizedPrizeExpenseNzd = round2(rawExpenseNzd);
  const operatingExpenseNzd = round2(rawOperatingExpenseNzd);
  const totalDeductibleExpensesNzd = round2(
    realizedPrizeExpenseNzd + operatingExpenseNzd,
  );
  const preTaxNetNzd = round2(grossNzd - totalDeductibleExpensesNzd);

  const combinedTaxRate = Math.max(0, input.marginalTaxRate + input.accLevyRate);
  const taxReserveNzd = round2(Math.max(0, preTaxNetNzd) * combinedTaxRate);
  const afterTaxProfitNzd = round2(preTaxNetNzd - taxReserveNzd);

  const refNowMs = input.referenceNowIso
    ? Date.parse(input.referenceNowIso)
    : Date.now();
  const rollingStart = new Date(refNowMs);
  rollingStart.setUTCFullYear(rollingStart.getUTCFullYear() - 1);
  const rollingStartMs = rollingStart.getTime();

  const gstSource = input.allGiftsForGst ?? input.gifts;
  let rawRollingNzd = 0;
  for (const gift of gstSource) {
    if (gift.isSimulated) continue;
    const occurredMs = Date.parse(gift.occurredAt);
    if (
      Number.isNaN(occurredMs) ||
      occurredMs < rollingStartMs ||
      occurredMs > refNowMs
    ) {
      continue;
    }
    rawRollingNzd +=
      gift.totalCoins * CREATOR_USD_PER_COIN * gift.fxNzdPerUsdSnapshot;
  }

  const rolling12mTurnoverNzd = round2(rawRollingNzd);
  const gstThresholdPct =
    (rolling12mTurnoverNzd / NZ_GST_THRESHOLD_NZD) * 100;

  return {
    startIso: input.startIso,
    endIso: input.endIso,
    totalCoinsIn,
    coinsInMain,
    coinsInOt,
    grossUsd,
    grossNzd,
    realizedPrizeExpenseUsd,
    realizedPrizeExpenseNzd,
    operatingExpenseNzd,
    operatingExpenseCount,
    totalDeductibleExpensesNzd,
    preTaxNetNzd,
    taxReserveNzd,
    afterTaxProfitNzd,
    rolling12mTurnoverNzd,
    gstThresholdPct,
    giftCount,
    payoutCount,
  };
}
