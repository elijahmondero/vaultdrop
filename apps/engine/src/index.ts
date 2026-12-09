import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import dotenv from 'dotenv';
import {
  ALL_DEFAULT_TIERS,
  DEFAULT_ADMIN_SETTINGS,
  type AdapterMode,
  type OverlayDeltaEvent,
} from '@vaultdrop/shared';
import { loadEngineConfig } from './config.js';
import { openVaultDb } from './storage/db.js';
import { VaultRepository } from './storage/repository.js';
import { VaultEngine } from './game/engine.js';
import { StreakDeduplicator } from './game/streak.js';
import { JsonlLogger } from './observability/logger.js';
import { TikTokConnectorAdapter } from './adapters/tiktok.js';
import { TikFinityAdapter } from './adapters/tikfinity.js';
import { SimulatorAdapter } from './adapters/simulator.js';
import type { GiftAdapter } from './adapters/types.js';
import { createSupabaseTransport, SupabaseSyncWorker } from './sync/worker.js';
import {
  createLocalOverlayServer,
  loadOverlayTlsConfig,
  type HealthPayload,
} from './server/httpServer.js';
import { AvatarCache } from './server/avatarCache.js';
import {
  GeminiCohostService,
  loadCohostConfig,
  type CohostMood,
} from './cohost/geminiCohost.js';

const TICK_INTERVAL_MS = 250;
const DEDUP_PRUNE_INTERVAL_MS = 30_000;
const EVENTS_WINDOW_MS = 60_000;

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const enginePackageRoot = path.resolve(__dirname, '..');
const repoRootEnvPath = path.resolve(enginePackageRoot, '..', '..', '.env');

if (fs.existsSync(repoRootEnvPath)) {
  dotenv.config({ path: repoRootEnvPath });
}

async function main(): Promise<void> {
  const config = loadEngineConfig(process.env);
  const logger = new JsonlLogger({ logDir: config.logDir, alsoConsole: true });
  const overlayDir = path.join(enginePackageRoot, 'public', 'overlay');

  const db = openVaultDb(config.dbPath);
  const repo = new VaultRepository(db);
  const engine = new VaultEngine(
    repo,
    ALL_DEFAULT_TIERS,
    { ...DEFAULT_ADMIN_SETTINGS },
    { adapterMode: config.adapterMode },
  );
  engine.hydrate();

  const dedup = new StreakDeduplicator();
  const startedAtMs = Date.now();

  const recentGiftTimestamps: number[] = [];
  let lastGiftAtIso: string | null = null;

  const pruneGiftWindow = (nowMs: number): void => {
    const cutoff = nowMs - EVENTS_WINDOW_MS;
    while (recentGiftTimestamps.length > 0 && recentGiftTimestamps[0] < cutoff) {
      recentGiftTimestamps.shift();
    }
  };

  const avatarCache = new AvatarCache({ logger });
  const cohostConfig = loadCohostConfig(process.env);
  engine.setCohostEnabled(cohostConfig.enabled);
  const cohost = new GeminiCohostService({
    config: cohostConfig,
    logger,
    emitOverlayEvent: (ev) => engine.emitExternalOverlayEvent(ev),
    onChatEffect: (effect, handle) => {
      engine.emitExternalOverlayEvent({
        type: 'chat_effect',
        data: {
          effect,
          handle,
          triggeredAt: new Date().toISOString(),
        },
      });
      logger.info('game', 'Triggered viewer chat effect', { effect, handle });
    },
  });

  engine.on('overlay_event', (event: OverlayDeltaEvent) => {
    if (event.type === 'gift_hit') {
      const nowMs = Date.now();
      recentGiftTimestamps.push(nowMs);
      pruneGiftWindow(nowMs);
      lastGiftAtIso = new Date(nowMs).toISOString();
    }
    if (
      event.type !== 'cohost_speak' &&
      event.type !== 'cohost_state' &&
      event.type !== 'chat_effect' &&
      event.type !== 'chat_message'
    ) {
      cohost.handleOverlayEvent(event);
    }
  });

  const getEventsLastMin = (): number => {
    pruneGiftWindow(Date.now());
    return recentGiftTimestamps.length;
  };

  let syncWorker: SupabaseSyncWorker | null = null;

  const createAlertForwarder =
    (mode: AdapterMode) =>
    (severity: 'warn' | 'error', msg: string, ctx?: Record<string, unknown>): void => {
      syncWorker?.recordAlert(severity, 'tiktok', msg, ctx, `adapter:${mode}:${severity}`);
    };

  const simulatorAdapter = new SimulatorAdapter({
    engine,
    logger,
    username: config.tiktokUsername || 'simulator',
  });

  const adapters: Record<AdapterMode, GiftAdapter> = {
    tiktok_connector: new TikTokConnectorAdapter({
      username: config.tiktokUsername,
      engine,
      dedup,
      logger,
      onAlert: createAlertForwarder('tiktok_connector'),
      onChat: (handle, comment) => cohost.handleChatMessage(handle, comment),
      onMemberJoin: (handle) => cohost.handleMemberJoin(handle),
      resolveAvatarUrl: (url) => avatarCache.registerAvatarUrl(url),
    }),
    tikfinity: new TikFinityAdapter({
      wsUrl: config.tikfinityWsUrl,
      username: config.tiktokUsername,
      engine,
      dedup,
      logger,
      onAlert: createAlertForwarder('tikfinity'),
      onChat: (handle, comment) => cohost.handleChatMessage(handle, comment),
      onMemberJoin: (handle) => cohost.handleMemberJoin(handle),
      resolveAvatarUrl: (url) => avatarCache.registerAvatarUrl(url),
    }),
    simulator: simulatorAdapter,
  };

  let activeMode: AdapterMode = config.adapterMode;
  let switchQueue: Promise<void> = Promise.resolve();

  const startAdapter = async (mode: AdapterMode): Promise<void> => {
    if (mode === 'tiktok_connector' && !config.tiktokUsername) {
      const msg = 'TIKTOK_USERNAME is empty; TikTokConnectorAdapter waiting for configuration';
      logger.warn('tiktok', msg);
      syncWorker?.recordAlert(
        'warn',
        'tiktok',
        msg,
        undefined,
        'adapter:tiktok_connector:missing_username',
      );
      return;
    }
    await adapters[mode].start();
  };

  const handleSwitchAdapter = (nextMode: AdapterMode): Promise<void> => {
    const runSwitch = async () => {
      if (nextMode === activeMode) {
        return;
      }
      const prevMode = activeMode;
      logger.info('system', 'Switching ingestion adapter', {
        from: prevMode,
        to: nextMode,
      });
      try {
        await adapters[prevMode].stop();
      } catch (err) {
        logger.warn('system', 'Error stopping previous adapter during switch', {
          prevMode,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      activeMode = nextMode;
      await startAdapter(nextMode);
    };

    const next = switchQueue.then(runSwitch, runSwitch);
    switchQueue = next.catch(() => {});
    return next;
  };

  const transport =
    config.supabaseUrl && config.supabaseServiceRoleKey
      ? createSupabaseTransport(config.supabaseUrl, config.supabaseServiceRoleKey)
      : null;

  const handleSimControl = (payload: Record<string, unknown>): void => {
    if (activeMode !== 'simulator') {
      throw new Error('sim_control is rejected while live adapter mode is active');
    }
    const action = String(payload.action ?? '');
    switch (action) {
      case 'start_rush_100':
        simulatorAdapter.startRush100();
        logger.info('system', 'Simulator 100-player rush started');
        return;
      case 'start_tier_ladder':
        engine.applyAdminCommand({
          id: `sim-ladder-start-${Date.now()}`,
          commandType: 'start_next_vault',
          payload: { tierId: 'likes_warmup' },
          status: 'pending',
          createdAt: new Date().toISOString(),
        });
        engine.applyAdminCommand({
          id: `sim-ladder-on-${Date.now()}`,
          commandType: 'queue_tier',
          payload: { autoEscalate: true },
          status: 'pending',
          createdAt: new Date().toISOString(),
        });
        simulatorAdapter.startRush100();
        logger.info('system', 'Simulator 7-tier Auto-Ladder + 100-player rush started');
        return;
      case 'stop_rush_100':
        simulatorAdapter.stopRush100();
        logger.info('system', 'Simulator 100-player rush stopped');
        return;
      case 'start_auto_crowd':
        simulatorAdapter.startAutoCrowd();
        logger.info('system', 'Simulator auto-crowd started');
        return;
      case 'stop_auto_crowd':
        simulatorAdapter.stopAutoCrowd();
        logger.info('system', 'Simulator auto-crowd stopped');
        return;
      case 'start_realistic_pace':
        simulatorAdapter.stopRush100();
        simulatorAdapter.stopAutoCrowd();
        simulatorAdapter.startRealisticPace();
        logger.info('system', 'Simulator realistic small-room pace started');
        return;
      case 'stop_realistic_pace':
        simulatorAdapter.stopRealisticPace();
        logger.info('system', 'Simulator realistic small-room pace stopped');
        return;
      case 'stop_all':
        simulatorAdapter.stopRush100();
        simulatorAdapter.stopAutoCrowd();
        simulatorAdapter.stopRealisticPace();
        logger.info('system', 'Simulator loops stopped');
        return;
      case 'fire_likes': {
        const handle =
          typeof payload.handle === 'string' && payload.handle.trim()
            ? payload.handle.trim()
            : '@SimViewer';
        const count = Number(payload.count ?? 250);
        if (!Number.isFinite(count) || count <= 0) {
          throw new Error('fire_likes requires positive count');
        }
        simulatorAdapter.fireLikes(handle, Math.floor(count));
        return;
      }
      case 'set_viewers': {
        const count = Number(payload.count);
        if (!Number.isFinite(count) || count < 0) {
          throw new Error('set_viewers requires non-negative count');
        }
        simulatorAdapter.setViewerCount(Math.floor(count));
        logger.info('system', 'Simulator viewer count updated', { count: Math.floor(count) });
        return;
      }
      default:
        throw new Error(`Unknown sim_control action: ${action}`);
    }
  };

  const handleCohostControl = async (payload: Record<string, unknown>): Promise<void> => {
    if (typeof payload.enabled === 'boolean') {
      cohost.setEnabled(payload.enabled);
    }
    const action = typeof payload.action === 'string' ? payload.action : '';
    if (action === 'test_hype') {
      await cohost.triggerTestHype();
      return;
    }
    if (action === 'demo_effect') {
      const validEffects = new Set(['pet', 'confetti', 'zap', 'dance', 'bubbles']);
      const rawEffect = typeof payload.effect === 'string' ? payload.effect : 'burst';
      const emitFx = (effect: 'pet' | 'confetti' | 'zap' | 'dance' | 'bubbles'): void => {
        engine.emitExternalOverlayEvent({
          type: 'chat_effect',
          data: {
            effect,
            handle: '@Pip',
            triggeredAt: new Date().toISOString(),
          },
        });
      };
      if (rawEffect === 'burst') {
        emitFx('zap');
        setTimeout(() => emitFx('confetti'), 320);
        setTimeout(() => emitFx('pet'), 680);
        logger.info('game', 'Triggered Live Demo Burst combo');
        return;
      }
      if (validEffects.has(rawEffect)) {
        emitFx(rawEffect as 'pet' | 'confetti' | 'zap' | 'dance' | 'bubbles');
        logger.info('game', 'Triggered Live Demo Effect', { effect: rawEffect });
      }
      return;
    }
    if (action === 'say') {
      const text = typeof payload.text === 'string' ? payload.text : '';
      const mood = (
        payload.mood === 'happy' ||
        payload.mood === 'hype' ||
        payload.mood === 'shock' ||
        payload.mood === 'celebrate'
          ? payload.mood
          : 'hype'
      ) as CohostMood;
      await cohost.sayCustom(text, mood);
    }
  };

  syncWorker = new SupabaseSyncWorker({
    repo,
    engine,
    logger,
    transport,
    engineId: config.engineId,
    appVersion: config.appVersion,
    getAdapterStatus: () => adapters[activeMode].getStatus(),
    getEventsLastMin,
    getLastGiftAt: () => lastGiftAtIso,
    onSwitchAdapter: handleSwitchAdapter,
    onSimControl: handleSimControl,
    onCohostControl: handleCohostControl,
  });

  const tlsConfig = loadOverlayTlsConfig(process.env, enginePackageRoot);
  const server = createLocalOverlayServer({
    engine,
    overlayDir,
    host: config.host,
    port: config.port,
    tls: tlsConfig,
    logger,
    getCohostAudioClip: (clipId) => cohost.getAudioClip(clipId),
    getAvatarClip: (avatarId) => avatarCache.getAvatar(avatarId),
    getHealth: (): HealthPayload => {
      const run = engine.getActiveRun();
      return {
        ok: true,
        uptimeSec: Math.max(0, Math.floor((Date.now() - startedAtMs) / 1000)),
        adapter: adapters[activeMode].getStatus(),
        outboxPending: repo.countPendingOutbox(),
        activeRunId: run.id,
        vaultCode: run.vaultCode,
        phase: run.status,
        isSimulated: run.isSimulated,
        overlayClients: server.getClientCount(),
        memoryRssMb: Math.round((process.memoryUsage().rss / (1024 * 1024)) * 100) / 100,
      };
    },
  });

  let tickTimer: ReturnType<typeof setInterval> | null = null;
  let pruneTimer: ReturnType<typeof setInterval> | null = null;
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) {
      return;
    }
    shuttingDown = true;
    logger.info('system', 'Shutting down VaultDrop engine', { signal });

    if (tickTimer !== null) {
      clearInterval(tickTimer);
      tickTimer = null;
    }
    if (pruneTimer !== null) {
      clearInterval(pruneTimer);
      pruneTimer = null;
    }

    syncWorker?.stop();

    await switchQueue;
    try {
      await adapters[activeMode].stop();
    } catch (err) {
      logger.warn('system', 'Error stopping active adapter during shutdown', {
        mode: activeMode,
        error: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      await server.stop();
    } catch (err) {
      logger.warn('system', 'Error stopping overlay server during shutdown', {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    try {
      db.close();
    } catch {
      // Ignore already-closed SQLite DB
    }

    logger.info('system', 'VaultDrop engine shutdown complete');
    process.exit(0);
  };

  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  try {
    const bound = await server.start();
    await startAdapter(activeMode);
    syncWorker.start();

    tickTimer = setInterval(() => {
      engine.tick();
      const adapterStatus = adapters[activeMode].getStatus();
      const lastEventMs = adapterStatus.lastEventAt ? Date.parse(adapterStatus.lastEventAt) : Number.NaN;
      const hasRecentLiveRoomActivity =
        !Number.isNaN(lastEventMs) && Date.now() - lastEventMs <= 15 * 60_000;
      const isLiveConnected =
        activeMode !== 'simulator' &&
        adapterStatus.state === 'connected' &&
        hasRecentLiveRoomActivity &&
        server.getClientCount() > 0;
      cohost.maybePromptQuietRoom(isLiveConnected);
    }, TICK_INTERVAL_MS);

    pruneTimer = setInterval(() => {
      dedup.prune(Date.now());
    }, DEDUP_PRUNE_INTERVAL_MS);

    logger.info('system', 'VaultDrop local engine ready', {
      overlayUrl: `http://${bound.host}:${bound.port}/overlay`,
      ...(bound.httpsPort !== undefined
        ? { httpsOverlayUrl: `https://vaultdrop.localhost:${bound.httpsPort}/overlay` }
        : {}),
      healthUrl: `http://${bound.host}:${bound.port}/healthz`,
      adapterMode: activeMode,
      supabaseSync: Boolean(transport),
      vaultCode: engine.getActiveRun().vaultCode,
    });
  } catch (err) {
    logger.error('system', 'Failed to start VaultDrop local engine', {
      error: err instanceof Error ? err.message : String(err),
    });
    syncWorker.stop();
    await server.stop().catch(() => {});
    try {
      db.close();
    } catch {
      // Ignore
    }
    process.exit(1);
  }
}

void main();
