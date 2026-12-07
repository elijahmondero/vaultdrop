import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import {
  computeOperatingExpenseAmounts,
  type AdapterMode,
  type AdminCommand,
  type AdminCommandType,
  type AdminSettings,
  type DamageMode,
  type EngineAlert,
  type EngineHeartbeat,
  type ExchangeYieldMode,
  type ExpenseCategory,
  type ExpenseCurrency,
  type GiftEvent,
  type HeartbeatTikTokStatus,
  type OperatingExpense,
  type PayoutRole,
  type PayoutStatus,
  type RunMode,
  type SkinKey,
  type VaultPhase,
  type VaultRun,
  type VaultTier,
  type WinnerPayout,
} from '@vaultdrop/shared';
import { validateOperatingExpenseInput, validateVoidReason } from './adminLogic';

const env = (import.meta.env ?? {}) as Record<string, string | undefined>;
const supabaseUrl = env.VITE_SUPABASE_URL?.trim() ?? '';
const supabaseAnonKey = env.VITE_SUPABASE_ANON_KEY?.trim() ?? '';

export const isSupabaseConfigured = Boolean(supabaseUrl && supabaseAnonKey);

let cachedClient: SupabaseClient | null = null;

/**
 * Return the singleton public-anon Supabase client configured for browser Auth + RLS.
 * Throws if `VITE_SUPABASE_URL` or `VITE_SUPABASE_ANON_KEY` is missing.
 */
export function getSupabaseClient(): SupabaseClient {
  if (!isSupabaseConfigured) {
    throw new Error(
      'Supabase is not configured. Set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY.',
    );
  }
  if (!cachedClient) {
    cachedClient = createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return cachedClient;
}

function asObject(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return {};
}

function asNullableString(value: unknown): string | null {
  return value == null ? null : String(value);
}

function asNullableNumber(value: unknown): number | null {
  if (value == null || value === '') return null;
  const num = Number(value);
  return Number.isFinite(num) ? num : null;
}

/**
 * Map a `public.vault_tiers` snake_case row to camelCase `VaultTier`.
 */
export function fromSupabaseVaultTier(row: Record<string, unknown>): VaultTier {
  const rawMode = row.damage_mode != null ? String(row.damage_mode) : 'all_gifts';
  const damageMode: DamageMode =
    rawMode === 'likes_only' || rawMode === 'one_coin_only' ? rawMode : 'all_gifts';
  return {
    id: String(row.id),
    sortOrder: Number(row.sort_order),
    name: String(row.name),
    prizeName: String(row.prize_name),
    mvpCoins: Number(row.mvp_coins),
    finalName: String(row.final_name),
    finalCoins: Number(row.final_coins),
    netCoins: Number(row.net_coins),
    targetHp: Number(row.target_hp),
    damageMode,
    isActive: Boolean(row.is_active),
    updatedAt: row.updated_at != null ? String(row.updated_at) : undefined,
  };
}

/**
 * Map a camelCase `VaultTier` to `public.vault_tiers` snake_case columns.
 */
export function toSupabaseVaultTier(tier: VaultTier): Record<string, unknown> {
  return {
    id: tier.id,
    sort_order: tier.sortOrder,
    name: tier.name,
    prize_name: tier.prizeName,
    mvp_coins: tier.mvpCoins,
    final_name: tier.finalName,
    final_coins: tier.finalCoins,
    net_coins: tier.netCoins,
    target_hp: tier.targetHp,
    damage_mode: tier.damageMode ?? 'all_gifts',
    is_active: tier.isActive,
    ...(tier.updatedAt !== undefined ? { updated_at: tier.updatedAt } : {}),
  };
}

/**
 * Map a `public.admin_settings` snake_case row to camelCase `AdminSettings`.
 */
export function fromSupabaseAdminSettings(row: Record<string, unknown>): AdminSettings {
  return {
    id: Number(row.id),
    nzdPerUsd: Number(row.nzd_per_usd),
    exchangeYieldMode: String(row.exchange_yield_mode) as ExchangeYieldMode,
    exchangeYieldRate: Number(row.exchange_yield_rate),
    nzMarginalTaxRate: Number(row.nz_marginal_tax_rate),
    nzAccLevyRate: Number(row.nz_acc_levy_rate),
    activeSkin: String(row.active_skin) as SkinKey,
    activeTierId: String(row.active_tier_id),
    overtimeDurationSec: Number(row.overtime_duration_sec),
    celebrateDurationSec: Number(row.celebrate_duration_sec),
    autoRolloverNextVault: Boolean(row.auto_rollover_next_vault),
    allowSameUserDoubleWin: Boolean(row.allow_same_user_double_win),
    ...(row.run_mode === 'beta' || row.run_mode === 'real'
      ? { runMode: row.run_mode as 'beta' | 'real' }
      : {}),
    updatedAt: row.updated_at != null ? String(row.updated_at) : undefined,
  };
}

/**
 * Map a camelCase `AdminSettings` object to `public.admin_settings` snake_case columns.
 */
export function toSupabaseAdminSettings(
  settings: AdminSettings,
): Record<string, unknown> {
  return {
    id: settings.id,
    nzd_per_usd: settings.nzdPerUsd,
    exchange_yield_mode: settings.exchangeYieldMode,
    exchange_yield_rate: settings.exchangeYieldRate,
    nz_marginal_tax_rate: settings.nzMarginalTaxRate,
    nz_acc_levy_rate: settings.nzAccLevyRate,
    active_skin: settings.activeSkin,
    active_tier_id: settings.activeTierId,
    overtime_duration_sec: settings.overtimeDurationSec,
    celebrate_duration_sec: settings.celebrateDurationSec,
    auto_rollover_next_vault: settings.autoRolloverNextVault,
    allow_same_user_double_win: settings.allowSameUserDoubleWin,
    ...(settings.runMode !== undefined ? { run_mode: settings.runMode } : {}),
    ...(settings.updatedAt !== undefined ? { updated_at: settings.updatedAt } : {}),
  };
}

function normalizeTierSnapshot(raw: unknown): VaultTier {
  const obj = asObject(raw);
  if ('sort_order' in obj || 'prize_name' in obj) {
    return fromSupabaseVaultTier(obj);
  }
  const rawMode = obj.damageMode != null ? String(obj.damageMode) : 'all_gifts';
  const damageMode: DamageMode =
    rawMode === 'likes_only' || rawMode === 'one_coin_only' ? rawMode : 'all_gifts';
  return {
    id: String(obj.id ?? ''),
    sortOrder: Number(obj.sortOrder ?? 0),
    name: String(obj.name ?? ''),
    prizeName: String(obj.prizeName ?? ''),
    mvpCoins: Number(obj.mvpCoins ?? 0),
    finalName: String(obj.finalName ?? ''),
    finalCoins: Number(obj.finalCoins ?? 0),
    netCoins: Number(obj.netCoins ?? 0),
    targetHp: Number(obj.targetHp ?? 0),
    damageMode,
    isActive: obj.isActive !== undefined ? Boolean(obj.isActive) : true,
    updatedAt: obj.updatedAt != null ? String(obj.updatedAt) : undefined,
  };
}

/**
 * Map a `public.vault_runs` snake_case row to camelCase `VaultRun`.
 */
export function fromSupabaseVaultRun(row: Record<string, unknown>): VaultRun {
  return {
    id: String(row.id),
    vaultCode: String(row.vault_code),
    tierId: String(row.tier_id),
    tierSnapshot: normalizeTierSnapshot(row.tier_snapshot),
    status: String(row.status) as VaultPhase,
    isSimulated: Boolean(row.is_simulated),
    ...(row.run_mode === 'sandbox' || row.run_mode === 'beta' || row.run_mode === 'real'
      ? { runMode: row.run_mode as RunMode }
      : {}),
    targetHp: Number(row.target_hp),
    damageDealt: Number(row.damage_dealt),
    overtimeCoins: Number(row.overtime_coins),
    mvpHandle: asNullableString(row.mvp_handle),
    mvpUserId: asNullableString(row.mvp_user_id),
    mvpDamage: Number(row.mvp_damage ?? 0),
    finalBlowHandle: asNullableString(row.final_blow_handle),
    finalBlowUserId: asNullableString(row.final_blow_user_id),
    finalBlowGiftName: asNullableString(row.final_blow_gift_name),
    finalBlowCoins: asNullableNumber(row.final_blow_coins),
    fxNzdPerUsdSnapshot: Number(row.fx_nzd_per_usd_snapshot ?? 1.86),
    exchangeYieldSnapshot: Number(row.exchange_yield_snapshot ?? 0.47),
    taxRateSnapshot: Number(row.tax_rate_snapshot ?? 0.346),
    startedAt: String(row.started_at),
    crackedAt: asNullableString(row.cracked_at),
    finalizedAt: asNullableString(row.finalized_at),
    archivedAt: asNullableString(row.archived_at),
  };
}

/**
 * Map a camelCase `VaultRun` to `public.vault_runs` snake_case columns.
 */
export function toSupabaseVaultRun(run: VaultRun): Record<string, unknown> {
  return {
    id: run.id,
    vault_code: run.vaultCode,
    tier_id: run.tierId,
    tier_snapshot: run.tierSnapshot,
    status: run.status,
    is_simulated: run.isSimulated,
    ...(run.runMode !== undefined ? { run_mode: run.runMode } : {}),
    target_hp: run.targetHp,
    damage_dealt: run.damageDealt,
    overtime_coins: run.overtimeCoins,
    mvp_handle: run.mvpHandle,
    mvp_user_id: run.mvpUserId,
    mvp_damage: run.mvpDamage,
    final_blow_handle: run.finalBlowHandle,
    final_blow_user_id: run.finalBlowUserId,
    final_blow_gift_name: run.finalBlowGiftName,
    final_blow_coins: run.finalBlowCoins,
    fx_nzd_per_usd_snapshot: run.fxNzdPerUsdSnapshot,
    exchange_yield_snapshot: run.exchangeYieldSnapshot,
    tax_rate_snapshot: run.taxRateSnapshot,
    started_at: run.startedAt,
    cracked_at: run.crackedAt ?? null,
    finalized_at: run.finalizedAt ?? null,
    archived_at: run.archivedAt ?? null,
  };
}

/**
 * Map a `public.gift_events` snake_case row to camelCase `GiftEvent`.
 */
export function fromSupabaseGiftEvent(row: Record<string, unknown>): GiftEvent {
  return {
    id: String(row.id),
    idempotencyKey: String(row.idempotency_key),
    vaultRunId: String(row.vault_run_id),
    tiktokUserId: String(row.tiktok_user_id),
    handle: String(row.handle),
    giftId: Number(row.gift_id),
    giftName: String(row.gift_name),
    deltaCount: Number(row.delta_count),
    unitCoins: Number(row.unit_coins),
    totalCoins: Number(row.total_coins),
    phase: String(row.phase) as 'active' | 'overtime',
    isSimulated: Boolean(row.is_simulated),
    source: String(row.source) as AdapterMode,
    fxNzdPerUsdSnapshot: Number(row.fx_nzd_per_usd_snapshot),
    occurredAt: String(row.occurred_at),
    syncedAt: asNullableString(row.synced_at),
  };
}

/**
 * Map a `public.winner_payouts` snake_case row to camelCase `WinnerPayout`.
 */
export function fromSupabaseWinnerPayout(row: Record<string, unknown>): WinnerPayout {
  return {
    id: String(row.id),
    vaultRunId: String(row.vault_run_id),
    role: String(row.role) as PayoutRole,
    winnerHandle: String(row.winner_handle),
    winnerTiktokId: asNullableString(row.winner_tiktok_id),
    prizeGiftName: String(row.prize_gift_name),
    prizeCoins: Number(row.prize_coins),
    status: String(row.status) as PayoutStatus,
    estSwapUsd: Number(row.est_swap_usd),
    estSwapNzd: Number(row.est_swap_nzd),
    actualSwapUsd: asNullableNumber(row.actual_swap_usd),
    actualSwapNzd: asNullableNumber(row.actual_swap_nzd),
    proofNote: asNullableString(row.proof_note),
    createdAt: String(row.created_at),
    giftedAt: asNullableString(row.gifted_at),
    verifiedAt: asNullableString(row.verified_at),
    updatedBy: asNullableString(row.updated_by),
  };
}

/**
 * Map a camelCase `WinnerPayout` to `public.winner_payouts` snake_case columns.
 */
export function toSupabaseWinnerPayout(payout: WinnerPayout): Record<string, unknown> {
  return {
    id: payout.id,
    vault_run_id: payout.vaultRunId,
    role: payout.role,
    winner_handle: payout.winnerHandle,
    winner_tiktok_id: payout.winnerTiktokId,
    prize_gift_name: payout.prizeGiftName,
    prize_coins: payout.prizeCoins,
    status: payout.status,
    est_swap_usd: payout.estSwapUsd,
    est_swap_nzd: payout.estSwapNzd,
    actual_swap_usd: payout.actualSwapUsd ?? null,
    actual_swap_nzd: payout.actualSwapNzd ?? null,
    proof_note: payout.proofNote ?? null,
    created_at: payout.createdAt,
    gifted_at: payout.giftedAt ?? null,
    verified_at: payout.verifiedAt ?? null,
    updated_by: payout.updatedBy ?? null,
  };
}

/**
 * Map a `public.admin_commands` snake_case row to camelCase `AdminCommand`.
 */
export function fromSupabaseAdminCommand(row: Record<string, unknown>): AdminCommand {
  return {
    id: String(row.id),
    commandType: String(row.command_type) as AdminCommandType,
    payload: asObject(row.payload),
    status: String(row.status) as AdminCommand['status'],
    errorMessage: asNullableString(row.error_message),
    createdAt: String(row.created_at),
    appliedAt: asNullableString(row.applied_at),
  };
}

/**
 * Map a `public.engine_heartbeats` snake_case row to camelCase `EngineHeartbeat`.
 */
export function fromSupabaseEngineHeartbeat(
  row: Record<string, unknown>,
): EngineHeartbeat {
  const rawUsername = asNullableString(row.tiktok_username);
  return {
    engineId: String(row.engine_id),
    tiktokStatus: String(row.tiktok_status) as HeartbeatTikTokStatus,
    tiktokUsername: rawUsername && rawUsername.trim() ? rawUsername : null,
    adapterMode: String(row.adapter_mode) as AdapterMode,
    activeVaultRunId: asNullableString(row.active_vault_run_id),
    unsyncedOutboxCount: Number(row.unsynced_outbox_count ?? 0),
    eventsLastMin: Number(row.events_last_min ?? 0),
    reconnectCount: Number(row.reconnect_count ?? 0),
    lastGiftAt: asNullableString(row.last_gift_at),
    localUptimeSec: Number(row.local_uptime_sec ?? 0),
    appVersion: String(row.app_version ?? '0.1.0'),
    updatedAt: String(row.updated_at),
  };
}

/**
 * Map a `public.engine_alerts` snake_case row to camelCase `EngineAlert`.
 */
export function fromSupabaseEngineAlert(row: Record<string, unknown>): EngineAlert {
  return {
    id: String(row.id),
    severity: String(row.severity) as EngineAlert['severity'],
    category: String(row.category) as EngineAlert['category'],
    message: String(row.message),
    context: row.context ? asObject(row.context) : null,
    acknowledged: Boolean(row.acknowledged),
    createdAt: String(row.created_at),
  };
}

/**
 * Map a `public.operating_expenses` snake_case row to camelCase `OperatingExpense`.
 */
export function fromSupabaseOperatingExpense(
  row: Record<string, unknown>,
): OperatingExpense {
  return {
    id: String(row.id),
    incurredOn: String(row.incurred_on),
    category: String(row.category) as ExpenseCategory,
    vendor: String(row.vendor),
    description: String(row.description),
    currency: (String(row.currency) === 'USD' ? 'USD' : 'NZD') as ExpenseCurrency,
    originalAmount: Number(row.original_amount),
    fxNzdPerUsd: Number(row.fx_nzd_per_usd ?? 1),
    amountNzd: Number(row.amount_nzd),
    businessUsePct: Number(row.business_use_pct ?? 100),
    deductibleNzd: Number(row.deductible_nzd),
    gstIncluded: Boolean(row.gst_included),
    invoiceRef: asNullableString(row.invoice_ref),
    notes: asNullableString(row.notes),
    createdBy: asNullableString(row.created_by),
    createdAt: String(row.created_at),
  };
}

/**
 * Map a camelCase `OperatingExpense` to `public.operating_expenses` snake_case columns.
 */
export function toSupabaseOperatingExpense(
  expense: OperatingExpense,
): Record<string, unknown> {
  return {
    id: expense.id,
    incurred_on: expense.incurredOn,
    category: expense.category,
    vendor: expense.vendor,
    description: expense.description,
    currency: expense.currency,
    original_amount: expense.originalAmount,
    fx_nzd_per_usd: expense.fxNzdPerUsd,
    amount_nzd: expense.amountNzd,
    business_use_pct: expense.businessUsePct,
    deductible_nzd: expense.deductibleNzd,
    gst_included: expense.gstIncluded,
    invoice_ref: expense.invoiceRef ?? null,
    notes: expense.notes ?? null,
    created_by: expense.createdBy ?? null,
    created_at: expense.createdAt,
  };
}

export interface LiveOpsState {
  heartbeat: EngineHeartbeat | null;
  alerts: EngineAlert[];
  activeRun: VaultRun | null;
  tiers: VaultTier[];
  settings: AdminSettings | null;
  recentCommands: AdminCommand[];
}

export type WinnerPayoutWithRun = WinnerPayout & {
  vaultCode?: string;
  runIsSimulated?: boolean;
  runMode?: RunMode;
};

/**
 * Verify that the currently authenticated user exists in `public.admin_users`.
 */
export async function checkAdminMembership(userId: string): Promise<boolean> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('admin_users')
    .select('user_id')
    .eq('user_id', userId)
    .maybeSingle();

  if (error) {
    throw new Error(`Failed to verify admin access: ${error.message}`);
  }
  return Boolean(data);
}

async function resolveCurrentUserId(explicitUserId?: string | null): Promise<string | null> {
  if (explicitUserId) return explicitUserId;
  const client = getSupabaseClient();
  const { data } = await client.auth.getUser();
  return data.user?.id ?? null;
}

/**
 * Queue a remote command in `public.admin_commands` (`status = 'pending'`) for the local engine.
 */
export async function sendAdminCommand(
  commandType: AdminCommandType,
  payload: Record<string, unknown> = {},
): Promise<void> {
  const client = getSupabaseClient();
  const { error } = await client.from('admin_commands').insert({
    command_type: commandType,
    payload,
    status: 'pending',
  });
  if (error) {
    throw new Error(`Failed to queue command ${commandType}: ${error.message}`);
  }
}

/**
 * Fetch the Live Ops dashboard state: latest heartbeat, alerts, active live vault run,
 * tiers, singleton admin settings, and recent admin commands.
 */
export async function fetchLiveOpsState(): Promise<LiveOpsState> {
  const client = getSupabaseClient();

  const [hbRes, alertsRes, runsRes, tiersRes, settingsRes, commandsRes] =
    await Promise.all([
      client
        .from('engine_heartbeats')
        .select('*')
        .order('updated_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      client
        .from('engine_alerts')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(30),
      client
        .from('vault_runs')
        .select('*')
        .eq('is_simulated', false)
        .order('started_at', { ascending: false })
        .limit(8),
      client
        .from('vault_tiers')
        .select('*')
        .order('sort_order', { ascending: true }),
      client.from('admin_settings').select('*').eq('id', 1).maybeSingle(),
      client
        .from('admin_commands')
        .select('*')
        .order('created_at', { ascending: false })
        .limit(12),
    ]);

  if (hbRes.error) throw new Error(`Heartbeat fetch failed: ${hbRes.error.message}`);
  if (alertsRes.error) throw new Error(`Alerts fetch failed: ${alertsRes.error.message}`);
  if (runsRes.error) throw new Error(`Vault runs fetch failed: ${runsRes.error.message}`);
  if (tiersRes.error) throw new Error(`Tiers fetch failed: ${tiersRes.error.message}`);
  if (settingsRes.error) {
    throw new Error(`Settings fetch failed: ${settingsRes.error.message}`);
  }
  if (commandsRes.error) {
    throw new Error(`Commands fetch failed: ${commandsRes.error.message}`);
  }

  const heartbeat = hbRes.data
    ? fromSupabaseEngineHeartbeat(hbRes.data as Record<string, unknown>)
    : null;
  const runs = (runsRes.data ?? []).map((row) =>
    fromSupabaseVaultRun(row as Record<string, unknown>),
  );

  let activeRun: VaultRun | null = null;
  if (heartbeat?.activeVaultRunId) {
    activeRun = runs.find((run) => run.id === heartbeat.activeVaultRunId) ?? null;
  }
  if (!activeRun) {
    activeRun =
      runs.find(
        (run) =>
          run.status === 'active' ||
          run.status === 'overtime' ||
          run.status === 'celebrate',
      ) ??
      runs[0] ??
      null;
  }

  return {
    heartbeat,
    alerts: (alertsRes.data ?? []).map((row) =>
      fromSupabaseEngineAlert(row as Record<string, unknown>),
    ),
    activeRun,
    tiers: (tiersRes.data ?? []).map((row) =>
      fromSupabaseVaultTier(row as Record<string, unknown>),
    ),
    settings: settingsRes.data
      ? fromSupabaseAdminSettings(settingsRes.data as Record<string, unknown>)
      : null,
    recentCommands: (commandsRes.data ?? []).map((row) =>
      fromSupabaseAdminCommand(row as Record<string, unknown>),
    ),
  };
}

/**
 * Mark an engine alert row as acknowledged in `public.engine_alerts`.
 */
export async function acknowledgeAlert(alertId: string): Promise<void> {
  const client = getSupabaseClient();
  const { error } = await client
    .from('engine_alerts')
    .update({ acknowledged: true })
    .eq('id', alertId);
  if (error) {
    throw new Error(`Failed to acknowledge alert: ${error.message}`);
  }
}

/**
 * Fetch recent `vault_runs` (real runs only by default) for selection modals and summaries.
 */
export async function fetchRecentVaultRuns(options?: {
  includeSimulated?: boolean;
  limit?: number;
}): Promise<VaultRun[]> {
  const client = getSupabaseClient();
  let query = client
    .from('vault_runs')
    .select('*')
    .order('started_at', { ascending: false })
    .limit(options?.limit ?? 25);

  if (!options?.includeSimulated) {
    query = query.eq('is_simulated', false);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(`Failed to load vault runs: ${error.message}`);
  }
  return (data ?? []).map((row) =>
    fromSupabaseVaultRun(row as Record<string, unknown>),
  );
}

/**
 * Fetch `winner_payouts` joined with parent `vault_runs`, excluding simulated runs by default.
 */
export async function fetchWinnerPayouts(options?: {
  status?: PayoutStatus | 'all';
  includeSimulated?: boolean;
}): Promise<WinnerPayoutWithRun[]> {
  const client = getSupabaseClient();
  let query = client
    .from('winner_payouts')
    .select('*, vault_runs(vault_code, is_simulated, run_mode)')
    .order('created_at', { ascending: false });

  if (options?.status && options.status !== 'all') {
    query = query.eq('status', options.status);
  }

  const { data, error } = await query;
  if (error) {
    throw new Error(`Failed to load winner payouts: ${error.message}`);
  }

  const includeSimulated = Boolean(options?.includeSimulated);
  const mapped: WinnerPayoutWithRun[] = [];

  for (const rawRow of data ?? []) {
    const row = rawRow as Record<string, unknown>;
    const relObj = unwrapVaultRunRelation(row.vault_runs);
    const runIsSimulated =
      relObj.is_simulated !== undefined ? Boolean(relObj.is_simulated) : undefined;

    if (!includeSimulated && runIsSimulated) {
      continue;
    }

    mapped.push({
      ...fromSupabaseWinnerPayout(row),
      vaultCode: relObj.vault_code != null ? String(relObj.vault_code) : undefined,
      runIsSimulated,
      runMode:
        relObj.run_mode === 'beta' || relObj.run_mode === 'real' || relObj.run_mode === 'sandbox'
          ? (relObj.run_mode as RunMode)
          : undefined,
    });
  }

  return mapped;
}

const SUPABASE_PAGE_SIZE = 1000;

function unwrapVaultRunRelation(relRaw: unknown): Record<string, unknown> {
  const rel = Array.isArray(relRaw) ? relRaw[0] : relRaw;
  return asObject(rel);
}

async function fetchAllPages(
  queryLabel: string,
  fetchPage: (
    from: number,
    to: number,
  ) => PromiseLike<{ data: unknown[] | null; error: { message: string } | null }>,
): Promise<Record<string, unknown>[]> {
  const rows: Record<string, unknown>[] = [];
  for (let offset = 0; ; offset += SUPABASE_PAGE_SIZE) {
    const { data, error } = await fetchPage(
      offset,
      offset + SUPABASE_PAGE_SIZE - 1,
    );
    if (error) {
      throw new Error(`${queryLabel} failed: ${error.message}`);
    }
    const batch = (data ?? []) as Record<string, unknown>[];
    rows.push(...batch);
    if (batch.length < SUPABASE_PAGE_SIZE) {
      break;
    }
  }
  return rows;
}

/**
 * Map a partial camelCase `AdminSettings` patch to `public.admin_settings` snake_case columns.
 * Excludes `id` so singleton row identity is never overwritten.
 */
export function toSupabaseAdminSettingsPatch(
  patch: Partial<AdminSettings>,
): Record<string, unknown> {
  const mapped: Record<string, unknown> = {};
  if (patch.nzdPerUsd !== undefined) mapped.nzd_per_usd = patch.nzdPerUsd;
  if (patch.exchangeYieldMode !== undefined) {
    mapped.exchange_yield_mode = patch.exchangeYieldMode;
  }
  if (patch.exchangeYieldRate !== undefined) {
    mapped.exchange_yield_rate = patch.exchangeYieldRate;
  }
  if (patch.nzMarginalTaxRate !== undefined) {
    mapped.nz_marginal_tax_rate = patch.nzMarginalTaxRate;
  }
  if (patch.nzAccLevyRate !== undefined) {
    mapped.nz_acc_levy_rate = patch.nzAccLevyRate;
  }
  if (patch.activeSkin !== undefined) mapped.active_skin = patch.activeSkin;
  if (patch.activeTierId !== undefined) mapped.active_tier_id = patch.activeTierId;
  if (patch.overtimeDurationSec !== undefined) {
    mapped.overtime_duration_sec = patch.overtimeDurationSec;
  }
  if (patch.celebrateDurationSec !== undefined) {
    mapped.celebrate_duration_sec = patch.celebrateDurationSec;
  }
  if (patch.autoRolloverNextVault !== undefined) {
    mapped.auto_rollover_next_vault = patch.autoRolloverNextVault;
  }
  if (patch.allowSameUserDoubleWin !== undefined) {
    mapped.allow_same_user_double_win = patch.allowSameUserDoubleWin;
  }
  if (patch.runMode !== undefined) {
    mapped.run_mode = patch.runMode;
  }
  if (patch.updatedAt !== undefined) mapped.updated_at = patch.updatedAt;
  return mapped;
}

/**
 * Update singleton `id = 1` row in `public.admin_settings` and return the saved `AdminSettings`.
 */
export async function updateAdminSettings(
  patch: Partial<AdminSettings>,
): Promise<AdminSettings> {
  const client = getSupabaseClient();
  const snakePatch: Record<string, unknown> = {
    ...toSupabaseAdminSettingsPatch(patch),
    updated_at: patch.updatedAt ?? new Date().toISOString(),
  };

  const { data, error } = await client
    .from('admin_settings')
    .update(snakePatch)
    .eq('id', 1)
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to update admin settings: ${error.message}`);
  }
  return fromSupabaseAdminSettings(data as Record<string, unknown>);
}

/**
 * Fetch real (`is_simulated = false`) gift events, payouts, and vault runs
 * for NZ IRD period P&L KPIs, rolling 12-month GST threshold tracking, and CSV exports.
 */
export async function fetchAccountingData(params: {
  startIso: string;
  endIso: string;
  rolling12mStartIso: string;
  expenseStartDateNz?: string;
  expenseEndDateNz?: string;
}): Promise<{
  giftsInPeriod: GiftEvent[];
  rolling12mGifts: GiftEvent[];
  payouts: WinnerPayout[];
  runs: VaultRun[];
  operatingExpenses: OperatingExpense[];
}> {
  const client = getSupabaseClient();

  const [periodGiftRows, rollingGiftRows, payoutRows, runRows, expenseRows] =
    await Promise.all([
      fetchAllPages('Period gift events fetch', (from, to) =>
        client
          .from('gift_events')
          .select('*')
          .eq('is_simulated', false)
          .gte('occurred_at', params.startIso)
          .lte('occurred_at', params.endIso)
          .order('occurred_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      ),
      fetchAllPages('Rolling 12m gift events fetch', (from, to) =>
        client
          .from('gift_events')
          .select('*')
          .eq('is_simulated', false)
          .gte('occurred_at', params.rolling12mStartIso)
          .order('occurred_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      ),
      fetchAllPages('Winner payouts fetch', (from, to) =>
        client
          .from('winner_payouts')
          .select('*, vault_runs(vault_code, is_simulated)')
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      ),
      fetchAllPages('Vault runs fetch', (from, to) =>
        client
          .from('vault_runs')
          .select('*')
          .eq('is_simulated', false)
          .gte('started_at', params.startIso)
          .lte('started_at', params.endIso)
          .order('started_at', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      ),
      fetchAllPages('Operating expenses fetch', (from, to) => {
        let q = client
          .from('operating_expenses')
          .select('*')
          .order('incurred_on', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to);
        if (params.expenseStartDateNz) {
          q = q.gte('incurred_on', params.expenseStartDateNz);
        }
        if (params.expenseEndDateNz) {
          q = q.lte('incurred_on', params.expenseEndDateNz);
        }
        return q;
      }),
    ]);

  const payouts: WinnerPayout[] = [];
  for (const row of payoutRows) {
    const relObj = unwrapVaultRunRelation(row.vault_runs);
    if (Boolean(relObj.is_simulated)) {
      continue;
    }
    payouts.push(fromSupabaseWinnerPayout(row));
  }

  return {
    giftsInPeriod: periodGiftRows.map(fromSupabaseGiftEvent),
    rolling12mGifts: rollingGiftRows.map(fromSupabaseGiftEvent),
    payouts,
    runs: runRows.map(fromSupabaseVaultRun),
    operatingExpenses: expenseRows.map(fromSupabaseOperatingExpense),
  };
}

/**
 * Record a deductible business operating expense in `public.operating_expenses`.
 */
export async function createOperatingExpense(input: {
  incurredOn: string;
  category: ExpenseCategory;
  vendor: string;
  description: string;
  currency: ExpenseCurrency;
  originalAmount: number;
  fxNzdPerUsd: number;
  businessUsePct: number;
  gstIncluded: boolean;
  invoiceRef?: string | null;
  notes?: string | null;
}): Promise<OperatingExpense> {
  const validation = validateOperatingExpenseInput(input);
  if (!validation.ok) {
    throw new Error(validation.error);
  }

  const client = getSupabaseClient();
  const createdBy = await resolveCurrentUserId();
  const computed = computeOperatingExpenseAmounts({
    currency: input.currency,
    originalAmount: input.originalAmount,
    fxNzdPerUsd: input.fxNzdPerUsd,
    businessUsePct: input.businessUsePct,
  });

  const { data, error } = await client
    .from('operating_expenses')
    .insert({
      incurred_on: input.incurredOn.trim(),
      category: input.category,
      vendor: input.vendor.trim(),
      description: input.description.trim(),
      currency: input.currency,
      original_amount: input.originalAmount,
      fx_nzd_per_usd: computed.fxNzdPerUsd,
      amount_nzd: computed.amountNzd,
      business_use_pct: input.businessUsePct,
      deductible_nzd: computed.deductibleNzd,
      gst_included: input.gstIncluded,
      invoice_ref: input.invoiceRef?.trim() || null,
      notes: input.notes?.trim() || null,
      created_by: createdBy,
    })
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to save operating expense: ${error.message}`);
  }
  return fromSupabaseOperatingExpense(data as Record<string, unknown>);
}

/**
 * Delete a recorded operating expense row by ID.
 */
export async function deleteOperatingExpense(expenseId: string): Promise<void> {
  const client = getSupabaseClient();
  const { error } = await client
    .from('operating_expenses')
    .delete()
    .eq('id', expenseId);

  if (error) {
    throw new Error(`Failed to delete operating expense: ${error.message}`);
  }
}

/**
 * Fetch specific real (`is_simulated = false`) `vault_runs` by ID so CSV exports
 * always resolve `vaultCode` even when a run started before the period window.
 */
export async function fetchVaultRunsByIds(ids: string[]): Promise<VaultRun[]> {
  const uniqueIds = Array.from(new Set(ids.map((id) => id.trim()).filter(Boolean)));
  if (uniqueIds.length === 0) return [];

  const client = getSupabaseClient();
  const runs: VaultRun[] = [];
  const chunkSize = 50;

  for (let i = 0; i < uniqueIds.length; i += chunkSize) {
    const chunk = uniqueIds.slice(i, i + chunkSize);
    const { data, error } = await client
      .from('vault_runs')
      .select('*')
      .eq('is_simulated', false)
      .in('id', chunk);

    if (error) {
      throw new Error(`Failed to fetch referenced vault runs: ${error.message}`);
    }
    for (const row of data ?? []) {
      runs.push(fromSupabaseVaultRun(row as Record<string, unknown>));
    }
  }
  return runs;
}

/**
 * Fetch paginated read-only `gift_events` ledger joined with `vault_runs.vault_code`.
 * Excludes simulated rows by default unless `includeSimulated` is true.
 */
export async function fetchGiftAuditLog(params: {
  handleSearch?: string;
  vaultRunId?: string;
  phase?: 'active' | 'overtime' | 'all';
  runModeFilter?: 'all' | 'real' | 'beta';
  includeSimulated?: boolean;
  startIso?: string;
  endIso?: string;
  page: number;
  pageSize: number;
}): Promise<{
  rows: Array<GiftEvent & { vaultCode?: string; runMode?: RunMode }>;
  totalCount: number;
}> {
  const client = getSupabaseClient();
  const safePage = Math.max(1, Math.floor(params.page));
  const safePageSize = Math.max(1, Math.floor(params.pageSize));
  const from = (safePage - 1) * safePageSize;
  const to = from + safePageSize - 1;

  const selectJoin =
    params.runModeFilter && params.runModeFilter !== 'all'
      ? '*, vault_runs!inner(vault_code, run_mode)'
      : '*, vault_runs(vault_code, run_mode)';

  let query = client
    .from('gift_events')
    .select(selectJoin, { count: 'exact' })
    .order('occurred_at', { ascending: false })
    .order('id', { ascending: false })
    .range(from, to);

  if (!params.includeSimulated) {
    query = query.eq('is_simulated', false);
  }
  if (params.runModeFilter && params.runModeFilter !== 'all') {
    query = query.eq('vault_runs.run_mode', params.runModeFilter);
  }
  if (params.vaultRunId && params.vaultRunId !== 'all') {
    query = query.eq('vault_run_id', params.vaultRunId);
  }
  if (params.phase && params.phase !== 'all') {
    query = query.eq('phase', params.phase);
  }
  if (params.startIso) {
    query = query.gte('occurred_at', params.startIso);
  }
  if (params.endIso) {
    query = query.lte('occurred_at', params.endIso);
  }
  const cleanSearch = params.handleSearch?.trim();
  if (cleanSearch) {
    const escaped = cleanSearch.replace(/[\\%_]/g, (ch) => `\\${ch}`);
    query = query.ilike('handle', `%${escaped}%`);
  }

  const { data, error, count } = await query;
  if (error) {
    throw new Error(`Failed to load gift audit log: ${error.message}`);
  }

  const rows = (data ?? []).map((rawRow) => {
    const row = rawRow as Record<string, unknown>;
    const relObj = unwrapVaultRunRelation(row.vault_runs);
    return {
      ...fromSupabaseGiftEvent(row),
      vaultCode: relObj.vault_code != null ? String(relObj.vault_code) : undefined,
      runMode:
        relObj.run_mode === 'beta' || relObj.run_mode === 'real' || relObj.run_mode === 'sandbox'
          ? (relObj.run_mode as RunMode)
          : undefined,
    };
  });

  return {
    rows,
    totalCount: count ?? 0,
  };
}

/**
 * Create a manual `network_bonus` payout record in `public.winner_payouts`.
 */
export async function createNetworkBonusPayout(input: {
  vaultRunId: string;
  winnerHandle: string;
  winnerTiktokId?: string | null;
  prizeGiftName: string;
  prizeCoins: number;
  estSwapUsd: number;
  estSwapNzd: number;
  proofNote?: string | null;
  updatedBy?: string | null;
}): Promise<WinnerPayout> {
  const client = getSupabaseClient();
  const updatedBy = await resolveCurrentUserId(input.updatedBy);
  const cleanHandle = input.winnerHandle.trim();
  const formattedHandle = cleanHandle.startsWith('@')
    ? cleanHandle
    : `@${cleanHandle}`;

  const row = {
    id: crypto.randomUUID(),
    vault_run_id: input.vaultRunId,
    role: 'network_bonus' as const,
    winner_handle: formattedHandle,
    winner_tiktok_id: input.winnerTiktokId?.trim() || null,
    prize_gift_name: input.prizeGiftName.trim(),
    prize_coins: Math.floor(input.prizeCoins),
    status: 'pending' as const,
    est_swap_usd: input.estSwapUsd,
    est_swap_nzd: input.estSwapNzd,
    actual_swap_usd: null,
    actual_swap_nzd: null,
    proof_note: input.proofNote?.trim() || null,
    created_at: new Date().toISOString(),
    gifted_at: null,
    verified_at: null,
    updated_by: updatedBy,
  };

  const { data, error } = await client
    .from('winner_payouts')
    .insert(row)
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to create network bonus payout: ${error.message}`);
  }
  return fromSupabaseWinnerPayout(data as Record<string, unknown>);
}

/**
 * Mark a payout as `gifted` with optional actual swap USD/NZD cost and proof note.
 */
export async function markPayoutGifted(input: {
  payoutId: string;
  actualSwapUsd?: number | null;
  actualSwapNzd?: number | null;
  proofNote?: string | null;
  existingGiftedAt?: string | null;
  updatedBy?: string | null;
}): Promise<WinnerPayout> {
  const client = getSupabaseClient();
  const updatedBy = await resolveCurrentUserId(input.updatedBy);

  const { data, error } = await client
    .from('winner_payouts')
    .update({
      status: 'gifted',
      gifted_at: input.existingGiftedAt ?? new Date().toISOString(),
      actual_swap_usd: input.actualSwapUsd ?? null,
      actual_swap_nzd: input.actualSwapNzd ?? null,
      proof_note: input.proofNote?.trim() || null,
      updated_by: updatedBy,
    })
    .eq('id', input.payoutId)
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to mark payout gifted: ${error.message}`);
  }
  return fromSupabaseWinnerPayout(data as Record<string, unknown>);
}

/**
 * Mark a payout as `verified` (preserving `gifted_at` or setting it if missing).
 */
export async function verifyPayout(input: {
  payoutId: string;
  existingGiftedAt?: string | null;
  updatedBy?: string | null;
}): Promise<WinnerPayout> {
  const client = getSupabaseClient();
  const updatedBy = await resolveCurrentUserId(input.updatedBy);
  const nowIso = new Date().toISOString();

  const { data, error } = await client
    .from('winner_payouts')
    .update({
      status: 'verified',
      gifted_at: input.existingGiftedAt ?? nowIso,
      verified_at: nowIso,
      updated_by: updatedBy,
    })
    .eq('id', input.payoutId)
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to verify payout: ${error.message}`);
  }
  return fromSupabaseWinnerPayout(data as Record<string, unknown>);
}

/**
 * Void a payout with a mandatory audit reason recorded in `proof_note`.
 */
export async function voidPayout(input: {
  payoutId: string;
  reason: string;
  existingProofNote?: string | null;
  updatedBy?: string | null;
}): Promise<WinnerPayout> {
  const validated = validateVoidReason(input.reason);
  if (!validated.ok) {
    throw new Error(validated.error);
  }

  const client = getSupabaseClient();
  const updatedBy = await resolveCurrentUserId(input.updatedBy);
  const existing = input.existingProofNote?.trim();
  const proofNote = existing
    ? `${existing} | VOID: ${validated.reason}`
    : `VOID: ${validated.reason}`;

  const { data, error } = await client
    .from('winner_payouts')
    .update({
      status: 'void',
      proof_note: proofNote,
      updated_by: updatedBy,
    })
    .eq('id', input.payoutId)
    .select('*')
    .single();

  if (error) {
    throw new Error(`Failed to void payout: ${error.message}`);
  }
  return fromSupabaseWinnerPayout(data as Record<string, unknown>);
}
