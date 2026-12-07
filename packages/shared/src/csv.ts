import { round2 } from './accounting.js';
import { CREATOR_USD_PER_COIN, EXPENSE_CATEGORY_LABELS } from './constants.js';
import type {
  GiftEvent,
  OperatingExpense,
  VaultRun,
  WinnerPayout,
} from './types.js';

const FORMULA_PREFIX_RE = /^[=+\-\t\r]/;
const CLEAN_HANDLE_RE = /^@[A-Za-z0-9._-]+$/;

type CsvCellValue =
  | string
  | number
  | { readonly fixedMoney: number }
  | null
  | undefined;

/**
 * Neutralize Excel/spreadsheet formula injection on string fields while keeping
 * clean TikTok handles (e.g. `@Kiwi`) readable, then apply RFC-4180 quoting.
 */
function formatCsvCell(value: CsvCellValue): string {
  if (value === null || value === undefined) return '';
  if (typeof value === 'number') {
    return Number.isFinite(value) ? String(value) : '';
  }
  if (typeof value === 'object' && 'fixedMoney' in value) {
    return Number.isFinite(value.fixedMoney)
      ? round2(value.fixedMoney).toFixed(2)
      : '';
  }

  let safe = String(value);
  if (
    FORMULA_PREFIX_RE.test(safe) ||
    (safe.startsWith('@') && !CLEAN_HANDLE_RE.test(safe))
  ) {
    safe = `'${safe}`;
  }

  if (/[,"\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function moneyCell(value: number): { readonly fixedMoney: number } {
  return { fixedMoney: value };
}

function buildCsvDocument(
  headers: string[],
  rows: CsvCellValue[][],
): string {
  const lines = [headers.map((h) => formatCsvCell(h)).join(',')];
  for (const row of rows) {
    lines.push(row.map((cell) => formatCsvCell(cell)).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * Build the per-vault NZ IRD P&L Summary CSV.
 * Excludes simulated runs and void/un-gifted payouts so totals match the Expense Proof CSV.
 */
export function buildVaultPnlCsv(
  runs: VaultRun[],
  payouts: WinnerPayout[],
): string {
  const payoutsByRun = new Map<string, WinnerPayout[]>();
  for (const payout of payouts) {
    if (payout.status === 'void' || !payout.giftedAt) continue;
    const list = payoutsByRun.get(payout.vaultRunId);
    if (list) {
      list.push(payout);
    } else {
      payoutsByRun.set(payout.vaultRunId, [payout]);
    }
  }

  const headers = [
    'Vault Code',
    'Vault Run ID',
    'Tier',
    'Status',
    'Started At (UTC)',
    'Cracked At (UTC)',
    'Finalized At (UTC)',
    'Main Coins',
    'Overtime Coins',
    'Total Coins In',
    'Gross USD',
    'FX (NZD/USD)',
    'Gross NZD',
    'Realized Prize Expense NZD',
    'Pre-Tax Net NZD',
    'Tax + ACC Reserve NZD',
    'After-Tax Profit NZD',
    'MVP Handle',
    'Final Blow Handle',
  ];

  const rows: CsvCellValue[][] = [];
  for (const run of runs) {
    if (run.isSimulated) continue;
    const totalCoinsIn = run.damageDealt + run.overtimeCoins;
    const grossUsd = round2(totalCoinsIn * CREATOR_USD_PER_COIN);
    const grossNzd = round2(
      totalCoinsIn * CREATOR_USD_PER_COIN * run.fxNzdPerUsdSnapshot,
    );

    const runPayouts = payoutsByRun.get(run.id) ?? [];
    const realizedExpenseNzd = round2(
      runPayouts.reduce(
        (sum, p) => sum + (p.actualSwapNzd ?? p.estSwapNzd),
        0,
      ),
    );
    const preTaxNetNzd = round2(grossNzd - realizedExpenseNzd);
    const taxReserveNzd = round2(
      Math.max(0, preTaxNetNzd) * Math.max(0, run.taxRateSnapshot),
    );
    const afterTaxProfitNzd = round2(preTaxNetNzd - taxReserveNzd);

    rows.push([
      run.vaultCode,
      run.id,
      run.tierSnapshot.name,
      run.status,
      run.startedAt,
      run.crackedAt ?? '',
      run.finalizedAt ?? '',
      run.damageDealt,
      run.overtimeCoins,
      totalCoinsIn,
      moneyCell(grossUsd),
      run.fxNzdPerUsdSnapshot,
      moneyCell(grossNzd),
      moneyCell(realizedExpenseNzd),
      moneyCell(preTaxNetNzd),
      moneyCell(taxReserveNzd),
      moneyCell(afterTaxProfitNzd),
      run.mvpHandle ?? '',
      run.finalBlowHandle ?? '',
    ]);
  }

  return buildCsvDocument(headers, rows);
}

/**
 * Build the Winner & Network Prize Expense Proof CSV.
 * Excludes void payouts and payouts linked to simulated runs.
 */
export function buildWinnerExpenseCsv(
  payouts: WinnerPayout[],
  runsById: Record<string, VaultRun>,
): string {
  const headers = [
    'Payout ID',
    'Created At (UTC)',
    'Gifted At (UTC)',
    'Verified At (UTC)',
    'Vault Code',
    'Vault Run ID',
    'Role',
    'Winner Handle',
    'Winner TikTok ID',
    'Prize Gift',
    'Prize Coins',
    'Status',
    'Est Swap USD',
    'Est Swap NZD',
    'Actual Swap USD',
    'Actual Swap NZD',
    'Deductible Swap NZD',
    'Proof Note',
  ];

  const rows: CsvCellValue[][] = [];
  for (const payout of payouts) {
    if (payout.status === 'void') continue;
    const run = runsById[payout.vaultRunId];
    if (run?.isSimulated) continue;

    const deductibleNzd = payout.actualSwapNzd ?? payout.estSwapNzd;
    rows.push([
      payout.id,
      payout.createdAt,
      payout.giftedAt ?? '',
      payout.verifiedAt ?? '',
      run?.vaultCode ?? '',
      payout.vaultRunId,
      payout.role,
      payout.winnerHandle,
      payout.winnerTiktokId ?? '',
      payout.prizeGiftName,
      payout.prizeCoins,
      payout.status,
      moneyCell(payout.estSwapUsd),
      moneyCell(payout.estSwapNzd),
      payout.actualSwapUsd != null ? moneyCell(payout.actualSwapUsd) : '',
      payout.actualSwapNzd != null ? moneyCell(payout.actualSwapNzd) : '',
      moneyCell(deductibleNzd),
      payout.proofNote ?? '',
    ]);
  }

  return buildCsvDocument(headers, rows);
}

/**
 * Build the Itemized Gift Income Audit CSV.
 * Excludes simulated gifts and gifts belonging to simulated runs.
 */
export function buildGiftIncomeCsv(
  gifts: GiftEvent[],
  runsById: Record<string, VaultRun>,
): string {
  const headers = [
    'Occurred At (UTC)',
    'Vault Code',
    'Vault Run ID',
    'Phase',
    'TikTok User ID',
    'Handle',
    'Gift ID',
    'Gift Name',
    'Delta Count',
    'Unit Coins',
    'Total Coins',
    'Gross USD',
    'FX (NZD/USD)',
    'Gross NZD',
    'Source',
    'Idempotency Key',
  ];

  const rows: CsvCellValue[][] = [];
  for (const gift of gifts) {
    if (gift.isSimulated) continue;
    const run = runsById[gift.vaultRunId];
    if (run?.isSimulated) continue;

    const grossUsd = gift.totalCoins * CREATOR_USD_PER_COIN;
    const grossNzd = grossUsd * gift.fxNzdPerUsdSnapshot;
    rows.push([
      gift.occurredAt,
      run?.vaultCode ?? '',
      gift.vaultRunId,
      gift.phase,
      gift.tiktokUserId,
      gift.handle,
      gift.giftId,
      gift.giftName,
      gift.deltaCount,
      gift.unitCoins,
      gift.totalCoins,
      moneyCell(grossUsd),
      gift.fxNzdPerUsdSnapshot,
      moneyCell(grossNzd),
      gift.source,
      gift.idempotencyKey,
    ]);
  }

  return buildCsvDocument(headers, rows);
}

/**
 * Build the NZ IRD Operating Expenses & Business Bills CSV.
 * Includes original currency, FX snapshot, business-use %, deductible NZD, and invoice ref.
 */
export function buildOperatingExpenseCsv(expenses: OperatingExpense[]): string {
  const headers = [
    'Expense ID',
    'Incurred Date (NZT)',
    'Category',
    'Vendor',
    'Description',
    'Currency',
    'Original Amount',
    'FX (NZD/USD)',
    'Gross NZD',
    'Business Use %',
    'Deductible NZD',
    'NZ GST Included',
    'Invoice / Receipt Ref',
    'Notes',
    'Recorded At (UTC)',
  ];

  const rows: CsvCellValue[][] = expenses.map((exp) => [
    exp.id,
    exp.incurredOn,
    EXPENSE_CATEGORY_LABELS[exp.category] ?? exp.category,
    exp.vendor,
    exp.description,
    exp.currency,
    moneyCell(exp.originalAmount),
    exp.fxNzdPerUsd,
    moneyCell(exp.amountNzd),
    exp.businessUsePct,
    moneyCell(exp.deductibleNzd),
    exp.gstIncluded ? 'Yes' : 'No',
    exp.invoiceRef ?? '',
    exp.notes ?? '',
    exp.createdAt,
  ]);

  return buildCsvDocument(headers, rows);
}
