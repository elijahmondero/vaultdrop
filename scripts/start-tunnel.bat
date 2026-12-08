@echo off
title VaultDrop Permanent Cloudflare Tunnel (overlay.mondero.nz)
echo Starting VaultDrop Cloudflare Tunnel -> https://overlay.mondero.nz/overlay
"%LOCALAPPDATA%\cloudflared\cloudflared.exe" tunnel --config "%USERPROFILE%\.cloudflared\vaultdrop-config.yml" --no-autoupdate --protocol http2 run vaultdrop-overlay
pause
