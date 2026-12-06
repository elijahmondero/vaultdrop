import type { AdapterMode } from '@vaultdrop/shared';

export type EngineConfig = {
  host: '127.0.0.1';
  port: number;
  dbPath: string;
  logDir: string;
  engineId: string;
  appVersion: string;
  adapterMode: AdapterMode;
  tiktokUsername: string;
  tikfinityWsUrl: string;
  supabaseUrl: string | null;
  supabaseServiceRoleKey: string | null;
};

const VALID_ADAPTER_MODES = new Set<AdapterMode>(['tiktok_connector', 'tikfinity', 'simulator']);
const DEFAULT_OVERLAY_PORT = 4100;

function parseOverlayPort(raw: string | undefined): number {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return DEFAULT_OVERLAY_PORT;
  }
  const parsed = Number(trimmed);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
    throw new Error(`Invalid OVERLAY_PORT: "${trimmed}" (expected integer 0..65535)`);
  }
  return parsed;
}

function parseAdapterMode(raw: string | undefined, tiktokUsername: string): AdapterMode {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return tiktokUsername ? 'tiktok_connector' : 'simulator';
  }
  if (!VALID_ADAPTER_MODES.has(trimmed as AdapterMode)) {
    throw new Error(
      `Invalid ADAPTER_MODE: "${trimmed}" (expected tiktok_connector | tikfinity | simulator)`,
    );
  }
  return trimmed as AdapterMode;
}

/**
 * Parse environment configuration for the local VaultDrop engine while strictly
 * enforcing `127.0.0.1` loopback binding regardless of `HOST` or `OVERLAY_HOST`.
 */
export function loadEngineConfig(env: NodeJS.ProcessEnv = process.env): EngineConfig {
  const tiktokUsername = (env.TIKTOK_USERNAME ?? '').trim();

  return {
    host: '127.0.0.1',
    port: parseOverlayPort(env.OVERLAY_PORT),
    dbPath: env.SQLITE_DB_PATH?.trim() || 'data/vaultdrop.db',
    logDir: env.LOG_DIR?.trim() || 'logs',
    engineId: env.ENGINE_ID?.trim() || 'local-win-engine',
    appVersion: env.APP_VERSION?.trim() || '0.1.0',
    adapterMode: parseAdapterMode(env.ADAPTER_MODE, tiktokUsername),
    tiktokUsername,
    tikfinityWsUrl: env.TIKFINITY_WS_URL?.trim() || 'ws://localhost:21213',
    supabaseUrl: env.SUPABASE_URL?.trim() || null,
    supabaseServiceRoleKey: env.SUPABASE_SERVICE_ROLE_KEY?.trim() || null,
  };
}
