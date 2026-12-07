-- VaultDrop AI Co-Host remote control command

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
      'set_run_mode',
      'cohost_control'
    )
  );
