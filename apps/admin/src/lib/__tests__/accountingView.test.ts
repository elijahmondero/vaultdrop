import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it, expect } from 'vitest';
import {
  classifyGstSeverity,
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
