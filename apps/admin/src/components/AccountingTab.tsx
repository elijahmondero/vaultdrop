import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  buildGiftIncomeCsv,
  buildOperatingExpenseCsv,
  buildVaultPnlCsv,
  buildWinnerExpenseCsv,
  calculatePeriodIrdSummary,
  calculateTierProjection,
  computeOperatingExpenseAmounts,
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_TIERS,
  EXCHANGE_YIELD_RATES,
  EXPENSE_CATEGORY_LABELS,
  NZ_GST_THRESHOLD_NZD,
  round2,
  type AdminSettings,
  type ExchangeYieldMode,
  type ExpenseCategory,
  type ExpenseCurrency,
  type GiftEvent,
  type OperatingExpense,
  type VaultRun,
  type VaultTier,
  type WinnerPayout,
} from '@vaultdrop/shared';
import {
  classifyGstSeverity,
  filterRealizedPayoutsForCsv,
  getNzTodayDateString,
  getRolling12mStartIso,
  isoToNzDateString,
  resolveActiveVaultSummaryEndIso,
  resolveCustomDateRange,
  resolvePeriodRange,
  type PeriodPreset,
} from '../lib/accountingView';
import {
  createOperatingExpense,
  deleteOperatingExpense,
  fetchAccountingData,
  fetchVaultRunsByIds,
  updateAdminSettings,
} from '../lib/supabase';
import { validateOperatingExpenseInput } from '../lib/adminLogic';

interface AccountingTabProps {
  activeRun: VaultRun | null;
  tiers: VaultTier[];
  settings: AdminSettings | null;
  onSettingsUpdated: () => Promise<void>;
}

const PERIOD_PILLS: ReadonlyArray<{ id: PeriodPreset; label: string }> = [
  { id: 'active_vault', label: 'Active Vault' },
  { id: 'today', label: 'Today' },
  { id: 'this_month', label: 'This Month' },
  { id: 'nz_tax_year', label: 'NZ Tax Year (1 Apr – 31 Mar)' },
  { id: 'custom', label: 'Custom Range' },
];

function formatNzd(amount: number): string {
  const prefix = amount < 0 ? '-' : '';
  return `${prefix}NZ$${Math.abs(amount).toLocaleString('en-NZ', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function formatUsd(amount: number): string {
  const prefix = amount < 0 ? '-' : '';
  return `${prefix}$${Math.abs(amount).toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function rateToPercentString(rate: number): string {
  const pct = Math.round(rate * 10000) / 100;
  return String(pct);
}

function percentInputToRate(raw: string): number {
  const pct = Number(raw);
  if (!Number.isFinite(pct)) return Number.NaN;
  return Math.round(pct * 100) / 10000;
}

function downloadCsvFile(filename: string, content: string): void {
  const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

const MODE_FILTER_PILLS: ReadonlyArray<{ id: 'all' | 'real' | 'beta'; label: string }> = [
  { id: 'all', label: 'All Live (IRD)' },
  { id: 'real', label: 'Real Only' },
  { id: 'beta', label: 'Beta Only' },
];

const EXPENSE_CATEGORY_OPTIONS: ReadonlyArray<{
  id: ExpenseCategory;
  label: string;
}> = [
  { id: 'ai_api', label: EXPENSE_CATEGORY_LABELS.ai_api },
  { id: 'software_saas', label: EXPENSE_CATEGORY_LABELS.software_saas },
  { id: 'hardware_gear', label: EXPENSE_CATEGORY_LABELS.hardware_gear },
  { id: 'internet_power', label: EXPENSE_CATEGORY_LABELS.internet_power },
  { id: 'music_assets', label: EXPENSE_CATEGORY_LABELS.music_assets },
  { id: 'other', label: EXPENSE_CATEGORY_LABELS.other },
];

interface ExpenseQuickPreset {
  label: string;
  category: ExpenseCategory;
  vendor: string;
  description: string;
  currency: ExpenseCurrency;
  businessUsePct: string;
  gstIncluded: boolean;
}

const EXPENSE_QUICK_PRESETS: ReadonlyArray<ExpenseQuickPreset> = [
  {
    label: 'Google Cloud / Gemini API (USD)',
    category: 'ai_api',
    vendor: 'Google Cloud / Gemini API',
    description: 'Zeek commentary & voice API usage',
    currency: 'USD',
    businessUsePct: '100',
    gstIncluded: false,
  },
  {
    label: 'Software / SaaS',
    category: 'software_saas',
    vendor: 'Supabase / TikFinity',
    description: 'Streaming software subscription',
    currency: 'NZD',
    businessUsePct: '100',
    gstIncluded: true,
  },
  {
    label: 'Gear / Equipment',
    category: 'hardware_gear',
    vendor: 'PB Tech',
    description: 'Streaming hardware / accessory (<NZ$1,000)',
    currency: 'NZD',
    businessUsePct: '100',
    gstIncluded: true,
  },
  {
    label: 'Internet / Power (Partial %)',
    category: 'internet_power',
    vendor: 'Home Fibre / Power',
    description: 'Streaming share of monthly utility bill',
    currency: 'NZD',
    businessUsePct: '25',
    gstIncluded: true,
  },
];

export function AccountingTab({
  activeRun,
  tiers,
  settings,
  onSettingsUpdated,
}: AccountingTabProps) {
  const effectiveSettings = settings ?? DEFAULT_ADMIN_SETTINGS;
  const initialDate = useMemo(() => getNzTodayDateString(), []);

  const [preset, setPreset] = useState<PeriodPreset>('today');
  const [modeFilter, setModeFilter] = useState<'all' | 'real' | 'beta'>('all');
  const [customStartDate, setCustomStartDate] = useState(initialDate);
  const [customEndDate, setCustomEndDate] = useState(initialDate);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [dataError, setDataError] = useState<string | null>(null);
  const [giftsInPeriod, setGiftsInPeriod] = useState<GiftEvent[]>([]);
  const [rolling12mGifts, setRolling12mGifts] = useState<GiftEvent[]>([]);
  const [payouts, setPayouts] = useState<WinnerPayout[]>([]);
  const [runs, setRuns] = useState<VaultRun[]>([]);
  const [operatingExpenses, setOperatingExpenses] = useState<OperatingExpense[]>([]);
  const [extraRunsById, setExtraRunsById] = useState<Record<string, VaultRun>>({});

  // Operating expense entry form state
  const [expDate, setExpDate] = useState(initialDate);
  const [expCategory, setExpCategory] = useState<ExpenseCategory>('ai_api');
  const [expVendor, setExpVendor] = useState('');
  const [expDescription, setExpDescription] = useState('');
  const [expCurrency, setExpCurrency] = useState<ExpenseCurrency>('USD');
  const [expAmount, setExpAmount] = useState('');
  const [expFx, setExpFx] = useState(String(effectiveSettings.nzdPerUsd));
  const [expBizPct, setExpBizPct] = useState('100');
  const [expGstIncluded, setExpGstIncluded] = useState(false);
  const [expInvoiceRef, setExpInvoiceRef] = useState('');
  const [expNotes, setExpNotes] = useState('');
  const [savingExpense, setSavingExpense] = useState(false);
  const [deletingExpenseId, setDeletingExpenseId] = useState<string | null>(null);
  const [confirmDeleteExpenseId, setConfirmDeleteExpenseId] = useState<string | null>(null);
  const [expenseFeedback, setExpenseFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  // Settings editor state (protected against 5s polling overwrite while dirty)
  const [isDirty, setIsDirty] = useState(false);
  const [fxRateInput, setFxRateInput] = useState(
    String(effectiveSettings.nzdPerUsd),
  );
  const [yieldMode, setYieldMode] = useState<ExchangeYieldMode>(
    effectiveSettings.exchangeYieldMode,
  );
  const [taxRatePctInput, setTaxRatePctInput] = useState(
    rateToPercentString(effectiveSettings.nzMarginalTaxRate),
  );
  const [accRatePctInput, setAccRatePctInput] = useState(
    rateToPercentString(effectiveSettings.nzAccLevyRate),
  );
  const [overtimeSecInput, setOvertimeSecInput] = useState(
    String(effectiveSettings.overtimeDurationSec),
  );
  const [autoRollover, setAutoRollover] = useState(
    effectiveSettings.autoRolloverNextVault,
  );
  const [allowDoubleWin, setAllowDoubleWin] = useState(
    effectiveSettings.allowSameUserDoubleWin,
  );
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsFeedback, setSettingsFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);

  const syncFormFromSettings = useCallback((source: AdminSettings) => {
    setFxRateInput(String(source.nzdPerUsd));
    setYieldMode(source.exchangeYieldMode);
    setTaxRatePctInput(rateToPercentString(source.nzMarginalTaxRate));
    setAccRatePctInput(rateToPercentString(source.nzAccLevyRate));
    setOvertimeSecInput(String(source.overtimeDurationSec));
    setAutoRollover(source.autoRolloverNextVault);
    setAllowDoubleWin(source.allowSameUserDoubleWin);
  }, []);

  useEffect(() => {
    if (!isDirty && settings) {
      syncFormFromSettings(settings);
    }
  }, [isDirty, settings, syncFormFromSettings]);

  const [activeVaultSnapNowIso, setActiveVaultSnapNowIso] = useState(() =>
    new Date().toISOString(),
  );
  const activeRunId = activeRun?.id ?? null;
  const activeRunStartedAt = activeRun?.startedAt ?? null;
  const activeRunFinalizedAt = activeRun?.finalizedAt ?? null;
  const activeRunArchivedAt = activeRun?.archivedAt ?? null;
  const activeRunCode = activeRun?.vaultCode ?? null;
  const activeRunCoinSignature = activeRun
    ? `${activeRun.id}:${activeRun.status}:${activeRun.damageDealt}:${activeRun.overtimeCoins}`
    : 'none';
  const prevPresetKeyRef = useRef<string>('');

  const resolvedRange = useMemo(() => {
    if (preset === 'active_vault') {
      if (!activeRunId || !activeRunStartedAt) {
        return {
          startIso: activeVaultSnapNowIso,
          endIso: activeVaultSnapNowIso,
          label: 'Active Vault (No real vault synced yet)',
        };
      }
      return {
        startIso: activeRunStartedAt,
        endIso: activeVaultSnapNowIso,
        label: `Active Vault (${activeRunCode ?? activeRunId.slice(0, 8)})`,
      };
    }
    if (preset === 'custom') {
      return resolveCustomDateRange(customStartDate, customEndDate);
    }
    return resolvePeriodRange(preset);
  }, [
    preset,
    activeRunId,
    activeRunStartedAt,
    activeRunCode,
    activeVaultSnapNowIso,
    customStartDate,
    customEndDate,
  ]);

  const loadAccounting = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setDataError(null);
      try {
        const nowIso = new Date().toISOString();
        const effectiveEndIso =
          preset === 'active_vault' ? nowIso : resolvedRange.endIso;
        const effectiveStartIso =
          preset === 'active_vault' && !activeRunId
            ? nowIso
            : resolvedRange.startIso;

        if (preset === 'active_vault') {
          setActiveVaultSnapNowIso(nowIso);
        }

        const rolling12mStartIso = getRolling12mStartIso();
        const taxYearBounds =
          preset === 'active_vault' ? resolvePeriodRange('nz_tax_year') : null;
        const expenseStartDateNz =
          preset === 'active_vault'
            ? isoToNzDateString(taxYearBounds!.startIso)
            : isoToNzDateString(effectiveStartIso);
        const expenseEndDateNz =
          preset === 'active_vault'
            ? isoToNzDateString(taxYearBounds!.endIso)
            : isoToNzDateString(effectiveEndIso);

        const result = await fetchAccountingData({
          startIso: effectiveStartIso,
          endIso: effectiveEndIso,
          rolling12mStartIso,
          expenseStartDateNz,
          expenseEndDateNz,
        });

        const knownRunIds = new Set(result.runs.map((r) => r.id));
        if (activeRunId) knownRunIds.add(activeRunId);

        const missingRunIds = new Set<string>();
        for (const gift of result.giftsInPeriod) {
          if (!knownRunIds.has(gift.vaultRunId)) {
            missingRunIds.add(gift.vaultRunId);
          }
        }
        for (const payout of result.payouts) {
          if (!knownRunIds.has(payout.vaultRunId)) {
            missingRunIds.add(payout.vaultRunId);
          }
        }

        let extraMap: Record<string, VaultRun> = {};
        if (missingRunIds.size > 0) {
          const extraRuns = await fetchVaultRunsByIds(Array.from(missingRunIds));
          extraMap = Object.fromEntries(extraRuns.map((r) => [r.id, r]));
        }

        setGiftsInPeriod(result.giftsInPeriod);
        setRolling12mGifts(result.rolling12mGifts);
        setPayouts(result.payouts);
        setRuns(result.runs);
        setOperatingExpenses(result.operatingExpenses);
        setExtraRunsById(extraMap);
      } catch (err) {
        setDataError(
          err instanceof Error
            ? err.message
            : 'Failed to load NZ IRD accounting data.',
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [preset, activeRunId, resolvedRange.startIso, resolvedRange.endIso],
  );

  useEffect(() => {
    const periodKey = `${preset}|${customStartDate}|${customEndDate}|${activeRunId ?? 'none'}`;
    const isPeriodSwitch = prevPresetKeyRef.current !== periodKey;
    prevPresetKeyRef.current = periodKey;
    void loadAccounting(!isPeriodSwitch);
    // Re-run silently when activeRun coin totals/status update during live polling
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preset, customStartDate, customEndDate, activeRunId, activeRunCoinSignature]);

  const runsById = useMemo(() => {
    const map: Record<string, VaultRun> = { ...extraRunsById };
    for (const run of runs) {
      map[run.id] = run;
    }
    if (activeRun && !activeRun.isSimulated) {
      map[activeRun.id] = activeRun;
    }
    return map;
  }, [extraRunsById, runs, activeRun]);

  const matchesRunModeFilter = useCallback(
    (runId: string): boolean => {
      if (modeFilter === 'all') return true;
      const run = runsById[runId];
      const effectiveMode =
        run?.runMode ?? (run?.vaultCode?.startsWith('BETA-') ? 'beta' : 'real');
      return effectiveMode === modeFilter;
    },
    [modeFilter, runsById],
  );

  // Scope data strictly to activeRun when Active Vault preset is selected, plus Real/Beta slice
  const scopedGiftsInPeriod = useMemo(() => {
    const base =
      preset !== 'active_vault'
        ? giftsInPeriod
        : activeRun
          ? giftsInPeriod.filter((g) => g.vaultRunId === activeRun.id)
          : [];
    return base.filter((g) => matchesRunModeFilter(g.vaultRunId));
  }, [preset, activeRun, giftsInPeriod, matchesRunModeFilter]);

  const scopedPayouts = useMemo(() => {
    const base =
      preset !== 'active_vault'
        ? payouts
        : activeRun
          ? payouts.filter((p) => p.vaultRunId === activeRun.id)
          : [];
    return base.filter((p) => matchesRunModeFilter(p.vaultRunId));
  }, [preset, activeRun, payouts, matchesRunModeFilter]);

  const scopedRuns = useMemo(() => {
    const base =
      preset !== 'active_vault'
        ? runs
        : activeRun
          ? (() => {
              const matching = runs.filter((r) => r.id === activeRun.id);
              return matching.length > 0 ? matching : [activeRun];
            })()
          : [];
    return base.filter((r) => matchesRunModeFilter(r.id));
  }, [preset, activeRun, runs, matchesRunModeFilter]);

  // Build live projection settings from draft values when valid
  const draftProjectionSettings = useMemo(() => {
    const parsedFx = Number(fxRateInput);
    const parsedTax = percentInputToRate(taxRatePctInput);
    const parsedAcc = percentInputToRate(accRatePctInput);
    return {
      nzdPerUsd:
        Number.isFinite(parsedFx) && parsedFx > 0
          ? parsedFx
          : effectiveSettings.nzdPerUsd,
      exchangeYieldRate: EXCHANGE_YIELD_RATES[yieldMode],
      nzMarginalTaxRate:
        Number.isFinite(parsedTax) && parsedTax >= 0 && parsedTax <= 1
          ? parsedTax
          : effectiveSettings.nzMarginalTaxRate,
      nzAccLevyRate:
        Number.isFinite(parsedAcc) && parsedAcc >= 0 && parsedAcc <= 0.5
          ? parsedAcc
          : effectiveSettings.nzAccLevyRate,
    };
  }, [
    fxRateInput,
    yieldMode,
    taxRatePctInput,
    accRatePctInput,
    effectiveSettings,
  ]);

  const summaryEndIso = useMemo(() => {
    if (preset !== 'active_vault') {
      return resolvedRange.endIso;
    }
    return resolveActiveVaultSummaryEndIso({
      nowIso: activeVaultSnapNowIso,
      payouts: scopedPayouts,
      finalizedAt: activeRunFinalizedAt,
      archivedAt: activeRunArchivedAt,
    });
  }, [
    preset,
    resolvedRange.endIso,
    activeVaultSnapNowIso,
    scopedPayouts,
    activeRunFinalizedAt,
    activeRunArchivedAt,
  ]);

  // Operating expenses apply to date periods (Today / Month / Tax Year / Custom),
  // not to a single live vault's per-run margin.
  const periodOperatingExpenses = useMemo(
    () => (preset === 'active_vault' ? [] : operatingExpenses),
    [preset, operatingExpenses],
  );

  const summary = useMemo(
    () =>
      calculatePeriodIrdSummary({
        gifts: scopedGiftsInPeriod,
        payouts: scopedPayouts,
        operatingExpenses: periodOperatingExpenses,
        startIso: resolvedRange.startIso,
        endIso: summaryEndIso,
        marginalTaxRate: effectiveSettings.nzMarginalTaxRate,
        accLevyRate: effectiveSettings.nzAccLevyRate,
        allGiftsForGst: rolling12mGifts,
      }),
    [
      scopedGiftsInPeriod,
      scopedPayouts,
      periodOperatingExpenses,
      resolvedRange.startIso,
      summaryEndIso,
      effectiveSettings.nzMarginalTaxRate,
      effectiveSettings.nzAccLevyRate,
      rolling12mGifts,
    ],
  );

  const pendingPayoutStats = useMemo(() => {
    const startMs = Date.parse(resolvedRange.startIso);
    const endMs = Date.parse(summaryEndIso);
    const pending = scopedPayouts.filter((p) => {
      if (p.status !== 'pending') return false;
      if (preset === 'active_vault') return true;
      const createdMs = Date.parse(p.createdAt);
      return !Number.isNaN(createdMs) && createdMs >= startMs && createdMs <= endMs;
    });
    const totalNzd = round2(
      pending.reduce((sum, p) => sum + p.estSwapNzd, 0),
    );
    return { count: pending.length, totalNzd };
  }, [scopedPayouts, resolvedRange.startIso, summaryEndIso, preset]);

  const realizedPayoutsForCsv = useMemo(
    () =>
      filterRealizedPayoutsForCsv({
        preset,
        payouts: scopedPayouts,
        startIso: resolvedRange.startIso,
        endIso: summaryEndIso,
      }),
    [preset, scopedPayouts, resolvedRange.startIso, summaryEndIso],
  );

  const sortedTiers = useMemo(() => {
    const base = tiers.length > 0 ? tiers : Object.values(DEFAULT_TIERS);
    return [...base].sort((a, b) => a.sortOrder - b.sortOrder);
  }, [tiers]);

  const tierProjections = useMemo(
    () =>
      sortedTiers.map((tier) => ({
        tier,
        projection: calculateTierProjection(tier, draftProjectionSettings),
      })),
    [sortedTiers, draftProjectionSettings],
  );

  const gstSeverity = classifyGstSeverity(summary.gstThresholdPct);
  const gstBarWidth = Math.min(100, Math.max(0, summary.gstThresholdPct));

  const gstVisual =
    gstSeverity === 'critical'
      ? {
          barClass: 'bg-gradient-to-r from-red-600 to-rose-400',
          badgeClass: 'border-red-500/50 bg-red-500/15 text-red-300',
          badgeLabel: '>= 90% Critical — NZ$60k GST Threshold',
        }
      : gstSeverity === 'warn'
        ? {
            barClass: 'bg-gradient-to-r from-amber-500 to-yellow-400',
            badgeClass: 'border-amber-500/50 bg-amber-500/15 text-amber-300',
            badgeLabel: '>= 75% Warning — Approaching NZ$60k GST',
          }
        : {
            barClass: 'bg-gradient-to-r from-blue-500 to-emerald-400',
            badgeClass: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
            badgeLabel: 'Below 75% Threshold',
          };

  const handleSaveSettings = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setSettingsFeedback(null);

    const nzdPerUsd = Number(fxRateInput);
    if (!Number.isFinite(nzdPerUsd) || nzdPerUsd <= 0 || nzdPerUsd > 20) {
      setSettingsFeedback({
        type: 'err',
        text: 'NZD / USD FX Rate must be a positive number.',
      });
      return;
    }

    const nzMarginalTaxRate = percentInputToRate(taxRatePctInput);
    if (
      !Number.isFinite(nzMarginalTaxRate) ||
      nzMarginalTaxRate < 0 ||
      nzMarginalTaxRate > 1
    ) {
      setSettingsFeedback({
        type: 'err',
        text: 'NZ Marginal Tax Rate (%) must be between 0 and 100.',
      });
      return;
    }

    const nzAccLevyRate = percentInputToRate(accRatePctInput);
    if (
      !Number.isFinite(nzAccLevyRate) ||
      nzAccLevyRate < 0 ||
      nzAccLevyRate > 0.5
    ) {
      setSettingsFeedback({
        type: 'err',
        text: 'NZ ACC Levy Rate (%) must be between 0 and 50.',
      });
      return;
    }

    const overtimeDurationSec = Number(overtimeSecInput);
    if (
      !Number.isInteger(overtimeDurationSec) ||
      overtimeDurationSec < 10 ||
      overtimeDurationSec > 3600
    ) {
      setSettingsFeedback({
        type: 'err',
        text: 'Overtime Snipe War Duration must be a whole number from 10 to 3600 seconds.',
      });
      return;
    }

    setSavingSettings(true);
    try {
      const saved = await updateAdminSettings({
        nzdPerUsd,
        exchangeYieldMode: yieldMode,
        exchangeYieldRate: EXCHANGE_YIELD_RATES[yieldMode],
        nzMarginalTaxRate,
        nzAccLevyRate,
        overtimeDurationSec,
        autoRolloverNextVault: autoRollover,
        allowSameUserDoubleWin: allowDoubleWin,
      });
      setIsDirty(false);
      syncFormFromSettings(saved);
      setSettingsFeedback({
        type: 'ok',
        text: 'Saved NZ accounting & gameplay settings to Supabase.',
      });
      await onSettingsUpdated();
    } catch (err) {
      setSettingsFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to save admin settings.',
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const fileSlug = `${preset}-${getNzTodayDateString()}`;

  const handleDownloadVaultPnl = () => {
    const csv = buildVaultPnlCsv(scopedRuns, scopedPayouts);
    downloadCsvFile(`vaultdrop-vault-pnl-${fileSlug}.csv`, csv);
  };

  const handleDownloadWinnerExpense = () => {
    const csv = buildWinnerExpenseCsv(realizedPayoutsForCsv, runsById);
    downloadCsvFile(`vaultdrop-winner-expenses-${fileSlug}.csv`, csv);
  };

  const handleDownloadGiftIncome = () => {
    const csv = buildGiftIncomeCsv(scopedGiftsInPeriod, runsById);
    downloadCsvFile(`vaultdrop-gift-income-${fileSlug}.csv`, csv);
  };

  const handleDownloadOperatingExpenses = () => {
    const csv = buildOperatingExpenseCsv(operatingExpenses);
    downloadCsvFile(`vaultdrop-operating-expenses-${fileSlug}.csv`, csv);
  };

  const expensePreview = useMemo(() => {
    const amount = Number(expAmount);
    const fx = expCurrency === 'USD' ? Number(expFx) : 1;
    const pct = Number(expBizPct);
    if (
      !Number.isFinite(amount) ||
      amount <= 0 ||
      !Number.isFinite(fx) ||
      fx <= 0 ||
      !Number.isFinite(pct) ||
      pct <= 0 ||
      pct > 100
    ) {
      return null;
    }
    return computeOperatingExpenseAmounts({
      currency: expCurrency,
      originalAmount: amount,
      fxNzdPerUsd: fx,
      businessUsePct: pct,
    });
  }, [expAmount, expCurrency, expFx, expBizPct]);

  const displayedOperatingExpenseTotals = useMemo(() => {
    const grossNzd = round2(
      operatingExpenses.reduce((sum, e) => sum + e.amountNzd, 0),
    );
    const deductibleNzd = round2(
      operatingExpenses.reduce((sum, e) => sum + e.deductibleNzd, 0),
    );
    return { grossNzd, deductibleNzd };
  }, [operatingExpenses]);

  const applyExpensePreset = (item: ExpenseQuickPreset) => {
    setExpCategory(item.category);
    setExpVendor(item.vendor);
    setExpDescription(item.description);
    setExpCurrency(item.currency);
    setExpFx(item.currency === 'USD' ? String(effectiveSettings.nzdPerUsd) : '1');
    setExpBizPct(item.businessUsePct);
    setExpGstIncluded(item.gstIncluded);
    setExpenseFeedback(null);
  };

  const handleSaveExpense = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setExpenseFeedback(null);

    const originalAmount = Number(expAmount);
    const fxNzdPerUsd = expCurrency === 'USD' ? Number(expFx) : 1;
    const businessUsePct = Number(expBizPct);

    const check = validateOperatingExpenseInput({
      incurredOn: expDate,
      category: expCategory,
      vendor: expVendor,
      description: expDescription,
      currency: expCurrency,
      originalAmount,
      fxNzdPerUsd,
      businessUsePct,
    });
    if (!check.ok) {
      setExpenseFeedback({ type: 'err', text: check.error });
      return;
    }

    setSavingExpense(true);
    try {
      const created = await createOperatingExpense({
        incurredOn: expDate,
        category: expCategory,
        vendor: expVendor,
        description: expDescription,
        currency: expCurrency,
        originalAmount,
        fxNzdPerUsd,
        businessUsePct,
        gstIncluded: expGstIncluded,
        invoiceRef: expInvoiceRef || null,
        notes: expNotes || null,
      });
      setExpAmount('');
      setExpInvoiceRef('');
      setExpNotes('');
      setExpenseFeedback({
        type: 'ok',
        text: `Recorded ${created.vendor} (${formatNzd(created.deductibleNzd)} deductible).`,
      });
      await loadAccounting(true);
    } catch (err) {
      setExpenseFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to record operating expense.',
      });
    } finally {
      setSavingExpense(false);
    }
  };

  const handleDeleteExpense = async (expenseId: string) => {
    setDeletingExpenseId(expenseId);
    setExpenseFeedback(null);
    try {
      await deleteOperatingExpense(expenseId);
      setConfirmDeleteExpenseId(null);
      setExpenseFeedback({
        type: 'ok',
        text: 'Deleted operating expense entry.',
      });
      await loadAccounting(true);
    } catch (err) {
      setExpenseFeedback({
        type: 'err',
        text:
          err instanceof Error
            ? err.message
            : 'Failed to delete operating expense.',
      });
    } finally {
      setDeletingExpenseId(null);
    }
  };

  const combinedTaxPct =
    Math.round(
      (effectiveSettings.nzMarginalTaxRate + effectiveSettings.nzAccLevyRate) *
        10000,
    ) / 100;

  return (
    <div className="space-y-5">
      {/* Period Selector Header */}
      <section className="rounded-xl border border-[#252a38] bg-[#13161f] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {PERIOD_PILLS.map((pill) => {
              const active = preset === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setPreset(pill.id)}
                  className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                    active
                      ? 'border-blue-500 bg-blue-600 text-white'
                      : 'border-[#252a38] bg-[#10131b] text-[#9aa3b5] hover:border-[#363e52] hover:text-[#f3f5f9]'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
            <span className="mx-1 h-4 w-px bg-[#252a38]" />
            {MODE_FILTER_PILLS.map((pill) => {
              const active = modeFilter === pill.id;
              return (
                <button
                  key={pill.id}
                  type="button"
                  onClick={() => setModeFilter(pill.id)}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                    active
                      ? pill.id === 'beta'
                        ? 'border-sky-500 bg-sky-600/25 text-sky-200'
                        : 'border-emerald-500/60 bg-emerald-600/20 text-emerald-200'
                      : 'border-[#252a38] bg-[#10131b] text-[#9aa3b5] hover:border-[#363e52]'
                  }`}
                >
                  {pill.label}
                </button>
              );
            })}
          </div>

          <button
            type="button"
            disabled={loading || refreshing}
            onClick={() => void loadAccounting(true)}
            className="rounded-lg border border-[#252a38] bg-[#191d28] hover:border-[#363e52] px-3 py-1.5 text-xs font-semibold text-[#f3f5f9] disabled:opacity-50 cursor-pointer"
          >
            {refreshing ? 'Reloading…' : 'Reload Ledger'}
          </button>
        </div>

        {preset === 'custom' && (
          <div className="flex flex-wrap items-center gap-3 pt-1">
            <label className="flex items-center gap-2 text-xs text-[#9aa3b5]">
              <span>From (NZT)</span>
              <input
                type="date"
                value={customStartDate}
                onChange={(e) => setCustomStartDate(e.target.value)}
                className="rounded-lg border border-[#252a38] bg-[#10131b] px-2.5 py-1.5 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
              />
            </label>
            <label className="flex items-center gap-2 text-xs text-[#9aa3b5]">
              <span>To (NZT)</span>
              <input
                type="date"
                value={customEndDate}
                onChange={(e) => setCustomEndDate(e.target.value)}
                className="rounded-lg border border-[#252a38] bg-[#10131b] px-2.5 py-1.5 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
              />
            </label>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-[#6c7589] border-t border-[#252a38] pt-2.5">
          <span>
            Active Window:{' '}
            <strong className="text-[#9aa3b5]">{resolvedRange.label}</strong>
          </span>
          <span>
            Real ledger only — <code className="font-mono">[SIM]</code> runs &{' '}
            <code className="font-mono">void</code> payouts strictly excluded
          </span>
        </div>
      </section>

      {dataError && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200"
        >
          {dataError}
        </div>
      )}

      {/* IRD Accounting KPI Cards: Income & Expenses (4) + Net & Tax (3) */}
      <section className="space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="rounded-xl border border-[#252a38] bg-[#13161f] p-4 space-y-1">
            <div className="text-xs font-medium text-[#9aa3b5]">
              Coins In (Main / OT)
            </div>
            <div className="text-2xl font-bold text-[#f3f5f9] tabular-nums">
              {loading ? '…' : summary.totalCoinsIn.toLocaleString('en-US')}
            </div>
            <div className="text-[11px] text-[#6c7589] tabular-nums">
              Main: {summary.coinsInMain.toLocaleString('en-US')} · OT:{' '}
              {summary.coinsInOt.toLocaleString('en-US')}
            </div>
          </div>

          <div className="rounded-xl border border-[#252a38] bg-[#13161f] p-4 space-y-1">
            <div className="text-xs font-medium text-[#9aa3b5]">
              Gross Creator Rewards (NZD)
            </div>
            <div className="text-2xl font-bold text-[#f3f5f9] tabular-nums">
              {loading ? '…' : formatNzd(summary.grossNzd)}
            </div>
            <div className="text-[11px] text-[#6c7589] tabular-nums">
              {formatUsd(summary.grossUsd)} USD ·{' '}
              {summary.giftCount.toLocaleString('en-US')} gifts (per-gift FX)
            </div>
          </div>

          <div className="rounded-xl border border-[#252a38] bg-[#13161f] p-4 space-y-1">
            <div className="text-xs font-medium text-[#9aa3b5]">
              Realized Prize Expenses (NZD)
            </div>
            <div className="text-2xl font-bold text-[#f3f5f9] tabular-nums">
              {loading ? '…' : formatNzd(summary.realizedPrizeExpenseNzd)}
            </div>
            <div className="text-[11px] text-[#6c7589] tabular-nums">
              Pending est: {formatNzd(pendingPayoutStats.totalNzd)} (
              {pendingPayoutStats.count} pending) · {summary.payoutCount} gifted
            </div>
          </div>

          <div className="rounded-xl border border-[#252a38] bg-[#13161f] p-4 space-y-1">
            <div className="text-xs font-medium text-[#9aa3b5]">
              Operating Expenses (Deductible)
            </div>
            <div className="text-2xl font-bold text-sky-300 tabular-nums">
              {loading ? '…' : formatNzd(summary.operatingExpenseNzd)}
            </div>
            <div className="text-[11px] text-[#6c7589] tabular-nums">
              {preset === 'active_vault'
                ? 'Excluded from single-vault P&L'
                : `${summary.operatingExpenseCount} recorded bill${summary.operatingExpenseCount === 1 ? '' : 's'} (APIs, SaaS, gear)`}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="rounded-xl border border-[#252a38] bg-[#13161f] p-4 space-y-1">
            <div className="text-xs font-medium text-[#9aa3b5]">
              Pre-Tax Net Profit (NZD)
            </div>
            <div className="text-2xl font-bold text-[#f3f5f9] tabular-nums">
              {loading ? '…' : formatNzd(summary.preTaxNetNzd)}
            </div>
            <div className="text-[11px] text-[#6c7589]">
              Gross NZD minus prize &amp; operating expenses
            </div>
          </div>

          <div className="rounded-xl border border-[#252a38] bg-[#13161f] p-4 space-y-1">
            <div className="text-xs font-medium text-[#9aa3b5]">
              NZ Tax + ACC Set-Aside (NZD)
            </div>
            <div className="text-2xl font-bold text-amber-300 tabular-nums">
              {loading ? '…' : formatNzd(summary.taxReserveNzd)}
            </div>
            <div className="text-[11px] text-[#6c7589] tabular-nums">
              Combined {combinedTaxPct}% (
              {rateToPercentString(effectiveSettings.nzMarginalTaxRate)}% Tax +{' '}
              {rateToPercentString(effectiveSettings.nzAccLevyRate)}% ACC)
            </div>
          </div>

          <div
            className={`rounded-xl border bg-[#13161f] p-4 space-y-1 ${
              summary.afterTaxProfitNzd >= 0
                ? 'border-emerald-500/40'
                : 'border-red-500/40'
            }`}
          >
            <div className="text-xs font-medium text-[#9aa3b5]">
              Estimated After-Tax Profit (NZD)
            </div>
            <div
              className={`text-2xl font-bold tabular-nums ${
                summary.afterTaxProfitNzd >= 0
                  ? 'text-emerald-300'
                  : 'text-red-300'
              }`}
            >
              {loading ? '…' : formatNzd(summary.afterTaxProfitNzd)}
            </div>
            <div className="text-[11px] text-[#6c7589]">
              Pre-tax net profit minus NZ Tax + ACC set-aside
            </div>
          </div>
        </div>
      </section>

      {/* Rolling 12-Month GST Threshold Meter */}
      <section className="rounded-xl border border-[#252a38] bg-[#13161f] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#f3f5f9]">
              Rolling 12-Month NZ GST Threshold Meter
            </h2>
            <p className="text-xs text-[#6c7589] mt-0.5">
              Gross real creator turnover over the trailing 12 months vs.{' '}
              <strong className="text-[#9aa3b5]">NZ$60,000</strong> IRD
              registration threshold
            </p>
          </div>
          <span
            className={`rounded-full border px-3 py-1 text-xs font-semibold ${gstVisual.badgeClass}`}
          >
            {gstVisual.badgeLabel}
          </span>
        </div>

        <div className="space-y-1.5">
          <div className="flex justify-between text-xs tabular-nums">
            <span className="text-[#9aa3b5]">
              Trailing 12m Gross Turnover:{' '}
              <strong className="text-[#f3f5f9]">
                {formatNzd(summary.rolling12mTurnoverNzd)}
              </strong>{' '}
              / {formatNzd(NZ_GST_THRESHOLD_NZD)}
            </span>
            <span className="font-bold text-[#f3f5f9]">
              {summary.gstThresholdPct.toFixed(1)}%
            </span>
          </div>
          <div className="h-3.5 w-full overflow-hidden rounded-full border border-[#252a38] bg-[#10131b]">
            <div
              className={`h-full transition-all duration-300 ${gstVisual.barClass}`}
              style={{ width: `${gstBarWidth}%` }}
            />
          </div>
        </div>

        <p className="text-[11px] text-[#9aa3b5] leading-relaxed border-t border-[#252a38] pt-2.5">
          <strong className="text-[#f3f5f9]">NZ IRD Rule Note:</strong> Mandatory
          GST registration applies once trailing 12-month gross creator turnover
          exceeds <strong>NZ$60,000</strong> (or is expected to in the next 12
          months). Because TikTok gifts & overseas winner prize swaps involve
          cross-border digital services, exported supplies / overseas payouts may
          be eligible for GST zero-rating once registered—retain the 3 IRD CSV
          audit files below and confirm treatment with a NZ chartered accountant.
        </p>
      </section>

      {/* 4 IRD CSV Exports */}
      <section className="rounded-xl border border-[#252a38] bg-[#13161f] p-5 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#f3f5f9]">
              NZ IRD Audit & Accounting CSV Exports
            </h2>
            <p className="text-xs text-[#6c7589] mt-0.5">
              RFC-4180 formula-sanitized CSVs strictly excluding simulated runs and
              void payouts
            </p>
          </div>
          <span className="text-[11px] text-[#6c7589] tabular-nums">
            {scopedRuns.length} runs · {realizedPayoutsForCsv.length} realized
            payouts · {scopedGiftsInPeriod.length} gifts ·{' '}
            {operatingExpenses.length} bills
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <button
            type="button"
            disabled={loading}
            onClick={handleDownloadVaultPnl}
            className="rounded-lg border border-[#252a38] bg-[#191d28] hover:border-blue-500/60 hover:bg-[#1e2433] px-4 py-2.5 text-xs font-semibold text-[#f3f5f9] transition-colors cursor-pointer disabled:opacity-50"
          >
            ⬇ Vault Run P&L Summary CSV
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={handleDownloadWinnerExpense}
            className="rounded-lg border border-[#252a38] bg-[#191d28] hover:border-blue-500/60 hover:bg-[#1e2433] px-4 py-2.5 text-xs font-semibold text-[#f3f5f9] transition-colors cursor-pointer disabled:opacity-50"
          >
            ⬇ Winner & Network Expense Proof CSV
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={handleDownloadGiftIncome}
            className="rounded-lg border border-[#252a38] bg-[#191d28] hover:border-blue-500/60 hover:bg-[#1e2433] px-4 py-2.5 text-xs font-semibold text-[#f3f5f9] transition-colors cursor-pointer disabled:opacity-50"
          >
            ⬇ Itemized Gift Income Audit CSV
          </button>

          <button
            type="button"
            disabled={loading}
            onClick={handleDownloadOperatingExpenses}
            className="rounded-lg border border-sky-500/35 bg-[#191d28] hover:border-sky-400/70 hover:bg-[#1e2433] px-4 py-2.5 text-xs font-semibold text-sky-200 transition-colors cursor-pointer disabled:opacity-50"
          >
            ⬇ Operating Expenses &amp; Bills CSV
          </button>
        </div>
      </section>

      {/* Operating Expenses & Tax-Deductible Bills */}
      <section className="rounded-xl border border-[#252a38] bg-[#13161f] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-[#f3f5f9]">
              Operating Expenses &amp; Deductible Business Bills
            </h2>
            <p className="text-xs text-[#6c7589] mt-0.5">
              Log Google Cloud / Gemini API bills, subscriptions, gear, and
              home-office % expenses. Deductible NZD automatically reduces Pre-Tax
              Net Profit &amp; Tax Set-Aside for date periods.
            </p>
          </div>
          <div className="text-right text-xs tabular-nums">
            <div className="text-[#9aa3b5]">
              {preset === 'active_vault'
                ? 'NZ Tax Year Bills Total'
                : 'Period Deductible Total'}
            </div>
            <div className="text-base font-bold text-sky-300">
              {formatNzd(displayedOperatingExpenseTotals.deductibleNzd)}
            </div>
          </div>
        </div>

        {/* Quick-fill presets */}
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="text-[11px] font-medium text-[#6c7589] mr-1">
            Quick Fill:
          </span>
          {EXPENSE_QUICK_PRESETS.map((item) => (
            <button
              key={item.label}
              type="button"
              onClick={() => applyExpensePreset(item)}
              className="rounded-md border border-[#252a38] bg-[#10131b] hover:border-sky-500/50 hover:text-sky-200 px-2.5 py-1 text-[11px] font-medium text-[#9aa3b5] transition-colors cursor-pointer"
            >
              + {item.label}
            </button>
          ))}
        </div>

        {expenseFeedback && (
          <div
            className={`rounded-lg border px-3.5 py-2 text-xs font-medium ${
              expenseFeedback.type === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                : 'border-red-500/40 bg-red-500/10 text-red-200'
            }`}
          >
            {expenseFeedback.text}
          </div>
        )}

        <form
          onSubmit={handleSaveExpense}
          className="rounded-lg border border-[#252a38] bg-[#10131b] p-4 space-y-3"
        >
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <label className="block">
              <span className="block text-[11px] text-[#9aa3b5] mb-1">
                Invoice Date (NZT)
              </span>
              <input
                type="date"
                required
                value={expDate}
                onChange={(e) => setExpDate(e.target.value)}
                className="w-full rounded-lg border border-[#252a38] bg-[#13161f] px-2.5 py-1.5 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block lg:col-span-2">
              <span className="block text-[11px] text-[#9aa3b5] mb-1">
                Category
              </span>
              <select
                value={expCategory}
                onChange={(e) =>
                  setExpCategory(e.target.value as ExpenseCategory)
                }
                className="w-full rounded-lg border border-[#252a38] bg-[#13161f] px-2.5 py-1.5 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
              >
                {EXPENSE_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>

            <label className="block lg:col-span-3">
              <span className="block text-[11px] text-[#9aa3b5] mb-1">
                Vendor / Supplier
              </span>
              <input
                type="text"
                required
                placeholder="e.g. Google Cloud / Gemini API"
                value={expVendor}
                onChange={(e) => setExpVendor(e.target.value)}
                className="w-full rounded-lg border border-[#252a38] bg-[#13161f] px-2.5 py-1.5 text-xs text-[#f3f5f9] placeholder:text-[#555e72] focus:border-blue-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3">
            <label className="block lg:col-span-2">
              <span className="block text-[11px] text-[#9aa3b5] mb-1">
                Description
              </span>
              <input
                type="text"
                required
                placeholder="e.g. Monthly Gemini API & TTS invoice"
                value={expDescription}
                onChange={(e) => setExpDescription(e.target.value)}
                className="w-full rounded-lg border border-[#252a38] bg-[#13161f] px-2.5 py-1.5 text-xs text-[#f3f5f9] placeholder:text-[#555e72] focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-[11px] text-[#9aa3b5] mb-1">
                Currency
              </span>
              <select
                value={expCurrency}
                onChange={(e) => {
                  const next = e.target.value as ExpenseCurrency;
                  setExpCurrency(next);
                  setExpFx(
                    next === 'USD' ? String(effectiveSettings.nzdPerUsd) : '1',
                  );
                }}
                className="w-full rounded-lg border border-[#252a38] bg-[#13161f] px-2.5 py-1.5 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
              >
                <option value="NZD">NZD (NZ$)</option>
                <option value="USD">USD ($)</option>
              </select>
            </label>

            <label className="block">
              <span className="block text-[11px] text-[#9aa3b5] mb-1">
                Amount ({expCurrency})
              </span>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                placeholder="0.00"
                value={expAmount}
                onChange={(e) => setExpAmount(e.target.value)}
                className="w-full rounded-lg border border-[#252a38] bg-[#13161f] px-2.5 py-1.5 text-xs text-[#f3f5f9] tabular-nums focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-[11px] text-[#9aa3b5] mb-1">
                FX (NZD/USD)
              </span>
              <input
                type="number"
                step="0.0001"
                min="0.01"
                disabled={expCurrency === 'NZD'}
                value={expCurrency === 'NZD' ? '1.0000' : expFx}
                onChange={(e) => setExpFx(e.target.value)}
                className="w-full rounded-lg border border-[#252a38] bg-[#13161f] px-2.5 py-1.5 text-xs text-[#f3f5f9] tabular-nums disabled:opacity-50 focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-[11px] text-[#9aa3b5] mb-1">
                Business Use (%)
              </span>
              <input
                type="number"
                step="1"
                min="1"
                max="100"
                required
                value={expBizPct}
                onChange={(e) => setExpBizPct(e.target.value)}
                className="w-full rounded-lg border border-[#252a38] bg-[#13161f] px-2.5 py-1.5 text-xs text-[#f3f5f9] tabular-nums focus:border-blue-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
            <label className="block lg:col-span-2">
              <span className="block text-[11px] text-[#9aa3b5] mb-1">
                Invoice / Receipt Ref (optional)
              </span>
              <input
                type="text"
                placeholder="e.g. GCP-2026-12 or receipt filename"
                value={expInvoiceRef}
                onChange={(e) => setExpInvoiceRef(e.target.value)}
                className="w-full rounded-lg border border-[#252a38] bg-[#13161f] px-2.5 py-1.5 text-xs text-[#f3f5f9] placeholder:text-[#555e72] focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block lg:col-span-2">
              <span className="block text-[11px] text-[#9aa3b5] mb-1">
                Notes (optional)
              </span>
              <input
                type="text"
                placeholder="e.g. Paid via NZ Visa ending 1234"
                value={expNotes}
                onChange={(e) => setExpNotes(e.target.value)}
                className="w-full rounded-lg border border-[#252a38] bg-[#13161f] px-2.5 py-1.5 text-xs text-[#f3f5f9] placeholder:text-[#555e72] focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-2 text-xs text-[#f3f5f9] cursor-pointer pb-1.5">
              <input
                type="checkbox"
                checked={expGstIncluded}
                onChange={(e) => setExpGstIncluded(e.target.checked)}
                className="h-4 w-4 rounded border-[#252a38] bg-[#13161f] accent-blue-500"
              />
              <span>NZ 15% GST Incl.</span>
            </label>

            <div className="flex items-center justify-end gap-2">
              <button
                type="submit"
                disabled={savingExpense}
                className="w-full rounded-lg bg-sky-600 hover:bg-sky-500 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                {savingExpense ? 'Saving…' : '+ Add Expense'}
              </button>
            </div>
          </div>

          {expensePreview && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[#252a38] pt-2.5 text-[11px] tabular-nums text-[#9aa3b5]">
              <span>
                Gross Converted:{' '}
                <strong className="text-[#f3f5f9]">
                  {formatNzd(expensePreview.amountNzd)}
                </strong>
                {expCurrency === 'USD' && (
                  <span className="text-[#6c7589]">
                    {' '}
                    (FX {expensePreview.fxNzdPerUsd.toFixed(4)})
                  </span>
                )}
              </span>
              <span>
                Claimable NZ IRD Deduction ({expBizPct}%):{' '}
                <strong className="text-sky-300">
                  {formatNzd(expensePreview.deductibleNzd)}
                </strong>
              </span>
            </div>
          )}
        </form>

        {/* Expense Ledger Table */}
        <div className="overflow-x-auto rounded-lg border border-[#252a38]">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#252a38] bg-[#10131b] text-[11px] font-semibold uppercase tracking-wider text-[#6c7589]">
                <th className="py-2.5 px-3">Date (NZT)</th>
                <th className="py-2.5 px-3">Category</th>
                <th className="py-2.5 px-3">Vendor &amp; Description</th>
                <th className="py-2.5 px-3 text-right">Billed</th>
                <th className="py-2.5 px-3 text-right">Biz %</th>
                <th className="py-2.5 px-3 text-right">Deductible NZD</th>
                <th className="py-2.5 px-3">Receipt Ref</th>
                <th className="py-2.5 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#252a38] text-xs">
              {operatingExpenses.length === 0 ? (
                <tr>
                  <td
                    colSpan={8}
                    className="py-6 px-4 text-center text-xs text-[#6c7589]"
                  >
                    No operating expenses recorded in this window yet. Use the
                    quick-fill buttons above to log Google Cloud / Gemini API
                    bills, subscriptions, or gear.
                  </td>
                </tr>
              ) : (
                operatingExpenses.map((exp) => (
                  <tr key={exp.id} className="hover:bg-[#191d28]/50">
                    <td className="py-2.5 px-3 font-mono text-[11px] text-[#9aa3b5] whitespace-nowrap">
                      {exp.incurredOn}
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span className="rounded border border-[#2c3345] bg-[#191d28] px-2 py-0.5 text-[10px] font-semibold text-[#c7cfdf]">
                        {EXPENSE_CATEGORY_LABELS[exp.category] ?? exp.category}
                      </span>
                    </td>
                    <td className="py-2.5 px-3">
                      <div className="font-semibold text-[#f3f5f9]">
                        {exp.vendor}
                      </div>
                      <div className="text-[11px] text-[#6c7589]">
                        {exp.description}
                        {exp.notes ? ` · ${exp.notes}` : ''}
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums whitespace-nowrap">
                      <div className="text-[#f3f5f9]">
                        {exp.currency === 'USD'
                          ? formatUsd(exp.originalAmount)
                          : formatNzd(exp.originalAmount)}
                      </div>
                      {exp.currency === 'USD' && (
                        <div className="text-[10px] text-[#6c7589]">
                          {formatNzd(exp.amountNzd)} @ {exp.fxNzdPerUsd}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right tabular-nums text-[#9aa3b5] whitespace-nowrap">
                      {exp.businessUsePct}%
                    </td>
                    <td className="py-2.5 px-3 text-right font-bold text-sky-300 tabular-nums whitespace-nowrap">
                      {formatNzd(exp.deductibleNzd)}
                      {exp.gstIncluded && (
                        <span className="ml-1 text-[10px] font-normal text-[#6c7589]">
                          (GST)
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-[11px] font-mono text-[#9aa3b5] whitespace-nowrap">
                      {exp.invoiceRef ?? '—'}
                    </td>
                    <td className="py-2.5 px-3 text-right whitespace-nowrap">
                      {confirmDeleteExpenseId === exp.id ? (
                        <span className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={deletingExpenseId === exp.id}
                            onClick={() => void handleDeleteExpense(exp.id)}
                            className="rounded border border-red-500/50 bg-red-600/20 px-2 py-0.5 text-[11px] font-semibold text-red-200 hover:bg-red-600/35 cursor-pointer disabled:opacity-50"
                          >
                            {deletingExpenseId === exp.id ? '…' : 'Confirm'}
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteExpenseId(null)}
                            className="rounded border border-[#252a38] px-2 py-0.5 text-[11px] text-[#9aa3b5] hover:text-[#f3f5f9] cursor-pointer"
                          >
                            Cancel
                          </button>
                        </span>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteExpenseId(exp.id)}
                          className="rounded border border-[#252a38] hover:border-red-500/50 hover:text-red-300 px-2 py-0.5 text-[11px] text-[#9aa3b5] cursor-pointer"
                        >
                          Delete
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
            {operatingExpenses.length > 0 && (
              <tfoot>
                <tr className="border-t border-[#252a38] bg-[#10131b] text-xs font-bold tabular-nums">
                  <td colSpan={3} className="py-2.5 px-3 text-[#9aa3b5]">
                    Total ({operatingExpenses.length}{' '}
                    {operatingExpenses.length === 1 ? 'bill' : 'bills'})
                  </td>
                  <td className="py-2.5 px-3 text-right text-[#f3f5f9]">
                    {formatNzd(displayedOperatingExpenseTotals.grossNzd)}
                  </td>
                  <td className="py-2.5 px-3" />
                  <td className="py-2.5 px-3 text-right text-sky-300">
                    {formatNzd(displayedOperatingExpenseTotals.deductibleNzd)}
                  </td>
                  <td colSpan={2} className="py-2.5 px-3" />
                </tr>
              </tfoot>
            )}
          </table>
        </div>

        <p className="text-[11px] text-[#6c7589] leading-relaxed">
          <strong className="text-[#9aa3b5]">NZ IRD Record-Keeping Tip:</strong>{' '}
          Keep PDF/email receipts for every entry for at least{' '}
          <strong className="text-[#9aa3b5]">7 years</strong>. Only claim the
          business-use % for mixed personal/streaming bills, and note that
          single equipment purchases over{' '}
          <strong className="text-[#9aa3b5]">NZ$1,000</strong> generally need to
          be depreciated rather than expensed in full (confirm with a NZ
          accountant).
        </p>
      </section>

      {/* NZ Accounting & Gameplay Settings Card */}
      <section className="rounded-xl border border-[#252a38] bg-[#13161f] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#f3f5f9]">
              NZ Accounting & Gameplay Settings
            </h2>
            <p className="text-xs text-[#6c7589] mt-0.5">
              Persisted to singleton <code className="font-mono">admin_settings</code>{' '}
              row; edits live-preview in the Tier Margin Calculator below.
            </p>
          </div>
          {isDirty && (
            <span className="rounded-full border border-amber-500/40 bg-amber-500/15 px-2.5 py-0.5 text-[11px] font-semibold text-amber-300">
              Unsaved edits
            </span>
          )}
        </div>

        {settingsFeedback && (
          <div
            className={`rounded-lg border px-3.5 py-2 text-xs font-medium ${
              settingsFeedback.type === 'ok'
                ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
                : 'border-red-500/40 bg-red-500/10 text-red-200'
            }`}
          >
            {settingsFeedback.text}
          </div>
        )}

        <form onSubmit={handleSaveSettings} className="space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <label className="block">
              <span className="block text-xs text-[#9aa3b5] mb-1">
                NZD / USD FX Rate
              </span>
              <input
                type="number"
                step="0.01"
                min="0.01"
                required
                value={fxRateInput}
                onChange={(e) => {
                  setFxRateInput(e.target.value);
                  setIsDirty(true);
                }}
                className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] tabular-nums focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block lg:col-span-2">
              <span className="block text-xs text-[#9aa3b5] mb-1">
                Exchange Yield
              </span>
              <select
                value={yieldMode}
                onChange={(e) => {
                  setYieldMode(e.target.value as ExchangeYieldMode);
                  setIsDirty(true);
                }}
                className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
              >
                <option value="inapp">
                  In-App Exchange 470/$5 USD (0.47)
                </option>
                <option value="cashout_gst">
                  Cashout + NZ 15% GST 400/$5 USD (0.40)
                </option>
              </select>
            </label>

            <label className="block">
              <span className="block text-xs text-[#9aa3b5] mb-1">
                NZ Marginal Tax Rate (%)
              </span>
              <input
                type="number"
                step="0.01"
                min="0"
                max="100"
                required
                value={taxRatePctInput}
                onChange={(e) => {
                  setTaxRatePctInput(e.target.value);
                  setIsDirty(true);
                }}
                className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] tabular-nums focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="block">
              <span className="block text-xs text-[#9aa3b5] mb-1">
                NZ ACC Levy Rate (%)
              </span>
              <input
                type="number"
                step="0.01"
                min="0"
                max="50"
                required
                value={accRatePctInput}
                onChange={(e) => {
                  setAccRatePctInput(e.target.value);
                  setIsDirty(true);
                }}
                className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] tabular-nums focus:border-blue-500 focus:outline-none"
              />
            </label>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-center border-t border-[#252a38] pt-4">
            <label className="block">
              <span className="block text-xs text-[#9aa3b5] mb-1">
                Overtime Snipe War Duration (sec)
              </span>
              <input
                type="number"
                step="1"
                min="10"
                max="3600"
                required
                value={overtimeSecInput}
                onChange={(e) => {
                  setOvertimeSecInput(e.target.value);
                  setIsDirty(true);
                }}
                className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] tabular-nums focus:border-blue-500 focus:outline-none"
              />
            </label>

            <label className="flex items-center gap-2.5 text-xs text-[#f3f5f9] cursor-pointer pt-4 md:pt-5">
              <input
                type="checkbox"
                checked={autoRollover}
                onChange={(e) => {
                  setAutoRollover(e.target.checked);
                  setIsDirty(true);
                }}
                className="h-4 w-4 rounded border-[#252a38] bg-[#10131b] accent-blue-500"
              />
              <span>Auto-Rollover Next Vault</span>
            </label>

            <label className="flex items-center gap-2.5 text-xs text-[#f3f5f9] cursor-pointer pt-4 md:pt-5">
              <input
                type="checkbox"
                checked={allowDoubleWin}
                onChange={(e) => {
                  setAllowDoubleWin(e.target.checked);
                  setIsDirty(true);
                }}
                className="h-4 w-4 rounded border-[#252a38] bg-[#10131b] accent-blue-500"
              />
              <span>Allow Same User MVP + Final Blow</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2.5 pt-1">
            {isDirty && (
              <button
                type="button"
                disabled={savingSettings}
                onClick={() => {
                  syncFormFromSettings(effectiveSettings);
                  setIsDirty(false);
                  setSettingsFeedback(null);
                }}
                className="rounded-lg border border-[#252a38] bg-[#191d28] px-4 py-2 text-xs font-semibold text-[#9aa3b5] hover:text-[#f3f5f9] cursor-pointer"
              >
                Reset Draft
              </button>
            )}
            <button
              type="submit"
              disabled={savingSettings}
              className="rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-5 py-2 text-xs font-semibold text-white cursor-pointer"
            >
              {savingSettings ? 'Saving…' : 'Save Settings'}
            </button>
          </div>
        </form>
      </section>

      {/* Tier Margin Calculator Table */}
      <section className="rounded-xl border border-[#252a38] bg-[#13161f] overflow-hidden">
        <div className="p-5 border-b border-[#252a38] flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#f3f5f9]">
              Tier Margin Calculator
            </h2>
            <p className="text-xs text-[#6c7589] mt-0.5">
              Self-funding economics at crack (Target HP) using FX{' '}
              <strong className="text-[#9aa3b5]">
                {draftProjectionSettings.nzdPerUsd.toFixed(2)}
              </strong>{' '}
              and yield{' '}
              <strong className="text-[#9aa3b5]">
                {draftProjectionSettings.exchangeYieldRate.toFixed(2)}
              </strong>
            </p>
          </div>
          {tierProjections.some((item) => item.projection.isUnderfunded) && (
            <span className="rounded-full border border-red-500/50 bg-red-500/15 px-3 py-1 text-xs font-bold text-red-300">
              ⚠ One or more tiers are UNDERFUNDED under current settings
            </span>
          )}
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-[#252a38] bg-[#10131b] text-[11px] font-semibold uppercase tracking-wider text-[#6c7589]">
                <th className="py-3 px-4">Tier</th>
                <th className="py-3 px-3">MVP Prize</th>
                <th className="py-3 px-3">Final Blow</th>
                <th className="py-3 px-3 text-right">Network Budget</th>
                <th className="py-3 px-3 text-right">Total Coins Budget</th>
                <th className="py-3 px-3 text-right">Break-Even HP</th>
                <th className="py-3 px-3 text-right">Target HP</th>
                <th className="py-3 px-3 text-right">Pre-Tax Reserve (NZD)</th>
                <th className="py-3 px-4 text-right">Est. After-Tax (NZD)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#252a38] text-xs tabular-nums">
              {tierProjections.map(({ tier, projection }) => (
                <tr
                  key={tier.id}
                  className={
                    projection.isUnderfunded
                      ? 'bg-red-950/20 hover:bg-red-950/30'
                      : 'hover:bg-[#191d28]/50'
                  }
                >
                  <td className="py-3 px-4 font-semibold text-[#f3f5f9] whitespace-nowrap">
                    <div className="flex items-center gap-2">
                      <span>{tier.name}</span>
                      {projection.isUnderfunded && (
                        <span className="rounded border border-red-500/60 bg-red-500/20 px-1.5 py-0.5 text-[10px] font-bold uppercase text-red-300">
                          UNDERFUNDED
                        </span>
                      )}
                      {!tier.isActive && (
                        <span className="rounded border border-[#363e52] bg-[#191d28] px-1.5 py-0.5 text-[10px] text-[#6c7589]">
                          Inactive
                        </span>
                      )}
                    </div>
                  </td>

                  <td className="py-3 px-3 whitespace-nowrap">
                    <div className="text-[#f3f5f9]">{tier.prizeName}</div>
                    <div className="text-[11px] text-[#6c7589]">
                      {tier.mvpCoins.toLocaleString('en-US')} coins
                    </div>
                  </td>

                  <td className="py-3 px-3 whitespace-nowrap">
                    <div className="text-[#f3f5f9]">{tier.finalName}</div>
                    <div className="text-[11px] text-[#6c7589]">
                      {tier.finalCoins.toLocaleString('en-US')} coins
                    </div>
                  </td>

                  <td className="py-3 px-3 text-right text-[#9aa3b5]">
                    {tier.netCoins.toLocaleString('en-US')}
                  </td>

                  <td className="py-3 px-3 text-right font-medium text-[#f3f5f9]">
                    {projection.coinsBudget.toLocaleString('en-US')}
                  </td>

                  <td className="py-3 px-3 text-right text-[#9aa3b5]">
                    {projection.breakevenHp.toLocaleString('en-US')}
                  </td>

                  <td className="py-3 px-3 text-right font-semibold text-[#f3f5f9]">
                    {projection.targetHp.toLocaleString('en-US')}
                  </td>

                  <td
                    className={`py-3 px-3 text-right font-semibold ${
                      projection.preTaxNetNzd < 0
                        ? 'text-red-300'
                        : 'text-[#f3f5f9]'
                    }`}
                  >
                    {formatNzd(projection.preTaxNetNzd)}
                  </td>

                  <td
                    className={`py-3 px-4 text-right font-bold ${
                      projection.afterTaxProfitNzd < 0
                        ? 'text-red-300'
                        : 'text-emerald-300'
                    }`}
                  >
                    {formatNzd(projection.afterTaxProfitNzd)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
