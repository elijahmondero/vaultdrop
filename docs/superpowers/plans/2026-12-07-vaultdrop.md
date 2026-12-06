# VaultDrop Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build VaultDrop—a local 60fps 9:16 OBS TikTok Live Boss Vault game engine with SQLite WAL crash recovery and Supabase outbox sync, paired with a GitHub Pages-hosted Admin Portal for live observability, winner fulfillment, and after-tax NZ IRD accounting.

**Architecture:** Approach A monorepo (`packages/shared`, `apps/engine`, `apps/admin`, `supabase/migrations`). A local Node.js/TypeScript engine on the streaming Windows PC ingests TikTok Live gifts (primary `tiktok-live-connector`, fallback `TikFinity` WS, isolated `simulator` sandbox), commits every event synchronously to local SQLite (`node:sqlite` WAL) + outbox queue, pushes sub-5ms updates to a clean loopback-only 9:16 OBS Browser Source (`127.0.0.1:4100/overlay`), and syncs audit/accounting/heartbeat records to Supabase. A separate Vite/React Admin Portal deployed to GitHub Pages authenticates via Supabase Auth + RLS to manage live controls, winner payouts (`pending → gifted → verified | void`), observability alerts, and NZ IRD CSV exports.

**Tech Stack:** Node.js v22+ (built-in `node:sqlite`), TypeScript 5, npm workspaces, Vitest, `ws`, `tiktok-live-connector`, `@supabase/supabase-js`, React 19, Vite 6, Tailwind CSS 4, GitHub Actions (GitHub Pages).

**Spec:** `docs/superpowers/specs/2026-12-06-vaultdrop-design.md` (canonical visual/mechanics reference: `vaultdrop_prototype_from_remote.html`)

## Global Constraints

- Node.js v22+ on Windows (`node:sqlite` `DatabaseSync` in WAL mode; no native C++ compilation required).
- OBS overlay server binds strictly to `127.0.0.1` (default port `4100`) and exposes zero Supabase keys, zero accounting figures, and zero admin controls.
- All Supabase tables enforce RLS with zero `anon` policies; Admin Portal access requires authenticated `auth.uid()` present in `admin_users`; local engine uses `SUPABASE_SERVICE_ROLE_KEY` exclusively from gitignored `.env`.
- `is_simulated = true` events and runs are strictly isolated in a separate sandbox slot, blocked while live adapters are active, and excluded from all real IRD totals, GST turnover, and real winner payout queues.
- Exact 5 default tiers: `galaxy` (2,600 HP / 1,000 MVP / 99 Cap / 60 Net), `whale` (5,600 HP / 2,150 MVP / 199 Sunglasses / 150 Net), `interstellar` (26,000 HP / 10,000 MVP / 500 Money Gun / 800 Net), `lion` (78,000 HP / 29,999 MVP / 1,000 Galaxy / 2,500 Net), `ttu` (123,000 HP / 44,999 TTU Banner / 2,150 Whale / 4,851 Net).
- Exact exchange yields: `0.47` (`In-App Exchange 470 / $5 USD`) and `0.40` (`Cashout + NZ 15% GST 400 / $5 USD`); creator payout `0.005` USD/coin; default FX `1.86` NZD/USD; default NZ tax `0.33` + ACC `0.016`; NZ GST threshold `NZ$60,000` rolling 12 months.
- Exact 3-phase vault lifecycle: `active` (1 coin = 1 DMG) → at 0 HP lock `final_blow` immediately and enter `overtime` (`OVERTIME SNIPE WAR`, default `180s` live / `15s` simulator; MVP `#1` remains stealable; 100% of OT coins are extra margin) → `celebrate` (`6s` winner screen) → auto-rollover or manual gate.

## Review Focus

1. **Out-of-order or duplicate TikTok combo ticks (`repeatCount <= lastCount` or repeated `repeatEnd`)** must yield `deltaCount = 0` without corrupting HP or creating duplicate `gift_events` (tested in Task 4).
2. **CSV formula injection (`=`, `+`, `-`, `@` at start of field, or embedded commas/quotes/newlines)** in TikTok handles or `proof_note` must be safely quoted/neutralized in all 3 IRD CSV exports (tested in Task 1).
3. **NZ tax-year boundary (`31 Mar 23:59` → `1 Apr 00:00` `Pacific/Auckland`) and uncracked/partial vaults** must attribute gross income by `gift_events.occurred_at` with per-gift `fx_nzd_per_usd_snapshot` and realized expenses strictly by non-void `winner_payouts.gifted_at` (tested in Task 1).
4. **Local engine crash/restart mid-`overtime` Snipe War** must reload `phase`, `final_blow_handle`, raider totals, and compute remaining overtime from `cracked_at` (finalizing immediately if elapsed offline) without losing pending `sync_outbox` rows (tested in Task 3 & Task 4).
5. **OBS overlay leak check** must verify that `GET /overlay` HTML/JS and `WS /ws/overlay` messages contain zero occurrences of Supabase keys, `service_role`, accounting/tax fields, or admin command internals (tested in Task 6).

---

## File Structure

```text
C:\projects\vaultdrop\
├── package.json                                 # Root npm workspaces + scripts
├── tsconfig.base.json                           # Shared strict TS compiler options
├── vitest.config.ts                             # Root Vitest runner across packages/apps
├── .gitignore                                   # Excludes .env, data/, logs/, dist/, node_modules/
├── .env.example                                 # Documented env vars for local engine
├── README.md                                    # Setup, OBS, Supabase & GitHub Pages runbook
├── .github/workflows/deploy-admin.yml           # CI build + GitHub Pages deploy for apps/admin
├── supabase/
│   └── migrations/
│       └── 20261207000000_vaultdrop_init.sql    # Tables, indexes, RLS, Realtime, default seed
├── packages/shared/
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── index.ts                             # Barrel exports
│       ├── types.ts                             # Shared domain, WS, DB & command types
│       ├── constants.ts                         # Exact 5 default tiers, skins, yields, NZ defaults
│       ├── accounting.ts                        # Self-funding, after-tax NZ IRD, GST rolling 12m
│       ├── csv.ts                               # 3 IRD CSV builders + formula/quote escaping
│       └── __tests__/
│           ├── accounting.test.ts
│           └── csv.test.ts
├── apps/engine/
│   ├── package.json
│   ├── tsconfig.json
│   ├── public/overlay/
│   │   ├── index.html                           # Clean 9:16 OBS Browser Source shell
│   │   ├── renderer.js                          # 60fps Canvas 2D renderer (ported from prototype)
│   │   └── sfx.js                               # Optional Web Audio synth SFX
│   └── src/
│       ├── index.ts                             # CLI entrypoint + graceful shutdown
│       ├── config.ts                            # Env parser & loopback guard
│       ├── storage/
│       │   ├── db.ts                            # SQLite WAL schema + migration init (node:sqlite)
│       │   ├── repository.ts                    # Atomic gift/vault/payout/outbox transactions
│       │   └── __tests__/repository.test.ts
│       ├── game/
│       │   ├── streak.ts                        # TikTok gift combo delta deduplicator
│       │   ├── engine.ts                        # Live/Sandbox slots, 3-phase FSM, tie-breakers
│       │   └── __tests__/
│       │       ├── streak.test.ts
│       │       └── engine.test.ts
│       ├── adapters/
│       │   ├── types.ts                         # Normalized GiftAdapter interface
│       │   ├── tiktok.ts                        # tiktok-live-connector + exponential reconnect
│       │   ├── tikfinity.ts                     # ws://localhost:21213 fallback adapter
│       │   ├── simulator.ts                     # Single gift, Auto-Crowd, 100-Player Rush, Likes
│       │   └── __tests__/adapters.test.ts
│       ├── observability/
│       │   ├── logger.ts                        # Daily rotated JSONL structured logger
│       │   └── __tests__/logger.test.ts
│       ├── sync/
│       │   ├── worker.ts                        # Outbox batch sync, 10s heartbeat, alerts, commands
│       │   └── __tests__/worker.test.ts
│       └── server/
│           ├── httpServer.ts                    # 127.0.0.1 HTTP (/overlay, /healthz) + WS push
│           └── __tests__/httpServer.test.ts
└── apps/admin/
    ├── package.json
    ├── tsconfig.json
    ├── vite.config.ts                           # base: './' for GitHub Pages
    ├── index.html
    ├── .env.example                             # VITE_SUPABASE_URL, VITE_SUPABASE_ANON_KEY
    └── src/
        ├── main.tsx
        ├── App.tsx                              # Auth gate + 4-tab navigation shell
        ├── lib/
        │   ├── supabase.ts                      # Typed Supabase client + command helper
        │   └── __tests__/adminLogic.test.ts
        ├── components/
        │   ├── LoginPage.tsx                    # Supabase Auth email/password login
        │   ├── HealthStrip.tsx                  # Traffic-light heartbeat + 45s dead-man banner
        │   ├── LiveOpsTab.tsx                   # Vault monitor, remote controls, alerts, sim mode
        │   ├── FulfillmentTab.tsx               # Pending/Gifted/Verified/Void + Bonus modal
        │   ├── AccountingTab.tsx                # NZ IRD KPIs, GST meter, Margin Calc, 3 CSVs
        │   └── AuditLogTab.tsx                  # Searchable paginated gift_events ledger
        └── styles.css
```

---

### Task 1: Workspace Bootstrap & Shared Economy / IRD CSV Package

**Files:**
- Create: `package.json`, `tsconfig.base.json`, `vitest.config.ts`, `.gitignore`, `.env.example`
- Create: `packages/shared/package.json`, `packages/shared/tsconfig.json`
- Create: `packages/shared/src/types.ts`, `packages/shared/src/constants.ts`, `packages/shared/src/accounting.ts`, `packages/shared/src/csv.ts`, `packages/shared/src/index.ts`
- Test: `packages/shared/src/__tests__/accounting.test.ts`, `packages/shared/src/__tests__/csv.test.ts`

**Interfaces:**
- Consumes: none
- Produces (exported from `@vaultdrop/shared`):
  - Types: `VaultTier`, `SkinKey` (`'christmas' | 'newyear' | 'cyber'`), `ExchangeYieldMode` (`'inapp' | 'cashout_gst'`), `AdapterMode` (`'tiktok_connector' | 'tikfinity' | 'simulator'`), `VaultPhase` (`'active' | 'overtime' | 'celebrate' | 'completed' | 'archived'`), `PayoutRole` (`'mvp' | 'final_blow' | 'network_bonus'`), `PayoutStatus` (`'pending' | 'gifted' | 'verified' | 'void'`), `AdminSettings`, `VaultRun`, `GiftEvent`, `WinnerPayout`, `AdminCommand`, `EngineHeartbeat`, `EngineAlert`, `OverlaySnapshot`, `OverlayDeltaEvent`
  - Constants: `DEFAULT_TIERS`, `DEFAULT_ADMIN_SETTINGS`, `CREATOR_USD_PER_COIN = 0.005`, `NZ_GST_THRESHOLD_NZD = 60000`, `EXCHANGE_YIELD_RATES`
  - Functions:
    - `calculateVaultEconomics(input: { coinsInMain: number; coinsInOt: number; coinsBudget: number; nzdPerUsd: number; yieldRate: number; marginalTaxRate: number; accLevyRate: number }): VaultEconomics`
    - `calculateTierProjection(tier: VaultTier, settings: Pick<AdminSettings, 'nzdPerUsd' | 'exchangeYieldRate' | 'nzMarginalTaxRate' | 'nzAccLevyRate'>): TierProjection`
    - `getNzTaxYearBounds(referenceDate: Date): { startIso: string; endIso: string; label: string }`
    - `calculatePeriodIrdSummary(input: { gifts: GiftEvent[]; payouts: WinnerPayout[]; startIso: string; endIso: string; marginalTaxRate: number; accLevyRate: number; allGiftsForGst?: GiftEvent[]; referenceNowIso?: string }): PeriodIrdSummary`
    - `buildVaultPnlCsv(runs: VaultRun[], payouts: WinnerPayout[]): string`
    - `buildWinnerExpenseCsv(payouts: WinnerPayout[], runsById: Record<string, VaultRun>): string`
    - `buildGiftIncomeCsv(gifts: GiftEvent[], runsById: Record<string, VaultRun>): string`

- [ ] **Step 1: Initialize git repo and monorepo workspace config**

Initialize `git init` in `C:\projects\vaultdrop`, create root `package.json` with npm workspaces (`packages/*`, `apps/*`), `tsconfig.base.json`, `vitest.config.ts`, `.gitignore` (ignoring `node_modules/`, `dist/`, `.env`, `.env.local`, `data/`, `logs/`), `.env.example`, and `packages/shared/package.json` + `tsconfig.json`. Install `typescript` and `vitest` as root devDependencies.

- [ ] **Step 2: Write failing tests for NZ self-funding economics, NZ tax-year boundaries, and IRD CSV escaping**

Create `packages/shared/src/__tests__/accounting.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_TIERS,
  calculateVaultEconomics,
  calculateTierProjection,
  getNzTaxYearBounds,
  calculatePeriodIrdSummary,
} from '../index.js';

describe('calculateVaultEconomics', () => {
  it('matches Tier 5 screenshot & prototype numbers at crack (123,000 HP, 52,000 budget, 0.47 yield, 1.86 FX)', () => {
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

  it('flags negative margin under 0.40 Cashout+GST yield on Tier 1', () => {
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
});

describe('calculatePeriodIrdSummary (Review Focus #3: NZ tax-year & uncracked runs)', () => {
  it('computes Pacific/Auckland NZ tax year bounds (1 Apr to 31 Mar)', () => {
    const bounds = getNzTaxYearBounds(new Date('2026-12-06T11:00:00Z'));
    expect(bounds.label).toBe('2026-2027');
    expect(bounds.startIso).toBe('2026-03-31T11:00:00.000Z'); // 2026-04-01 00:00 NZDT (+13)
    expect(bounds.endIso).toBe('2027-03-31T10:59:59.999Z');
  });

  it('excludes simulated gifts, dates income by occurred_at with per-gift FX, and deducts only non-void gifted payouts by gifted_at', () => {
    const summary = calculatePeriodIrdSummary({
      startIso: '2026-04-01T00:00:00.000Z',
      endIso: '2027-03-31T23:59:59.999Z',
      marginalTaxRate: 0.33,
      accLevyRate: 0.016,
      referenceNowIso: '2026-12-06T12:00:00.000Z',
      gifts: [
        { id: 'g1', idempotencyKey: 'k1', vaultRunId: 'r-uncracked', tiktokUserId: 'u1', handle: '@A', giftId: 1, giftName: 'Galaxy', deltaCount: 1, unitCoins: 1000, totalCoins: 1000, phase: 'active', isSimulated: false, source: 'tiktok_connector', fxNzdPerUsdSnapshot: 1.86, occurredAt: '2026-05-01T00:00:00.000Z' },
        { id: 'g2', idempotencyKey: 'k2', vaultRunId: 'r-sim', tiktokUserId: 'u2', handle: '@Sim', giftId: 1, giftName: 'Lion', deltaCount: 1, unitCoins: 29999, totalCoins: 29999, phase: 'active', isSimulated: true, source: 'simulator', fxNzdPerUsdSnapshot: 1.86, occurredAt: '2026-05-01T00:00:00.000Z' },
      ],
      payouts: [
        { id: 'p1', vaultRunId: 'r1', role: 'mvp', winnerHandle: '@A', winnerTiktokId: 'u1', prizeGiftName: 'Cap', prizeCoins: 99, status: 'gifted', estSwapUsd: 1.05, estSwapNzd: 1.96, actualSwapUsd: 1.1, actualSwapNzd: 2.05, giftedAt: '2026-05-02T00:00:00.000Z', createdAt: '2026-05-01T00:00:00.000Z' },
        { id: 'p2', vaultRunId: 'r1', role: 'final_blow', winnerHandle: '@B', winnerTiktokId: 'u2', prizeGiftName: 'Whale', prizeCoins: 2150, status: 'void', estSwapUsd: 22.87, estSwapNzd: 42.54, giftedAt: '2026-05-02T00:00:00.000Z', createdAt: '2026-05-01T00:00:00.000Z' },
      ],
    });
    expect(summary.totalCoinsIn).toBe(1000);
    expect(summary.grossNzd).toBeCloseTo(9.3, 2);
    expect(summary.realizedPrizeExpenseNzd).toBeCloseTo(2.05, 2);
    expect(summary.preTaxNetNzd).toBeCloseTo(7.25, 2);
    expect(summary.rolling12mTurnoverNzd).toBeCloseTo(9.3, 2);
    expect(summary.gstThresholdPct).toBeCloseTo((9.3 / 60000) * 100, 4);
  });
});
```

Create `packages/shared/src/__tests__/csv.test.ts`:
```ts
import { describe, it, expect } from 'vitest';
import { buildGiftIncomeCsv, buildWinnerExpenseCsv } from '../index.js';

describe('IRD CSV builders (Review Focus #2: CSV injection & simulated exclusion)', () => {
  it('neutralizes formula prefixes and escapes commas/quotes while dropping simulated rows', () => {
    const csv = buildGiftIncomeCsv(
      [
        { id: 'g1', idempotencyKey: 'k1', vaultRunId: 'r1', tiktokUserId: 'u1', handle: '=CMD("calc")', giftId: 1, giftName: 'Rose, "Red"', deltaCount: 1, unitCoins: 1, totalCoins: 1, phase: 'active', isSimulated: false, source: 'tiktok_connector', fxNzdPerUsdSnapshot: 1.86, occurredAt: '2026-12-06T10:00:00.000Z' },
        { id: 'g2', idempotencyKey: 'k2', vaultRunId: 'r1', tiktokUserId: 'u2', handle: '@Sim', giftId: 1, giftName: 'Lion', deltaCount: 1, unitCoins: 29999, totalCoins: 29999, phase: 'active', isSimulated: true, source: 'simulator', fxNzdPerUsdSnapshot: 1.86, occurredAt: '2026-12-06T10:00:00.000Z' },
      ],
      {}
    );
    const lines = csv.trim().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain("'=CMD(\"\"calc\"\")");
    expect(lines[1]).toContain('"Rose, ""Red"""');
  });

  it('excludes void payouts from Winner Expense Proof CSV', () => {
    const csv = buildWinnerExpenseCsv(
      [
        { id: 'p1', vaultRunId: 'r1', role: 'mvp', winnerHandle: '@Kiwi', winnerTiktokId: 'u1', prizeGiftName: 'TTU Banner', prizeCoins: 44999, status: 'verified', estSwapUsd: 478.71, estSwapNzd: 890.4, actualSwapUsd: 478.71, actualSwapNzd: 890.4, proofNote: '+VOD 01:22:10', giftedAt: '2026-12-06T11:00:00.000Z', createdAt: '2026-12-06T10:00:00.000Z' },
        { id: 'p2', vaultRunId: 'r1', role: 'final_blow', winnerHandle: '@Voided', winnerTiktokId: 'u2', prizeGiftName: 'Whale', prizeCoins: 2150, status: 'void', estSwapUsd: 22.87, estSwapNzd: 42.54, createdAt: '2026-12-06T10:00:00.000Z' },
      ],
      {}
    );
    expect(csv).toContain('@Kiwi');
    expect(csv).toContain("'+VOD 01:22:10");
    expect(csv).not.toContain('@Voided');
  });
});
```

- [ ] **Step 3: Run tests to verify failure**

Run: `npx vitest run packages/shared`
Expected: FAIL because `packages/shared/src/index.ts` does not exist yet.

- [ ] **Step 4: Implement `types.ts`, `constants.ts`, `accounting.ts`, `csv.ts`, and `index.ts`**

Implement all types, exact default constants from Global Constraints, NZ accounting math (`Intl.DateTimeFormat` with `Pacific/Auckland` offset resolution for `getNzTaxYearBounds`), and RFC-4180 CSV builders neutralizing leading `=`, `+`, `-`, `\t`, `\r` (note: TikTok handles starting with `@` are preserved unless followed by a formula or neutralize `@` only when not a clean `@handle`? Wait—neutralize leading `=`, `+`, `-`, `\t`, `\r` always, and prefix `'` on leading `@` only if not matching `/^@[A-Za-z0-9._-]+$/` so clean TikTok handles like `@Kiwi` remain readable while `@SUM(A1)` is neutralized!).

- [ ] **Step 5: Run tests to verify pass**

Run: `npx vitest run packages/shared`
Expected: PASS (all tests green).

- [ ] **Step 6: Commit**

```bash
git add package.json tsconfig.base.json vitest.config.ts .gitignore .env.example packages/shared
git commit -m "feat: scaffold monorepo and shared NZ IRD accounting package"
```

---

### Task 2: Supabase Schema, RLS Policies & Seed Migration

**Files:**
- Create: `supabase/migrations/20261207000000_vaultdrop_init.sql`
- Test: `supabase/__tests__/migration.test.ts`

**Interfaces:**
- Consumes: exact table/column names and default tier/setting values from Spec §4.2 & §5.2
- Produces: Idempotent SQL migration creating `admin_users`, `vault_tiers`, `admin_settings`, `vault_runs`, `gift_events`, `winner_payouts`, `admin_commands`, `engine_heartbeats`, `engine_alerts`, helper `public.is_admin()`, RLS policies on all 9 tables, Realtime publication entry for `admin_commands`, and seed rows for the 5 default tiers + singleton `admin_settings`.

- [ ] **Step 1: Write failing migration structure & RLS verification test**

Create `supabase/__tests__/migration.test.ts` asserting that `20261207000000_vaultdrop_init.sql`:
- Creates all 9 required tables (`admin_users`, `vault_tiers`, `admin_settings`, `vault_runs`, `gift_events`, `winner_payouts`, `admin_commands`, `engine_heartbeats`, `engine_alerts`)
- Enables `ROW LEVEL SECURITY` on all 9 tables
- Defines zero `TO anon` policies and gates all policies on `public.is_admin()`
- Includes `UNIQUE` constraint on `gift_events(idempotency_key)` and `fx_nzd_per_usd_snapshot` column on `gift_events`
- Seeds all 5 exact tiers (`galaxy`, `whale`, `interstellar`, `lion`, `ttu`) with exact HP (`2600`, `5600`, `26000`, `78000`, `123000`) and singleton `admin_settings`
- Adds `admin_commands` to `supabase_realtime` publication.

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run supabase/__tests__/migration.test.ts`
Expected: FAIL (migration file missing).

- [ ] **Step 3: Write `supabase/migrations/20261207000000_vaultdrop_init.sql`**

Write clean Postgres DDL with `SECURITY DEFINER` `public.is_admin()`, strict RLS policies (`FOR ALL TO authenticated USING (public.is_admin()) WITH CHECK (public.is_admin())`), indexes on `gift_events(vault_run_id, occurred_at)`, `winner_payouts(status, gifted_at)`, `admin_commands(status, created_at)`, and `ON CONFLICT DO NOTHING` seed inserts.

- [ ] **Step 4: Run test to verify pass**

Run: `npx vitest run supabase/__tests__/migration.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add supabase
git commit -m "feat: add Supabase schema, RLS policies, and default tier seed migration"
```

---

### Task 3: Local SQLite WAL Store & Outbox Repository (`apps/engine/src/storage`)

**Files:**
- Create: `apps/engine/package.json`, `apps/engine/tsconfig.json`
- Create: `apps/engine/src/storage/db.ts`, `apps/engine/src/storage/repository.ts`
- Test: `apps/engine/src/storage/__tests__/repository.test.ts`

**Interfaces:**
- Consumes: `@vaultdrop/shared` types (`VaultRun`, `GiftEvent`, `WinnerPayout`, `AdminSettings`, `VaultTier`)
- Produces:
  - `openVaultDb(dbPath: string): DatabaseSync` (enables `PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA foreign_keys = ON;`, creates local tables `vault_runs`, `raider_totals`, `gift_events`, `winner_payouts`, `local_settings`, `sync_outbox`)
  - `class VaultRepository`:
    - `saveRun(run: VaultRun, enqueueSync?: boolean): void`
    - `loadLatestActiveRun(isSimulated: boolean): { run: VaultRun; raiders: Array<{ handle: string; tiktokUserId: string; dmg: number; firstReachedAt: string; lastHitAt: string }> } | null`
    - `recordGiftAtomically(params: { run: VaultRun; gift: GiftEvent; raiderDelta: { handle: string; tiktokUserId: string; dmg: number; hitAt: string }; enqueueSync: boolean }): boolean` (returns `false` on duplicate `idempotency_key` without mutating run/raider/outbox!)
    - `finalizeVaultAtomically(params: { run: VaultRun; payouts: WinnerPayout[]; enqueueSync: boolean }): void`
    - `enqueueOutbox(entityType: 'vault_run' | 'gift_event' | 'winner_payout' | 'alert', entityId: string, payload: unknown): void`
    - `claimOutboxBatch(limit: number, nowIso: string): OutboxItem[]`
    - `markOutboxSynced(ids: number[]): void`
    - `markOutboxFailed(id: number, error: string, nextRetryIso: string): void`
    - `countPendingOutbox(): number`
    - `saveSettings(settings: AdminSettings): void` / `loadSettings(): AdminSettings | null`

- [ ] **Step 1: Set up `apps/engine/package.json` & `tsconfig.json`**

Include dependencies `@vaultdrop/shared`, `ws`, `tiktok-live-connector`, `@supabase/supabase-js`, `dotenv`; devDependencies `tsx`, `@types/node`, `@types/ws`. Run `npm install`.

- [ ] **Step 2: Write failing repository tests (atomic commit, idempotency, crash/reopen recovery)**

Create `apps/engine/src/storage/__tests__/repository.test.ts`:
- `persists gift, raider damage, vault state, and outbox row atomically and ignores duplicate idempotencyKey`
- `recovers active overtime vault run, finalBlowHandle, raiders, and pending outbox across DB close + reopen (Review Focus #4)`
- `tracks outbox retry scheduling and countPendingOutbox accurately`

- [ ] **Step 3: Run test to verify failure**

Run: `npx vitest run apps/engine/src/storage`
Expected: FAIL (modules missing).

- [ ] **Step 4: Implement `db.ts` and `repository.ts` using `node:sqlite`**

Use explicit `BEGIN IMMEDIATE` / `COMMIT` / `ROLLBACK` transactions in `DatabaseSync` so every gift and vault finalization is durable before any WebSocket push.

- [ ] **Step 5: Run test to verify pass**

Run: `npx vitest run apps/engine/src/storage`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/engine/package.json apps/engine/tsconfig.json apps/engine/src/storage package-lock.json
git commit -m "feat: add SQLite WAL storage and transactional outbox repository"
```

---

### Task 4: Authoritative Game Engine & TikTok Combo Deduplicator (`apps/engine/src/game`)

**Files:**
- Create: `apps/engine/src/game/streak.ts`
- Create: `apps/engine/src/game/engine.ts`
- Test: `apps/engine/src/game/__tests__/streak.test.ts`
- Test: `apps/engine/src/game/__tests__/engine.test.ts`

**Interfaces:**
- Consumes: `@vaultdrop/shared`, `VaultRepository` (Task 3)
- Produces:
  - `class StreakDeduplicator`:
    - `ingest(tick: { tiktokUserId: string; giftId: number; giftType: number; repeatCount: number; repeatEnd: boolean; groupId?: string; occurredAtMs: number }): { deltaCount: number; idempotencyKey: string }`
  - `class VaultEngine extends EventEmitter`:
    - `constructor(repo: VaultRepository, tiers: Record<string, VaultTier>, settings: AdminSettings)`
    - `hydrate(): void` (reloads live vault from SQLite; if in `overtime` and elapsed while offline, finalizes immediately)
    - `setAdapterMode(mode: AdapterMode): void` (switches active display slot between `live` and `sandbox` without disturbing the `live` vault!)
    - `ingestGift(input: { tiktokUserId: string; handle: string; giftId: number; giftName: string; unitCoins: number; deltaCount: number; idempotencyKey: string; source: AdapterMode; isSimulated: boolean; occurredAt?: Date }): GiftIngestResult`
    - `ingestLikes(input: { handle: string; count: number; isSimulated: boolean }): void`
    - `tick(nowMs: number): void` (advances `overtimeLeft` → `finalizeVault()`, `celebrateLeft` → rollover if `autoRolloverNextVault`)
    - `applyAdminCommand(cmd: AdminCommand): void` (`swap_skin`, `queue_tier`, `reset_vault` archiving partial real runs, `start_next_vault`, `broadcast_verified_drop`, `switch_adapter`, `simulate_gift`)
    - `getOverlaySnapshot(): OverlaySnapshot`

- [ ] **Step 1: Write failing tests for `StreakDeduplicator` (Review Focus #1)**

Create `apps/engine/src/game/__tests__/streak.test.ts`:
- `computes exact deltas for rising combo ticks 1 -> 3 -> 5 -> 5(repeatEnd) totaling 5`
- `returns deltaCount 0 on out-of-order tick (repeatCount 3 after 5) and duplicate repeatEnd`
- `treats non-streak gifts (giftType !== 1) as standalone events with unique idempotency keys`

- [ ] **Step 2: Write failing tests for `VaultEngine` (3-phase FSM, Overtime Snipe War, tie-breaker, slot isolation, crash recovery)**

Create `apps/engine/src/game/__tests__/engine.test.ts`:
- `cracks active vault at targetHp, locks finalBlowHandle immediately, rolls overflow into overtimeCoins, and allows MVP dethrone during Overtime Snipe War`
- `resolves MVP tie deterministically in favor of first raider to reach tied damage`
- `respects allowSameUserDoubleWin true vs false (when false, finalBlow rolls to last non-MVP hitter)`
- `triggers 6s Community Frenzy at 1,000 likes without dealing any HP damage`
- `rejects simulate_gift while in live adapter mode and preserves live vault untouched when switching to simulator sandbox and back`
- `archives partial real vault on reset_vault (preserving real coins for IRD) and queues mid-run queue_tier for next vault`
- `finalizes expired overtime immediately on hydrate() after crash/restart (Review Focus #4)`

- [ ] **Step 3: Run tests to verify failure**

Run: `npx vitest run apps/engine/src/game`
Expected: FAIL.

- [ ] **Step 4: Implement `streak.ts` and `engine.ts`**

Follow all spec §4.1 and §5.3 rules; emit structured events (`overlay_event`, `alert`) for the server and observability layers.

- [ ] **Step 5: Run tests to verify pass**

Run: `npx vitest run apps/engine/src/game`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add apps/engine/src/game
git commit -m "feat: implement VaultEngine state machine and TikTok combo deduplicator"
```

---

### Task 5: TikTok Ingestion Adapters, Outbox Sync Worker & Observability (`apps/engine/src/adapters`, `sync`, `observability`)

**Files:**
- Create: `apps/engine/src/observability/logger.ts`
- Create: `apps/engine/src/adapters/types.ts`, `apps/engine/src/adapters/tiktok.ts`, `apps/engine/src/adapters/tikfinity.ts`, `apps/engine/src/adapters/simulator.ts`
- Create: `apps/engine/src/sync/worker.ts`
- Test: `apps/engine/src/observability/__tests__/logger.test.ts`
- Test: `apps/engine/src/adapters/__tests__/adapters.test.ts`
- Test: `apps/engine/src/sync/__tests__/worker.test.ts`

**Interfaces:**
- Consumes: `VaultRepository` (Task 3), `VaultEngine` & `StreakDeduplicator` (Task 4), `@vaultdrop/shared`
- Produces:
  - `class JsonlLogger`: `info/warn/error(category, message, context?)` writing daily rotated `logs/vaultdrop-YYYY-MM-DD.jsonl`
  - `interface GiftAdapter`: `start()`, `stop()`, `getStatus(): { state: HeartbeatTikTokStatus; reconnectCount: number; lastEventAt: string | null }`
  - `TikTokConnectorAdapter`, `TikFinityAdapter`, `SimulatorAdapter` (`fireSingleGift`, `toggleAutoCrowd`, `toggleRush100`, `fireLikes`)
  - `class SupabaseSyncWorker`:
    - `start()` / `stop()`
    - `flushOnce(): Promise<{ synced: number; failed: number }>` (batches `sync_outbox` with idempotent upserts, exponential backoff `1s..60s`, emits `engine_alerts` when `pending > 10` or sync errors occur)
    - `sendHeartbeatOnce(): Promise<void>` (every 10s to `engine_heartbeats`)
    - `pollPendingCommandsOnce(): Promise<void>` (subscribes via Supabase Realtime to `admin_commands` + 5s polling fallback, executes via `VaultEngine.applyAdminCommand`, marks `applied` or `failed`)

- [ ] **Step 1: Write failing tests for logger, adapters (TikFinity message parsing, Simulator tagging, reconnect backoff), and `SupabaseSyncWorker` (mocked Supabase client)**

Create tests verifying:
- `JsonlLogger` writes valid JSON lines to `vaultdrop-YYYY-MM-DD.jsonl`
- `TikFinityAdapter` normalizes `gift` and `like` WebSocket frames and feeds `StreakDeduplicator`
- `SimulatorAdapter` always sets `isSimulated: true` and `source: 'simulator'`
- `SupabaseSyncWorker` marks outbox synced on success, schedules exponential backoff + writes `engine_alerts` on failure or `pending > 10`, and applies `admin_commands` via polling fallback marking `applied`/`failed`.

- [ ] **Step 2: Run tests to verify failure**

Run: `npx vitest run apps/engine/src/observability apps/engine/src/adapters apps/engine/src/sync`
Expected: FAIL.

- [ ] **Step 3: Implement logger, all 3 adapters, and `SupabaseSyncWorker`**

Keep Supabase client injectable into `SupabaseSyncWorker` for clean unit testing; handle missing Supabase env vars gracefully in local dry-run mode (logs warning, leaves outbox queued cleanly).

- [ ] **Step 4: Run tests to verify pass**

Run: `npx vitest run apps/engine/src/observability apps/engine/src/adapters apps/engine/src/sync`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add apps/engine/src/observability apps/engine/src/adapters apps/engine/src/sync
git commit -m "feat: add TikTok/TikFinity/Simulator adapters, JSONL logger, and Supabase outbox sync worker"
```

---

### Task 6: Local Loopback Server, Clean 9:16 OBS Overlay & Engine Entrypoint

**Files:**
- Create: `apps/engine/src/config.ts`
- Create: `apps/engine/src/server/httpServer.ts`
- Create: `apps/engine/public/overlay/index.html`, `apps/engine/public/overlay/renderer.js`, `apps/engine/public/overlay/sfx.js`
- Create: `apps/engine/src/index.ts`
- Test: `apps/engine/src/server/__tests__/httpServer.test.ts`

**Interfaces:**
- Consumes: `VaultEngine` (Task 4), `SupabaseSyncWorker` & `GiftAdapter` (Task 5), `vaultdrop_prototype_from_remote.html` visual renderer
- Produces:
  - `loadEngineConfig(env): EngineConfig` (enforces `host = '127.0.0.1'`, defaults `port = 4100`, `dbPath = 'data/vaultdrop.db'`, `logDir = 'logs'`)
  - `createLocalOverlayServer({ engine, getHealth, overlayDir, host, port }): { start(): Promise<{ port: number }>; stop(): Promise<void> }`
    - `GET /overlay` (+ `/overlay/renderer.js`, `/overlay/sfx.js`)
    - `WS /ws/overlay` (sends `{ type: 'snapshot', data: OverlaySnapshot }` immediately on connect + live deltas)
    - `GET /healthz` (JSON health metrics)
  - Runnable `npm run dev:engine` / `npm start` from root `package.json`.

- [ ] **Step 1: Write failing server & overlay leak tests (Review Focus #5)**

Create `apps/engine/src/server/__tests__/httpServer.test.ts`:
- `binds strictly to 127.0.0.1 and serves /healthz with adapter state, outbox depth, and uptime`
- `serves GET /overlay HTML and JS with zero leakage of SUPABASE, service_role, tax, nzd, swapCost, or admin_commands (Review Focus #5)`
- `pushes full OverlaySnapshot immediately on WS /ws/overlay connect and streams gift_hit events with zero accounting fields`

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run apps/engine/src/server`
Expected: FAIL.

- [ ] **Step 3: Port 60fps 9:16 Canvas 2D renderer from `vaultdrop_prototype_from_remote.html` and implement `config.ts`, `httpServer.ts`, `index.ts`**

Port the exact visual renderer (3 themes `christmas`/`newyear`/`cyber`, twinkling lights, snow/sparkle/ember bg particles, progressive vault cracks, 2-ring dynamic crowd scaling `122%→70%`, Top-3 throne billboard, Overtime Snipe War bar, `#1` crown + dethrone & `>=99` Go-Follow spotlights, Verified Drop ticker, Likes Frenzy bar, Winner Celebration banner, Web Audio SFX) cleanly into `apps/engine/public/overlay/` driven strictly by `WS /ws/overlay` messages (auto-reconnecting WS with exponential backoff). Show a small unobtrusive `[SANDBOX]` pill ONLY when `snapshot.isSimulated === true`. Wire `src/index.ts` with graceful `SIGINT`/`SIGTERM` shutdown.

- [ ] **Step 4: Run tests and verify TypeScript build**

Run: `npx vitest run apps/engine && npm run build --workspace=apps/engine`
Expected: PASS and clean build.

- [ ] **Step 5: Commit**

```bash
git add apps/engine/src/config.ts apps/engine/src/server apps/engine/src/index.ts apps/engine/public/overlay package.json
git commit -m "feat: add 127.0.0.1 overlay server, clean 9:16 OBS Canvas UI, and engine CLI"
```

---

### Task 7: Hosted Admin Portal — Auth, Live Ops & Observability, Fulfillment Tracker (`apps/admin`)

**Files:**
- Create: `apps/admin/package.json`, `apps/admin/tsconfig.json`, `apps/admin/vite.config.ts`, `apps/admin/index.html`, `apps/admin/.env.example`, `apps/admin/src/styles.css`, `apps/admin/src/main.tsx`
- Create: `apps/admin/src/lib/supabase.ts`
- Create: `apps/admin/src/components/LoginPage.tsx`, `apps/admin/src/components/HealthStrip.tsx`, `apps/admin/src/components/LiveOpsTab.tsx`, `apps/admin/src/components/FulfillmentTab.tsx`
- Create: `apps/admin/src/App.tsx`
- Test: `apps/admin/src/lib/__tests__/adminLogic.test.ts`

**Interfaces:**
- Consumes: `@vaultdrop/shared` types & constants, Supabase tables (`vault_runs`, `winner_payouts`, `admin_commands`, `engine_heartbeats`, `engine_alerts`, `admin_settings`, `vault_tiers`)
- Produces:
  - Pure helper `classifyHeartbeat(heartbeat: EngineHeartbeat | null, nowMs: number): { status: 'online' | 'degraded' | 'offline'; ageSec: number | null; bannerText: string | null }` (`<20s` online, `20–45s` degraded, `>45s` or null offline dead-man banner)
  - `sendAdminCommand(client, commandType, payload)` inserting into `admin_commands`
  - Auth-gated SPA shell with `HealthStrip`, `LiveOpsTab` (vault monitor, live skin swap, tier queue, adapter switch, safe reset, start next vault, sandbox simulator trigger panel when in simulator mode, alert feed + acknowledge), and `FulfillmentTab` (`Pending / Gifted / Verified / Void / All` filters, `+ Add Network/Bonus Gift`, `Mark Gifted` with actual swap USD/NZD + `proof_note`, `Verify & Broadcast` dispatching `broadcast_verified_drop`, and `Void` with reason).

- [ ] **Step 1: Set up `apps/admin` Vite + React + TypeScript + Tailwind config (`base: './'`)**

Create `apps/admin/package.json`, `vite.config.ts`, `tsconfig.json`, `index.html`, `.env.example`, `styles.css`. Run `npm install`.

- [ ] **Step 2: Write failing tests for heartbeat dead-man switch & fulfillment state transitions**

Create `apps/admin/src/lib/__tests__/adminLogic.test.ts`:
- `classifyHeartbeat returns online (<20s), degraded (20-45s), and offline dead-man alert (>45s or null)`
- `builds valid verify-and-broadcast payload and prevents voiding without a reason`

- [ ] **Step 3: Run test to verify failure**

Run: `npx vitest run apps/admin`
Expected: FAIL.

- [ ] **Step 4: Implement `supabase.ts`, `LoginPage.tsx`, `HealthStrip.tsx`, `LiveOpsTab.tsx`, `FulfillmentTab.tsx`, `App.tsx`, `main.tsx`**

Ensure zero `service_role` references exist anywhere in `apps/admin` (only `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY`).

- [ ] **Step 5: Run tests and Vite build**

Run: `npx vitest run apps/admin && npm run build --workspace=apps/admin`
Expected: PASS and static bundle builds cleanly in `apps/admin/dist/`.

- [ ] **Step 6: Commit**

```bash
git add apps/admin package-lock.json
git commit -m "feat: build Admin Portal auth gate, Live Ops observability, and Winner Fulfillment UI"
```

---

### Task 8: Admin Portal — NZ IRD Accounting, Audit Log, GitHub Pages CI/CD & Runbook

**Files:**
- Create: `apps/admin/src/components/AccountingTab.tsx`
- Create: `apps/admin/src/components/AuditLogTab.tsx`
- Modify: `apps/admin/src/App.tsx` (wire Accounting & Audit Log tabs)
- Create: `.github/workflows/deploy-admin.yml`
- Create: `README.md`
- Test: `apps/admin/src/lib/__tests__/accountingView.test.ts`

**Interfaces:**
- Consumes: `@vaultdrop/shared` (`calculatePeriodIrdSummary`, `calculateTierProjection`, `getNzTaxYearBounds`, `buildVaultPnlCsv`, `buildWinnerExpenseCsv`, `buildGiftIncomeCsv`), `supabase.ts`
- Produces:
  - `AccountingTab`: Period selector (`Active Vault`, `Today`, `This Month`, `NZ Tax Year`, `Custom`), NZ IRD KPI cards (Gross Rewards, Realized Prize Expense, Pre-Tax Reserve, Tax + ACC Set-Aside, Est. After-Tax Profit), rolling 12-month `NZ$60,000` GST meter (amber `>=75%`, red `>=90%`), editable `admin_settings` form (FX, Exchange Yield `0.47`/`0.40`, NZ tax & ACC rates, Overtime duration, `auto_rollover_next_vault`, `allow_same_user_double_win`), Tier Margin Calculator highlighting underfunded tiers in red, and 3 IRD CSV export buttons.
  - `AuditLogTab`: Paginated, searchable read-only `gift_events` viewer (filter by `@handle`, vault run, phase, date range, real vs. simulated).
  - GitHub Actions workflow deploying `apps/admin/dist` to GitHub Pages on push to `main`.
  - `README.md` documenting local Windows setup, OBS Browser Source URL (`http://127.0.0.1:4100/overlay`, `1080x1920` or `380x676`), Supabase migration + creating the admin user in `admin_users`, and GitHub Pages repository secrets.

- [ ] **Step 1: Write failing tests for GST warning levels and period filter range resolver**

Create `apps/admin/src/lib/__tests__/accountingView.test.ts`:
- `classifies GST meter severity as normal (<75%), warn (75-89.9%), and critical (>=90%)`
- `resolves Today, This Month, and NZ Tax Year ISO ranges accurately`

- [ ] **Step 2: Run test to verify failure**

Run: `npx vitest run apps/admin`
Expected: FAIL.

- [ ] **Step 3: Implement `AccountingTab.tsx`, `AuditLogTab.tsx`, wire into `App.tsx`, add `.github/workflows/deploy-admin.yml` and `README.md`**

- [ ] **Step 4: Run full workspace test suite and production builds**

Run: `npx vitest run && npm run build --workspace=packages/shared && npm run build --workspace=apps/engine && npm run build --workspace=apps/admin`
Expected: All test suites PASS and all 3 packages build cleanly with zero TypeScript errors.

- [ ] **Step 5: Commit**

```bash
git add apps/admin .github README.md
git commit -m "feat: add NZ IRD Accounting, Gift Audit Log, GitHub Pages CI, and runbook"
```
