-- VaultDrop 3-Mode Support: Sandbox [SIM], Production Beta, and Real Production

ALTER TABLE public.admin_settings
  ADD COLUMN IF NOT EXISTS run_mode text NOT NULL DEFAULT 'real'
  CHECK (run_mode IN ('beta', 'real'));

ALTER TABLE public.vault_runs
  ADD COLUMN IF NOT EXISTS run_mode text NOT NULL DEFAULT 'real'
  CHECK (run_mode IN ('sandbox', 'beta', 'real'));

CREATE INDEX IF NOT EXISTS idx_vault_runs_run_mode_started_at
  ON public.vault_runs (run_mode, started_at DESC);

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
      'sim_control',
      'set_run_mode'
    )
  );
