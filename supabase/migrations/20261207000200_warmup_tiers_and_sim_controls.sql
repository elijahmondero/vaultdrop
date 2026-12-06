-- VaultDrop Warm-up Tiers (Free Likes Ranking Only & 1-Coin Rose Vault) + Sim Controls

ALTER TABLE public.vault_tiers
  ADD COLUMN IF NOT EXISTS damage_mode text NOT NULL DEFAULT 'all_gifts'
  CHECK (damage_mode IN ('all_gifts', 'likes_only', 'one_coin_only'));

INSERT INTO public.vault_tiers (
  id, sort_order, name, prize_name, mvp_coins, final_name, final_coins, net_coins, target_hp, damage_mode, is_active
) VALUES
  ('likes_warmup', -1, 'Free Likes Vault', 'Ranking Only', 0, 'Final Tap', 0, 0, 5000, 'likes_only', true),
  ('rose_trial', 0, '1-Coin Rose Vault', 'Doughnut', 30, 'Rose', 1, 5, 100, 'one_coin_only', true)
ON CONFLICT (id) DO UPDATE SET
  sort_order = EXCLUDED.sort_order,
  name = EXCLUDED.name,
  prize_name = EXCLUDED.prize_name,
  mvp_coins = EXCLUDED.mvp_coins,
  final_name = EXCLUDED.final_name,
  final_coins = EXCLUDED.final_coins,
  net_coins = EXCLUDED.net_coins,
  target_hp = EXCLUDED.target_hp,
  damage_mode = EXCLUDED.damage_mode,
  is_active = EXCLUDED.is_active,
  updated_at = now();

ALTER TABLE public.admin_commands
  DROP CONSTRAINT IF EXISTS admin_commands_command_type_check;

ALTER TABLE public.admin_commands
  ADD CONSTRAINT admin_commands_command_type_check
  CHECK (
    command_type IN (
      'swap_skin',
      'queue_tier',
      'reset_vault',
      'start_next_vault',
      'broadcast_verified_drop',
      'switch_adapter',
      'simulate_gift',
      'sim_control'
    )
  );
