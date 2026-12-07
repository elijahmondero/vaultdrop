import { getNzTaxYearBounds, type WinnerPayout } from '@vaultdrop/shared';

export type GstSeverity = 'normal' | 'warn' | 'critical';

export type PeriodPreset =
  | 'active_vault'
  | 'today'
  | 'this_month'
  | 'nz_tax_year'
  | 'custom';

export interface PeriodRange {
  startIso: string;
  endIso: string;
  label: string;
}

const NZ_TIME_ZONE = 'Pacific/Auckland';

const nzPartsFormatter = new Intl.DateTimeFormat('en-NZ', {
  timeZone: NZ_TIME_ZONE,
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
});

function getNzWallParts(date: Date): {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
} {
  const parts = nzPartsFormatter.formatToParts(date);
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
  for (let i = 0; i < 3; i += 1) {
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
    const delta = targetWallUtc - observedWallUtc;
    utcGuess += delta;
    if (delta === 0) break;
  }
  return utcGuess + ms;
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseYyyyMmDd(
  raw: string,
): { year: number; month: number; day: number } | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(raw.trim());
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() + 1 !== month ||
    check.getUTCDate() !== day
  ) {
    return null;
  }
  return { year, month, day };
}

/**
 * Classify rolling 12-month NZ GST threshold percentage against NZ$60,000:
 * - `< 75%`: `normal`
 * - `75% .. <90%`: `warn`
 * - `>= 90%`: `critical`
 */
export function classifyGstSeverity(pct: number): GstSeverity {
  if (!Number.isFinite(pct) || pct < 75) {
    return 'normal';
  }
  if (pct < 90) {
    return 'warn';
  }
  return 'critical';
}

/**
 * Return today's calendar date string (`YYYY-MM-DD`) in `Pacific/Auckland`.
 */
export function getNzTodayDateString(now: Date = new Date()): string {
  const { year, month, day } = getNzWallParts(now);
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

/**
 * Convert an ISO timestamp string to its `Pacific/Auckland` calendar date (`YYYY-MM-DD`).
 */
export function isoToNzDateString(iso: string): string | undefined {
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return undefined;
  return getNzTodayDateString(new Date(ms));
}

/**
 * Compute the rolling 12-month start ISO timestamp matching `calculatePeriodIrdSummary`.
 */
export function getRolling12mStartIso(now: Date = new Date()): string {
  const rollingStart = new Date(now.getTime());
  rollingStart.setUTCFullYear(rollingStart.getUTCFullYear() - 1);
  return rollingStart.toISOString();
}

/**
 * Resolve exact UTC ISO bounds for NZ IRD period presets in `Pacific/Auckland`.
 */
export function resolvePeriodRange(
  preset: Exclude<PeriodPreset, 'active_vault' | 'custom'>,
  now: Date = new Date(),
): PeriodRange {
  if (preset === 'nz_tax_year') {
    const bounds = getNzTaxYearBounds(now);
    return {
      startIso: bounds.startIso,
      endIso: bounds.endIso,
      label: `NZ Tax Year ${bounds.label} (1 Apr – 31 Mar)`,
    };
  }

  const { year, month, day } = getNzWallParts(now);

  if (preset === 'today') {
    const startMs = nzWallTimeToUtcMs(year, month, day, 0, 0, 0, 0);
    const endMs = nzWallTimeToUtcMs(year, month, day, 23, 59, 59, 999);
    const dateLabel = `${year}-${pad2(month)}-${pad2(day)}`;
    return {
      startIso: new Date(startMs).toISOString(),
      endIso: new Date(endMs).toISOString(),
      label: `Today (${dateLabel} NZT)`,
    };
  }

  const lastDayOfMonth = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const startMs = nzWallTimeToUtcMs(year, month, 1, 0, 0, 0, 0);
  const endMs = nzWallTimeToUtcMs(year, month, lastDayOfMonth, 23, 59, 59, 999);
  const monthLabel = `${year}-${pad2(month)}`;
  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    label: `This Month (${monthLabel} NZT)`,
  };
}

/**
 * Resolve custom `YYYY-MM-DD` start/end dates into `Pacific/Auckland` inclusive ISO bounds.
 */
export function resolveCustomDateRange(
  startDate: string,
  endDate: string,
  fallbackNow: Date = new Date(),
): PeriodRange {
  const fallback = getNzTodayDateString(fallbackNow);
  const parsedStart = parseYyyyMmDd(startDate) ?? parseYyyyMmDd(fallback)!;
  const parsedEnd = parseYyyyMmDd(endDate) ?? parsedStart;

  const startStr = `${parsedStart.year}-${pad2(parsedStart.month)}-${pad2(parsedStart.day)}`;
  const endStr = `${parsedEnd.year}-${pad2(parsedEnd.month)}-${pad2(parsedEnd.day)}`;

  const [first, second, firstStr, secondStr] =
    startStr <= endStr
      ? [parsedStart, parsedEnd, startStr, endStr]
      : [parsedEnd, parsedStart, endStr, startStr];

  const startMs = nzWallTimeToUtcMs(first.year, first.month, first.day, 0, 0, 0, 0);
  const endMs = nzWallTimeToUtcMs(
    second.year,
    second.month,
    second.day,
    23,
    59,
    59,
    999,
  );

  return {
    startIso: new Date(startMs).toISOString(),
    endIso: new Date(endMs).toISOString(),
    label: `${firstStr} – ${secondStr} NZT`,
  };
}

/**
 * Convert a single optional `YYYY-MM-DD` date input to either NZ start-of-day or end-of-day ISO.
 */
export function dateInputToNzIso(
  dateStr: string,
  boundary: 'start' | 'end',
): string | undefined {
  const parsed = parseYyyyMmDd(dateStr);
  if (!parsed) return undefined;
  const ms =
    boundary === 'start'
      ? nzWallTimeToUtcMs(parsed.year, parsed.month, parsed.day, 0, 0, 0, 0)
      : nzWallTimeToUtcMs(
          parsed.year,
          parsed.month,
          parsed.day,
          23,
          59,
          59,
          999,
        );
  return new Date(ms).toISOString();
}

/**
 * Resolve the effective summary end ISO for the `active_vault` preset so payouts
 * marked `gifted` after `finalizedAt` / `archivedAt` are never excluded from
 * realized prize expenses or net cash reserve KPIs.
 */
export function resolveActiveVaultSummaryEndIso(input: {
  nowIso: string;
  payouts: ReadonlyArray<Pick<WinnerPayout, 'status' | 'giftedAt'>>;
  finalizedAt?: string | null;
  archivedAt?: string | null;
}): string {
  const nowMs = Date.parse(input.nowIso);
  let maxMs = Number.isNaN(nowMs) ? Date.now() : nowMs;

  const consider = (iso: string | null | undefined): void => {
    if (!iso) return;
    const ms = Date.parse(iso);
    if (!Number.isNaN(ms) && ms > maxMs) {
      maxMs = ms;
    }
  };

  consider(input.finalizedAt);
  consider(input.archivedAt);
  for (const payout of input.payouts) {
    if (payout.status === 'void') continue;
    consider(payout.giftedAt);
  }

  return new Date(maxMs).toISOString();
}

/**
 * Filter realized non-void, gifted payouts for the Winner & Network Expense Proof CSV
 * so un-gifted `pending` and `void` payouts are never exported as realized expenses.
 */
export function filterRealizedPayoutsForCsv(input: {
  preset: PeriodPreset;
  payouts: WinnerPayout[];
  startIso: string;
  endIso: string;
}): WinnerPayout[] {
  if (input.preset === 'active_vault') {
    return input.payouts.filter((p) => {
      if (p.status === 'void' || !p.giftedAt) return false;
      return !Number.isNaN(Date.parse(p.giftedAt));
    });
  }

  const startMs = Date.parse(input.startIso);
  const endMs = Date.parse(input.endIso);
  return input.payouts.filter((p) => {
    if (p.status === 'void' || !p.giftedAt) return false;
    const giftedMs = Date.parse(p.giftedAt);
    return !Number.isNaN(giftedMs) && giftedMs >= startMs && giftedMs <= endMs;
  });
}
