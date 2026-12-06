-- Non-destructive RLS hardening: private.is_admin(), (SELECT auth.uid()) initPlan, covering FK indexes

CREATE SCHEMA IF NOT EXISTS private;
REVOKE ALL ON SCHEMA private FROM PUBLIC;
REVOKE ALL ON SCHEMA private FROM anon;
GRANT USAGE ON SCHEMA private TO authenticated;

CREATE OR REPLACE FUNCTION private.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.admin_users
    WHERE user_id = (SELECT auth.uid())
  );
$$;

REVOKE ALL ON FUNCTION private.is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION private.is_admin() FROM anon;
GRANT EXECUTE ON FUNCTION private.is_admin() TO authenticated;

-- Update RLS policies in-place without dropping
ALTER POLICY admin_users_self_select ON public.admin_users
  USING (user_id = (SELECT auth.uid()));

ALTER POLICY admin_all_vault_tiers ON public.vault_tiers
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));

ALTER POLICY admin_all_admin_settings ON public.admin_settings
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));

ALTER POLICY admin_all_vault_runs ON public.vault_runs
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));

ALTER POLICY admin_all_gift_events ON public.gift_events
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));

ALTER POLICY admin_all_winner_payouts ON public.winner_payouts
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));

ALTER POLICY admin_all_admin_commands ON public.admin_commands
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));

ALTER POLICY admin_all_engine_heartbeats ON public.engine_heartbeats
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));

ALTER POLICY admin_all_engine_alerts ON public.engine_alerts
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));

-- Revoke authenticated execute on legacy public.is_admin() so it cannot be called over Data API RPC
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.is_admin() FROM anon;
REVOKE ALL ON FUNCTION public.is_admin() FROM authenticated;

-- Covering FK indexes
CREATE INDEX IF NOT EXISTS idx_admin_settings_active_tier_id
  ON public.admin_settings (active_tier_id);

CREATE INDEX IF NOT EXISTS idx_vault_runs_tier_id
  ON public.vault_runs (tier_id);

CREATE INDEX IF NOT EXISTS idx_winner_payouts_updated_by
  ON public.winner_payouts (updated_by);
