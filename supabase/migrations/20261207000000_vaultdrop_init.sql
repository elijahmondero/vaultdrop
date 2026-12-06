-- VaultDrop initial Supabase schema, RLS policies, indexes, realtime, and seed data

-- 1. Admin users allowlist
CREATE TABLE IF NOT EXISTS public.admin_users (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Vault tiers catalog
CREATE TABLE IF NOT EXISTS public.vault_tiers (
  id text PRIMARY KEY,
  sort_order integer NOT NULL,
  name text NOT NULL,
  prize_name text NOT NULL,
  mvp_coins integer NOT NULL,
  final_name text NOT NULL,
  final_coins integer NOT NULL,
  net_coins integer NOT NULL,
  target_hp integer NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 3. Singleton admin settings
CREATE TABLE IF NOT EXISTS public.admin_settings (
  id integer PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  nzd_per_usd numeric(10,4) NOT NULL DEFAULT 1.86,
  exchange_yield_mode text NOT NULL DEFAULT 'inapp' CHECK (exchange_yield_mode IN ('inapp', 'cashout_gst')),
  exchange_yield_rate numeric(6,4) NOT NULL DEFAULT 0.47,
  nz_marginal_tax_rate numeric(6,4) NOT NULL DEFAULT 0.33,
  nz_acc_levy_rate numeric(6,4) NOT NULL DEFAULT 0.016,
  active_skin text NOT NULL DEFAULT 'christmas' CHECK (active_skin IN ('christmas', 'newyear', 'cyber')),
  active_tier_id text NOT NULL DEFAULT 'galaxy' REFERENCES public.vault_tiers(id),
  overtime_duration_sec integer NOT NULL DEFAULT 180,
  celebrate_duration_sec integer NOT NULL DEFAULT 6,
  auto_rollover_next_vault boolean NOT NULL DEFAULT true,
  allow_same_user_double_win boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 4. Vault runs
CREATE TABLE IF NOT EXISTS public.vault_runs (
  id uuid PRIMARY KEY,
  vault_code text NOT NULL,
  tier_id text NOT NULL REFERENCES public.vault_tiers(id),
  tier_snapshot jsonb NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'overtime', 'celebrate', 'completed', 'archived')),
  is_simulated boolean NOT NULL DEFAULT false,
  target_hp integer NOT NULL,
  damage_dealt integer NOT NULL DEFAULT 0,
  overtime_coins integer NOT NULL DEFAULT 0,
  mvp_handle text,
  mvp_user_id text,
  mvp_damage integer NOT NULL DEFAULT 0,
  final_blow_handle text,
  final_blow_user_id text,
  final_blow_gift_name text,
  final_blow_coins integer,
  fx_nzd_per_usd_snapshot numeric(10,4),
  exchange_yield_snapshot numeric(6,4),
  tax_rate_snapshot numeric(6,4),
  started_at timestamptz NOT NULL,
  cracked_at timestamptz,
  finalized_at timestamptz,
  archived_at timestamptz
);

-- 5. Gift events ledger
CREATE TABLE IF NOT EXISTS public.gift_events (
  id uuid PRIMARY KEY,
  idempotency_key text NOT NULL UNIQUE,
  vault_run_id uuid NOT NULL REFERENCES public.vault_runs(id) ON DELETE CASCADE,
  tiktok_user_id text NOT NULL,
  handle text NOT NULL,
  gift_id integer NOT NULL,
  gift_name text NOT NULL,
  delta_count integer NOT NULL,
  unit_coins integer NOT NULL,
  total_coins integer NOT NULL,
  phase text NOT NULL CHECK (phase IN ('active', 'overtime')),
  is_simulated boolean NOT NULL DEFAULT false,
  source text NOT NULL CHECK (source IN ('tiktok_connector', 'tikfinity', 'simulator')),
  fx_nzd_per_usd_snapshot numeric(10,4) NOT NULL,
  occurred_at timestamptz NOT NULL,
  synced_at timestamptz NOT NULL DEFAULT now()
);

-- 6. Winner payout fulfillment queue
CREATE TABLE IF NOT EXISTS public.winner_payouts (
  id uuid PRIMARY KEY,
  vault_run_id uuid NOT NULL REFERENCES public.vault_runs(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('mvp', 'final_blow', 'network_bonus')),
  winner_handle text NOT NULL,
  winner_tiktok_id text,
  prize_gift_name text NOT NULL,
  prize_coins integer NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'gifted', 'verified', 'void')),
  est_swap_usd numeric(12,2) NOT NULL,
  est_swap_nzd numeric(12,2) NOT NULL,
  actual_swap_usd numeric(12,2),
  actual_swap_nzd numeric(12,2),
  proof_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  gifted_at timestamptz,
  verified_at timestamptz,
  updated_by uuid REFERENCES auth.users(id)
);

-- 7. Remote admin commands queue
CREATE TABLE IF NOT EXISTS public.admin_commands (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  command_type text NOT NULL CHECK (command_type IN ('swap_skin', 'queue_tier', 'reset_vault', 'start_next_vault', 'broadcast_verified_drop', 'switch_adapter', 'simulate_gift')),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'applied', 'failed')),
  error_message text,
  created_at timestamptz NOT NULL DEFAULT now(),
  applied_at timestamptz
);

-- 8. Engine heartbeats
CREATE TABLE IF NOT EXISTS public.engine_heartbeats (
  engine_id text PRIMARY KEY,
  tiktok_status text NOT NULL CHECK (tiktok_status IN ('connected', 'connecting', 'reconnecting', 'disconnected', 'simulator')),
  tiktok_username text NOT NULL DEFAULT '',
  adapter_mode text NOT NULL CHECK (adapter_mode IN ('tiktok_connector', 'tikfinity', 'simulator')),
  active_vault_run_id uuid,
  unsynced_outbox_count integer NOT NULL DEFAULT 0,
  events_last_min integer NOT NULL DEFAULT 0,
  reconnect_count integer NOT NULL DEFAULT 0,
  last_gift_at timestamptz,
  local_uptime_sec integer NOT NULL DEFAULT 0,
  app_version text NOT NULL DEFAULT '0.1.0',
  updated_at timestamptz NOT NULL DEFAULT now()
);

-- 9. Engine operational alerts
CREATE TABLE IF NOT EXISTS public.engine_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  severity text NOT NULL CHECK (severity IN ('info', 'warn', 'error')),
  category text NOT NULL CHECK (category IN ('tiktok', 'supabase', 'game', 'accounting')),
  message text NOT NULL,
  context jsonb NOT NULL DEFAULT '{}'::jsonb,
  acknowledged boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Indexes
CREATE INDEX IF NOT EXISTS idx_gift_events_vault_run_occurred_at
  ON public.gift_events (vault_run_id, occurred_at);

CREATE INDEX IF NOT EXISTS idx_gift_events_occurred_at
  ON public.gift_events (occurred_at);

CREATE INDEX IF NOT EXISTS idx_winner_payouts_status_gifted_at
  ON public.winner_payouts (status, gifted_at);

CREATE INDEX IF NOT EXISTS idx_winner_payouts_vault_run_id
  ON public.winner_payouts (vault_run_id);

CREATE INDEX IF NOT EXISTS idx_admin_commands_status_created_at
  ON public.admin_commands (status, created_at);

CREATE INDEX IF NOT EXISTS idx_engine_alerts_acknowledged_created_at
  ON public.engine_alerts (acknowledged, created_at DESC);

-- Admin helper function
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.admin_users
    WHERE user_id = auth.uid()
  );
$$;

REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_admin() FROM anon;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;

-- Enable Row Level Security on all tables and deny anon access
ALTER TABLE public.admin_users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vault_tiers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vault_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.gift_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.winner_payouts ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.admin_commands ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.engine_heartbeats ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.engine_alerts ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.admin_users FROM anon;
REVOKE ALL ON public.vault_tiers FROM anon;
REVOKE ALL ON public.admin_settings FROM anon;
REVOKE ALL ON public.vault_runs FROM anon;
REVOKE ALL ON public.gift_events FROM anon;
REVOKE ALL ON public.winner_payouts FROM anon;
REVOKE ALL ON public.admin_commands FROM anon;
REVOKE ALL ON public.engine_heartbeats FROM anon;
REVOKE ALL ON public.engine_alerts FROM anon;

-- Authenticated RLS policies
CREATE POLICY admin_users_self_select
  ON public.admin_users
  FOR SELECT
  TO authenticated
  USING (user_id = auth.uid());

CREATE POLICY admin_all_vault_tiers
  ON public.vault_tiers
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY admin_all_admin_settings
  ON public.admin_settings
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY admin_all_vault_runs
  ON public.vault_runs
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY admin_all_gift_events
  ON public.gift_events
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY admin_all_winner_payouts
  ON public.winner_payouts
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY admin_all_admin_commands
  ON public.admin_commands
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY admin_all_engine_heartbeats
  ON public.engine_heartbeats
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

CREATE POLICY admin_all_engine_alerts
  ON public.engine_alerts
  FOR ALL
  TO authenticated
  USING (public.is_admin())
  WITH CHECK (public.is_admin());

-- Realtime publication for admin_commands (guarded for idempotent re-runs)
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_publication WHERE pubname = 'supabase_realtime') THEN
    IF NOT EXISTS (
      SELECT 1
      FROM pg_publication_tables
      WHERE pubname = 'supabase_realtime'
        AND schemaname = 'public'
        AND tablename = 'admin_commands'
    ) THEN
      ALTER PUBLICATION supabase_realtime ADD TABLE public.admin_commands;
    END IF;
  END IF;
END
$$;

-- Seed default vault tiers
INSERT INTO public.vault_tiers (
  id,
  sort_order,
  name,
  prize_name,
  mvp_coins,
  final_name,
  final_coins,
  net_coins,
  target_hp,
  is_active
)
VALUES
  ('galaxy', 1, 'Galaxy Vault', 'Galaxy', 1000, 'Cap', 99, 60, 2600, true),
  ('whale', 2, 'Whale Vault', 'Whale Diving', 2150, 'Sunglasses', 199, 150, 5600, true),
  ('interstellar', 3, 'Interstellar Vault', 'Interstellar', 10000, 'Money Gun', 500, 800, 26000, true),
  ('lion', 4, 'Lion Vault', 'Lion', 29999, 'Galaxy', 1000, 2500, 78000, true),
  ('ttu', 5, 'TTU Vault', 'TTU Banner', 44999, 'Whale', 2150, 4851, 123000, true)
ON CONFLICT (id) DO NOTHING;

-- Seed singleton admin_settings
INSERT INTO public.admin_settings (
  id,
  nzd_per_usd,
  exchange_yield_mode,
  exchange_yield_rate,
  nz_marginal_tax_rate,
  nz_acc_levy_rate,
  active_skin,
  active_tier_id,
  overtime_duration_sec,
  celebrate_duration_sec,
  auto_rollover_next_vault,
  allow_same_user_double_win
)
VALUES (
  1,
  1.86,
  'inapp',
  0.47,
  0.33,
  0.016,
  'christmas',
  'galaxy',
  180,
  6,
  true,
  true
)
ON CONFLICT (id) DO NOTHING;
