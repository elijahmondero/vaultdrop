import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TIERS,
  buildGiftIncomeCsv,
  buildOperatingExpenseCsv,
  buildWinnerExpenseCsv,
  buildVaultPnlCsv,
  type VaultRun,
  type GiftEvent,
  type OperatingExpense,
  type WinnerPayout,
} from '../index.js';

describe('IRD CSV builders', () => {
  it('neutralizes formula prefixes and escapes commas/quotes/newlines while dropping simulated rows', () => {
    const gifts: GiftEvent[] = [
      {
        id: 'g1',
        idempotencyKey: 'k1',
        vaultRunId: 'r1',
        tiktokUserId: 'u1',
        handle: '=CMD("calc")',
        giftId: 1,
        giftName: 'Rose, "Red"\nSpecial',
        deltaCount: 1,
        unitCoins: 1,
        totalCoins: 1,
        phase: 'active',
        isSimulated: false,
        source: 'tiktok_connector',
        fxNzdPerUsdSnapshot: 1.86,
        occurredAt: '2026-12-06T10:00:00.000Z',
      },
      {
        id: 'g-formula-at',
        idempotencyKey: 'k3',
        vaultRunId: 'r1',
        tiktokUserId: 'u3',
        handle: '@SUM(A1:A2)',
        giftId: 2,
        giftName: '-Bad\tName',
        deltaCount: 1,
        unitCoins: 10,
        totalCoins: 10,
        phase: 'overtime',
        isSimulated: false,
        source: 'tikfinity',
        fxNzdPerUsdSnapshot: 1.86,
        occurredAt: '2026-12-06T10:01:00.000Z',
      },
      {
        id: 'g2',
        idempotencyKey: 'k2',
        vaultRunId: 'r1',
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
        occurredAt: '2026-12-06T10:00:00.000Z',
      },
    ];

    const csv = buildGiftIncomeCsv(gifts, {});
    expect(csv).toContain("'=CMD(\"\"calc\"\")");
    expect(csv).toContain('"Rose, ""Red""\nSpecial"');
    expect(csv).toContain("'@SUM(A1:A2)");
    expect(csv).toContain("'-Bad\tName");
    expect(csv).not.toContain('@Sim');
  });

  it('keeps clean TikTok handles readable and drops simulated rows cleanly', () => {
    const csv = buildGiftIncomeCsv(
      [
        {
          id: 'g1',
          idempotencyKey: 'k1',
          vaultRunId: 'r1',
          tiktokUserId: 'u1',
          handle: '@Kiwi_Live.99',
          giftId: 1,
          giftName: 'Rose',
          deltaCount: 1,
          unitCoins: 1,
          totalCoins: 1,
          phase: 'active',
          isSimulated: false,
          source: 'tiktok_connector',
          fxNzdPerUsdSnapshot: 1.86,
          occurredAt: '2026-12-06T10:00:00.000Z',
        },
        {
          id: 'g2',
          idempotencyKey: 'k2',
          vaultRunId: 'r1',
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
          occurredAt: '2026-12-06T10:00:00.000Z',
        },
      ],
      {},
    );
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain(',@Kiwi_Live.99,');
    expect(lines[1]).not.toContain("'@Kiwi_Live.99");
  });

  it('excludes void payouts from Winner Expense Proof CSV and neutralizes leading + in proofNote', () => {
    const payouts: WinnerPayout[] = [
      {
        id: 'p1',
        vaultRunId: 'r1',
        role: 'mvp',
        winnerHandle: '@Kiwi',
        winnerTiktokId: 'u1',
        prizeGiftName: 'TTU Banner',
        prizeCoins: 44999,
        status: 'verified',
        estSwapUsd: 478.71,
        estSwapNzd: 890.4,
        actualSwapUsd: 478.71,
        actualSwapNzd: 890.4,
        proofNote: '+VOD 01:22:10',
        giftedAt: '2026-12-06T11:00:00.000Z',
        createdAt: '2026-12-06T10:00:00.000Z',
      },
      {
        id: 'p2',
        vaultRunId: 'r1',
        role: 'final_blow',
        winnerHandle: '@Voided',
        winnerTiktokId: 'u2',
        prizeGiftName: 'Whale',
        prizeCoins: 2150,
        status: 'void',
        estSwapUsd: 22.87,
        estSwapNzd: 42.54,
        createdAt: '2026-12-06T10:00:00.000Z',
      },
    ];
    const csv = buildWinnerExpenseCsv(payouts, {});
    expect(csv).toContain('@Kiwi');
    expect(csv).toContain("'+VOD 01:22:10");
    expect(csv).not.toContain('@Voided');
  });

  it('builds Vault P&L Summary CSV excluding simulated runs and void payouts', () => {
    const runs: VaultRun[] = [
      {
        id: 'r-real',
        vaultCode: 'VD-001',
        tierId: 'galaxy',
        tierSnapshot: DEFAULT_TIERS.galaxy,
        status: 'completed',
        isSimulated: false,
        targetHp: 2600,
        damageDealt: 2600,
        overtimeCoins: 400,
        mvpHandle: '@Kiwi',
        mvpUserId: 'u1',
        mvpDamage: 1500,
        finalBlowHandle: '@Tui',
        finalBlowUserId: 'u2',
        finalBlowGiftName: 'Cap',
        finalBlowCoins: 99,
        fxNzdPerUsdSnapshot: 1.86,
        exchangeYieldSnapshot: 0.47,
        taxRateSnapshot: 0.346,
        startedAt: '2026-12-06T09:00:00.000Z',
        crackedAt: '2026-12-06T09:30:00.000Z',
        finalizedAt: '2026-12-06T09:33:00.000Z',
      },
      {
        id: 'r-sim',
        vaultCode: 'SIM-001',
        tierId: 'ttu',
        tierSnapshot: DEFAULT_TIERS.ttu,
        status: 'completed',
        isSimulated: true,
        targetHp: 123000,
        damageDealt: 123000,
        overtimeCoins: 0,
        mvpHandle: '@SimKing',
        mvpUserId: 'u9',
        mvpDamage: 123000,
        finalBlowHandle: '@SimKing',
        finalBlowUserId: 'u9',
        finalBlowGiftName: 'Whale',
        finalBlowCoins: 2150,
        fxNzdPerUsdSnapshot: 1.86,
        exchangeYieldSnapshot: 0.47,
        taxRateSnapshot: 0.346,
        startedAt: '2026-12-06T08:00:00.000Z',
        crackedAt: '2026-12-06T08:05:00.000Z',
        finalizedAt: '2026-12-06T08:06:00.000Z',
      },
    ];
    const payouts: WinnerPayout[] = [
      {
        id: 'p1',
        vaultRunId: 'r-real',
        role: 'mvp',
        winnerHandle: '@Kiwi',
        winnerTiktokId: 'u1',
        prizeGiftName: 'Galaxy',
        prizeCoins: 1000,
        status: 'gifted',
        estSwapUsd: 10.64,
        estSwapNzd: 19.79,
        actualSwapUsd: 10.64,
        actualSwapNzd: 19.79,
        giftedAt: '2026-12-06T10:00:00.000Z',
        createdAt: '2026-12-06T09:33:00.000Z',
      },
      {
        id: 'p2',
        vaultRunId: 'r-real',
        role: 'final_blow',
        winnerHandle: '@Tui',
        winnerTiktokId: 'u2',
        prizeGiftName: 'Cap',
        prizeCoins: 99,
        status: 'void',
        estSwapUsd: 1.05,
        estSwapNzd: 1.96,
        giftedAt: '2026-12-06T10:00:00.000Z',
        createdAt: '2026-12-06T09:33:00.000Z',
      },
    ];

    const csv = buildVaultPnlCsv(runs, payouts);
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('VD-001');
    // 3000 coins * 0.005 * 1.86 = 27.90 gross NZD, 19.79 expense -> 8.11 pre-tax net
    expect(lines[1]).toContain('27.90');
    expect(lines[1]).toContain('19.79');
    expect(lines[1]).toContain('8.11');
    expect(csv).not.toContain('SIM-001');
    expect(csv).not.toContain('@SimKing');
  });

  it('builds Operating Expenses CSV with formula sanitization and NZD/USD FX fields', () => {
    const expenses: OperatingExpense[] = [
      {
        id: 'exp-1',
        incurredOn: '2026-12-07',
        category: 'ai_api',
        vendor: 'Google Cloud / Gemini API',
        description: '=SUM(A1:A2) Monthly bill',
        currency: 'USD',
        originalAmount: 12.5,
        fxNzdPerUsd: 1.86,
        amountNzd: 23.25,
        businessUsePct: 100,
        deductibleNzd: 23.25,
        gstIncluded: false,
        invoiceRef: 'INV-2026-12',
        notes: '+Paid on business card',
        createdAt: '2026-12-07T02:00:00.000Z',
      },
    ];

    const csv = buildOperatingExpenseCsv(expenses);
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain('Deductible NZD');
    expect(lines[1]).toContain('Cloud & API Bills');
    expect(lines[1]).toContain("'=SUM(A1:A2) Monthly bill");
    expect(lines[1]).toContain("'+Paid on business card");
    expect(lines[1]).toContain('23.25');
    expect(lines[1]).toContain('INV-2026-12');
  });
});
