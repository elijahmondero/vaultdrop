-- Faster Free Likes Warm-Up Vault (1,500 likes) so small live rooms crack vaults rapidly for FYP retention
UPDATE public.vault_tiers
SET target_hp = 1500,
    updated_at = now()
WHERE id = 'likes_warmup'
  AND target_hp = 5000;
