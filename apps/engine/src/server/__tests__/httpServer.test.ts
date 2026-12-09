import { afterEach, describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import fs from 'node:fs';
import https from 'node:https';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import type { DatabaseSync } from 'node:sqlite';
import WebSocket from 'ws';
import {
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_TIERS,
  type OverlayDeltaEvent,
} from '@vaultdrop/shared';
import { loadEngineConfig } from '../../config.js';
import { openVaultDb } from '../../storage/db.js';
import { VaultRepository } from '../../storage/repository.js';
import { VaultEngine } from '../../game/engine.js';
import { JsonlLogger } from '../../observability/logger.js';
import {
  createLocalOverlayServer,
  loadOverlayTlsConfig,
  type HealthPayload,
} from '../httpServer.js';

const FORBIDDEN_OVERLAY_PATTERN =
  /supabase|service_role|nzd|swapCost|taxReserve|admin_commands|marginalTax|estSwap|taxRate|actualSwap/i;

const REAL_OVERLAY_DIR = path.resolve(import.meta.dirname, '../../../public/overlay');

function waitForOpen(ws: WebSocket): Promise<void> {
  if (ws.readyState === WebSocket.OPEN) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    ws.once('open', () => resolve());
    ws.once('error', (err) => reject(err));
  });
}

function nextWsJsonMessage(ws: WebSocket): Promise<OverlayDeltaEvent> {
  return new Promise((resolve, reject) => {
    const onMessage = (raw: WebSocket.RawData) => {
      cleanup();
      try {
        resolve(JSON.parse(raw.toString('utf8')) as OverlayDeltaEvent);
      } catch (err) {
        reject(err);
      }
    };
    const onError = (err: Error) => {
      cleanup();
      reject(err);
    };
    const cleanup = () => {
      ws.off('message', onMessage);
      ws.off('error', onError);
    };
    ws.once('message', onMessage);
    ws.once('error', onError);
  });
}

describe('Engine Config & Local Loopback Overlay Server', () => {
  const openDbs: DatabaseSync[] = [];
  const tempDirs: string[] = [];
  const cleanups: Array<() => Promise<void>> = [];

  function createEngineHarness(adapterMode: 'simulator' | 'tiktok_connector' = 'simulator') {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultdrop-http-'));
    tempDirs.push(logDir);
    const db = openVaultDb(':memory:');
    openDbs.push(db);
    const repo = new VaultRepository(db);
    const engine = new VaultEngine(
      repo,
      DEFAULT_TIERS,
      { ...DEFAULT_ADMIN_SETTINGS },
      { adapterMode },
    );
    engine.hydrate();
    const logger = new JsonlLogger({ logDir });
    return { db, repo, engine, logger, logDir };
  }

  afterEach(async () => {
    for (const fn of cleanups.splice(0).reverse()) {
      await fn().catch(() => {});
    }
    for (const db of openDbs.splice(0)) {
      try {
        db.close();
      } catch {
        // Ignore already-closed DB
      }
    }
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  describe('loadEngineConfig', () => {
    it('returns strict 127.0.0.1 defaults and enforces host === 127.0.0.1 even if HOST=0.0.0.0', () => {
      const defaults = loadEngineConfig({});
      expect(defaults).toEqual({
        host: '127.0.0.1',
        port: 4100,
        dbPath: 'data/vaultdrop.db',
        logDir: 'logs',
        engineId: 'local-win-engine',
        appVersion: '0.1.0',
        adapterMode: 'simulator',
        tiktokUsername: '',
        tikfinityWsUrl: 'ws://localhost:21213',
        supabaseUrl: null,
        supabaseServiceRoleKey: null,
      });

      const forced = loadEngineConfig({
        HOST: '0.0.0.0',
        OVERLAY_HOST: '0.0.0.0',
        OVERLAY_PORT: '4250',
      });
      expect(forced.host).toBe('127.0.0.1');
      expect(forced.port).toBe(4250);
    });

    it('defaults adapterMode to tiktok_connector when TIKTOK_USERNAME is set unless ADAPTER_MODE overrides', () => {
      const autoConnector = loadEngineConfig({ TIKTOK_USERNAME: 'kiwi_streamer' });
      expect(autoConnector.adapterMode).toBe('tiktok_connector');
      expect(autoConnector.tiktokUsername).toBe('kiwi_streamer');

      const explicitWin = loadEngineConfig({
        TIKTOK_USERNAME: 'kiwi_streamer',
        ADAPTER_MODE: 'tikfinity',
      });
      expect(explicitWin.adapterMode).toBe('tikfinity');
    });

    it('rejects invalid OVERLAY_PORT or ADAPTER_MODE values', () => {
      expect(() => loadEngineConfig({ OVERLAY_PORT: 'not-a-port' })).toThrow();
      expect(() => loadEngineConfig({ OVERLAY_PORT: '70000' })).toThrow();
      expect(() => loadEngineConfig({ ADAPTER_MODE: 'invalid_mode' })).toThrow();
    });
  });

  describe('createLocalOverlayServer', () => {
    it('binds strictly to 127.0.0.1 and serves /healthz with live telemetry', async () => {
      const { repo, engine, logger } = createEngineHarness('simulator');
      let serverRef: ReturnType<typeof createLocalOverlayServer> | null = null;

      const server = createLocalOverlayServer({
        engine,
        overlayDir: REAL_OVERLAY_DIR,
        port: 0,
        logger,
        getHealth: (): HealthPayload => {
          const run = engine.getActiveRun();
          return {
            ok: true,
            uptimeSec: 42,
            adapter: {
              mode: 'simulator',
              state: 'simulator',
              username: 'simulator',
              reconnectCount: 0,
              lastEventAt: null,
              lastError: null,
            },
            outboxPending: repo.countPendingOutbox(),
            activeRunId: run.id,
            vaultCode: run.vaultCode,
            phase: run.status,
            isSimulated: run.isSimulated,
            overlayClients: serverRef?.getClientCount() ?? 0,
            memoryRssMb: 64.5,
          };
        },
      });
      serverRef = server;
      cleanups.push(() => server.stop());

      const bound = await server.start();
      expect(bound.host).toBe('127.0.0.1');
      expect(bound.port).toBeGreaterThan(0);

      const res = await fetch(`http://${bound.host}:${bound.port}/healthz`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');

      const body = (await res.json()) as HealthPayload;
      expect(body.ok).toBe(true);
      expect(body.uptimeSec).toBe(42);
      expect(body.adapter.mode).toBe('simulator');
      expect(body.outboxPending).toBe(repo.countPendingOutbox());
      expect(body.activeRunId).toBe(engine.getActiveRun().id);
      expect(body.vaultCode).toBe(engine.getActiveRun().vaultCode);
      expect(body.phase).toBe('active');
      expect(body.isSimulated).toBe(true);
      expect(body.overlayClients).toBe(0);
    });

    it('rejects non-loopback host passed directly to createLocalOverlayServer', () => {
      const { engine } = createEngineHarness();
      expect(() =>
        createLocalOverlayServer({
          engine,
          overlayDir: REAL_OVERLAY_DIR,
          host: '0.0.0.0' as '127.0.0.1',
          port: 0,
          getHealth: () => ({
            ok: true,
            uptimeSec: 0,
            adapter: {
              mode: 'simulator',
              state: 'simulator',
              username: 'simulator',
              reconnectCount: 0,
              lastEventAt: null,
              lastError: null,
            },
            outboxPending: 0,
            activeRunId: engine.getActiveRun().id,
            vaultCode: engine.getActiveRun().vaultCode,
            phase: 'active',
            isSimulated: true,
            overlayClients: 0,
            memoryRssMb: 32,
          }),
        }),
      ).toThrow(/127\.0\.0\.1/);
    });

    it('serves GET /overlay HTML and JS with zero leakage of secrets or accounting and blocks path traversal (Review Focus #5)', async () => {
      const { engine, logger } = createEngineHarness();
      const server = createLocalOverlayServer({
        engine,
        overlayDir: REAL_OVERLAY_DIR,
        port: 0,
        logger,
        getHealth: () => ({
          ok: true,
          uptimeSec: 1,
          adapter: {
            mode: 'simulator',
            state: 'simulator',
            username: 'simulator',
            reconnectCount: 0,
            lastEventAt: null,
            lastError: null,
          },
          outboxPending: 0,
          activeRunId: engine.getActiveRun().id,
          vaultCode: engine.getActiveRun().vaultCode,
          phase: 'active',
          isSimulated: true,
          overlayClients: 0,
          memoryRssMb: 32,
        }),
      });
      cleanups.push(() => server.stop());
      const { host, port } = await server.start();
      const base = `http://${host}:${port}`;

      const routes = [
        { path: '/overlay', expectedType: 'text/html' },
        { path: '/overlay/', expectedType: 'text/html' },
        { path: '/overlay/audio-manifest.js', expectedType: 'application/javascript' },
        { path: '/overlay/renderer.js', expectedType: 'application/javascript' },
        { path: '/overlay/sfx.js', expectedType: 'application/javascript' },
      ];

      for (const route of routes) {
        const res = await fetch(`${base}${route.path}`);
        expect(res.status, `GET ${route.path} status`).toBe(200);
        expect(res.headers.get('content-type')).toContain(route.expectedType);
        expect(res.headers.get('cache-control')).toBe('no-store');
        const text = await res.text();
        expect(text.length).toBeGreaterThan(20);
        expect(text, `Leak check failed on ${route.path}`).not.toMatch(FORBIDDEN_OVERLAY_PATTERN);
        expect(text, `External CDN/network reference found in ${route.path}`).not.toMatch(
          /https?:\/\/|fetch\(/i,
        );
      }

      const traversalPaths = [
        '/overlay/../../.env',
        '/overlay/%2e%2e/.env',
        '/overlay/..%2f..%2fpackage.json',
        '/overlay/audio/../../.env',
        '/overlay/audio/README.txt',
        '/',
        '/unknown',
      ];
      for (const badPath of traversalPaths) {
        const res = await fetch(`${base}${badPath}`);
        expect(res.status, `Expected 404 for ${badPath}`).toBe(404);
      }

      const postRes = await fetch(`${base}/healthz`, { method: 'POST' });
      expect(postRes.status).toBe(404);
    });

    it('pushes full OverlaySnapshot immediately on WS /ws/overlay connect and streams gift_hit events with zero accounting fields', async () => {
      const { engine, logger } = createEngineHarness('simulator');
      let serverRef: ReturnType<typeof createLocalOverlayServer> | null = null;

      const server = createLocalOverlayServer({
        engine,
        overlayDir: REAL_OVERLAY_DIR,
        port: 0,
        logger,
        getHealth: () => ({
          ok: true,
          uptimeSec: 5,
          adapter: {
            mode: 'simulator',
            state: 'simulator',
            username: 'simulator',
            reconnectCount: 0,
            lastEventAt: null,
            lastError: null,
          },
          outboxPending: 0,
          activeRunId: engine.getActiveRun().id,
          vaultCode: engine.getActiveRun().vaultCode,
          phase: 'active',
          isSimulated: true,
          overlayClients: serverRef?.getClientCount() ?? 0,
          memoryRssMb: 40,
        }),
      });
      serverRef = server;
      cleanups.push(() => server.stop());

      const { host, port } = await server.start();
      const ws = new WebSocket(`ws://${host}:${port}/ws/overlay`);
      cleanups.push(async () => {
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close();
        }
      });

      const firstMsgPromise = nextWsJsonMessage(ws);
      await waitForOpen(ws);
      const firstMsg = await firstMsgPromise;

      expect(server.getClientCount()).toBe(1);
      expect(firstMsg.type).toBe('snapshot');
      if (firstMsg.type === 'snapshot') {
        expect(firstMsg.data).toEqual(engine.getOverlaySnapshot());
      }
      expect(JSON.stringify(firstMsg)).not.toMatch(FORBIDDEN_OVERLAY_PATTERN);

      const nextMsgPromise = nextWsJsonMessage(ws);
      const ingestResult = engine.ingestGift({
        tiktokUserId: 'sim-u1',
        handle: '@KiwiRaider',
        giftId: 5879,
        giftName: 'Doughnut',
        unitCoins: 30,
        deltaCount: 2,
        idempotencyKey: 'ws-test-gift-1',
        source: 'simulator',
        isSimulated: true,
      });
      expect(ingestResult.accepted).toBe(true);

      const hitMsg = await nextMsgPromise;
      expect(hitMsg.type).toBe('gift_hit');
      if (hitMsg.type === 'gift_hit') {
        expect(hitMsg.data).toMatchObject({
          vaultRunId: engine.getActiveRun().id,
          handle: '@KiwiRaider',
          giftName: 'Doughnut',
          unitCoins: 30,
          deltaCount: 2,
          totalCoins: 60,
          phase: 'active',
          damageDealt: 60,
          mvpHandle: '@KiwiRaider',
        });
      }
      expect(JSON.stringify(hitMsg)).not.toMatch(FORBIDDEN_OVERLAY_PATTERN);

      await server.stop();
      expect(server.getClientCount()).toBe(0);
    });

    it('rejects unknown WebSocket upgrade paths and streams full lifecycle delta events cleanly', async () => {
      let nowMs = Date.parse('2026-12-06T12:00:00.000Z');
      const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultdrop-http-life-'));
      tempDirs.push(logDir);
      const db = openVaultDb(':memory:');
      openDbs.push(db);
      const repo = new VaultRepository(db);
      const engine = new VaultEngine(
        repo,
        DEFAULT_TIERS,
        { ...DEFAULT_ADMIN_SETTINGS },
        { adapterMode: 'tiktok_connector', now: () => nowMs },
      );
      engine.hydrate();
      const logger = new JsonlLogger({ logDir });

      const server = createLocalOverlayServer({
        engine,
        overlayDir: REAL_OVERLAY_DIR,
        port: 0,
        logger,
        getHealth: () => ({
          ok: true,
          uptimeSec: 10,
          adapter: {
            mode: 'tiktok_connector',
            state: 'connected',
            username: 'kiwi_live',
            reconnectCount: 0,
            lastEventAt: null,
            lastError: null,
          },
          outboxPending: repo.countPendingOutbox(),
          activeRunId: engine.getActiveRun().id,
          vaultCode: engine.getActiveRun().vaultCode,
          phase: engine.getActiveRun().status,
          isSimulated: false,
          overlayClients: server.getClientCount(),
          memoryRssMb: 42,
        }),
      });
      cleanups.push(() => server.stop());

      const { host, port } = await server.start();

      // Unknown WS path must be rejected
      await expect(
        new Promise<void>((resolve, reject) => {
          const badWs = new WebSocket(`ws://${host}:${port}/ws/other`);
          badWs.once('open', () => {
            badWs.close();
            resolve();
          });
          badWs.once('error', (err) => reject(err));
          badWs.once('unexpected-response', (_req, res) => {
            reject(new Error(`Rejected with status ${res.statusCode}`));
          });
        }),
      ).rejects.toThrow(/404/);

      const ws = new WebSocket(`ws://${host}:${port}/ws/overlay`);
      const received: OverlayDeltaEvent[] = [];
      ws.on('message', (raw) => {
        const text = raw.toString('utf8');
        expect(text).not.toMatch(FORBIDDEN_OVERLAY_PATTERN);
        received.push(JSON.parse(text) as OverlayDeltaEvent);
      });
      await waitForOpen(ws);

      // Give initial snapshot a moment to land
      await new Promise((r) => setTimeout(r, 25));

      engine.ingestLikes({ handle: '@kiwi', count: 1000, isSimulated: false });
      engine.applyAdminCommand({
        id: 'cmd-skin',
        commandType: 'swap_skin',
        payload: { skin: 'cyber' },
        status: 'pending',
        createdAt: new Date(nowMs).toISOString(),
      });
      engine.ingestGift({
        tiktokUserId: 'u1',
        handle: '@kiwi',
        giftId: 6200,
        giftName: 'Galaxy',
        unitCoins: 2600,
        deltaCount: 1,
        idempotencyKey: 'life-crack-1',
        source: 'tiktok_connector',
        isSimulated: false,
      });

      nowMs += 181_000;
      engine.tick(nowMs);

      engine.applyAdminCommand({
        id: 'cmd-drop',
        commandType: 'broadcast_verified_drop',
        payload: { handle: '@kiwi', prize: 'Galaxy (1,000)' },
        status: 'pending',
        createdAt: new Date(nowMs).toISOString(),
      });

      nowMs += 7_000;
      engine.tick(nowMs);

      await new Promise((r) => setTimeout(r, 30));

      const types = received.map((ev) => ev.type);
      expect(types).toContain('snapshot');
      expect(types).toContain('like_update');
      expect(types).toContain('frenzy_start');
      expect(types).toContain('skin_changed');
      expect(types).toContain('gift_hit');
      expect(types).toContain('overtime_start');
      expect(types).toContain('vault_finalized');
      expect(types).toContain('verified_drop');
      expect(types).toContain('vault_reset');

      ws.close();
      await new Promise((r) => setTimeout(r, 30));
      expect(server.getClientCount()).toBe(0);
    });

    it('parses renderer.js cleanly and uses Date.now() epoch ms for outer-ring recency ordering after snapshots', () => {
      const rendererPath = path.join(REAL_OVERLAY_DIR, 'renderer.js');
      const rendererCode = fs.readFileSync(rendererPath, 'utf8');

      // 1. Clean syntax & static time-domain assertions
      expect(() => new vm.Script(rendererCode, { filename: 'renderer.js' })).not.toThrow();
      expect(rendererCode).not.toMatch(/lastHit\s*[:=]\s*(?:nowPerf|performance\.now)/);
      expect(rendererCode).toContain('Math.max(existing.lastHit, lastHitAtMs)');
      expect(rendererCode).toMatch(/lastHit:\s*nowMs/);

      // 2. Behavioral vm check: 21 pre-snapshot raiders at epoch ~1.79e12 + 1 post-snapshot gift_hit
      const drawnLabels: string[] = [];
      let rafCallback: ((ts: number) => void) | null = null;
      let wsOnMessage: ((ev: { data: string }) => void) | null = null;

      const fakeCtx = {
        save() {},
        restore() {},
        translate() {},
        fillRect() {},
        beginPath() {},
        moveTo() {},
        lineTo() {},
        arcTo() {},
        closePath() {},
        arc() {},
        ellipse() {},
        fill() {},
        stroke() {},
        measureText: (txt: string) => ({ width: txt.length * 6 }),
        fillText(txt: string) {
          drawnLabels.push(txt);
        },
        createLinearGradient: () => ({ addColorStop() {} }),
        createRadialGradient: () => ({ addColorStop() {} }),
      };

      class FakeWebSocket {
        static OPEN = 1;
        readyState = 1;
        addEventListener(type: string, cb: (ev: { data: string }) => void) {
          if (type === 'message') wsOnMessage = cb;
        }
        close() {}
      }

      const fakeWindow = {
        location: { protocol: 'http:', host: '127.0.0.1:4100' },
        setTimeout: () => 1,
        requestAnimationFrame: (cb: (ts: number) => void) => {
          rafCallback = cb;
          return 1;
        },
        VaultOverlaySfx: { playSfx() {} },
      };

      const context = vm.createContext({
        window: fakeWindow,
        document: {
          getElementById: () => ({ getContext: () => fakeCtx }),
        },
        performance: { now: () => 5000 },
        WebSocket: FakeWebSocket,
        Date,
        Math,
        Map,
        Set,
        Array,
        Number,
        String,
        Boolean,
        JSON,
      });

      vm.runInContext(rendererCode, context);
      expect(wsOnMessage).not.toBeNull();
      expect(rafCallback).not.toBeNull();

      // Build 21 pre-snapshot raiders (8 inner with higher dmg, 13 outer candidates at epoch ~now-120s)
      const snapBaseMs = Date.now() - 120_000;
      const preSnapshotRaiders = Array.from({ length: 21 }, (_, idx) => ({
        handle: `@Pre${String(idx + 1).padStart(2, '0')}`,
        tiktokUserId: `u-${idx + 1}`,
        dmg: 2000 - idx * 50,
        firstReachedAt: new Date(snapBaseMs).toISOString(),
        lastHitAt: new Date(snapBaseMs + idx * 1000).toISOString(),
      }));

      const makeSnapshotEvent = (raiders: typeof preSnapshotRaiders) => ({
        type: 'snapshot',
        data: {
          vaultRunId: 'run-1',
          vaultCode: 'VD-001',
          tierId: 'galaxy',
          tierName: 'Galaxy Vault',
          prizeName: 'Galaxy',
          mvpCoins: 1000,
          finalName: 'Cap',
          finalCoins: 99,
          skin: 'christmas',
          phase: 'active',
          isSimulated: false,
          targetHp: 50000,
          damageDealt: 1000,
          overtimeCoins: 0,
          overtimeLeftSec: 0,
          celebrateLeftSec: 0,
          likes: 0,
          frenzyLeftSec: 0,
          mvpHandle: '@Pre01',
          finalBlowHandle: null,
          finalBlowGiftName: null,
          raiders,
          verifiedTicker: [],
          queuedTierId: null,
          pausedForManualStart: false,
        },
      });

      wsOnMessage!({ data: JSON.stringify(makeSnapshotEvent(preSnapshotRaiders)) });

      // Post-snapshot low-damage raider must enter the 12-slot outer ring as most recently active
      wsOnMessage!({
        data: JSON.stringify({
          type: 'gift_hit',
          data: {
            vaultRunId: 'run-1',
            handle: '@LateOuter',
            tiktokUserId: 'u-late',
            giftName: 'Rose',
            unitCoins: 1,
            deltaCount: 1,
            totalCoins: 1,
            phase: 'active',
            damageDealt: 1001,
            overtimeCoins: 0,
            mvpHandle: '@Pre01',
            dethronedHandle: null,
            finalBlowHandle: null,
          },
        }),
      });

      drawnLabels.length = 0;
      rafCallback!(5016);
      expect(drawnLabels).toContain('@LateOut…');

      // Re-snapshot carrying an older lastHitAt for @LateOuter must retain the newer Date.now() hit
      wsOnMessage!({
        data: JSON.stringify(
          makeSnapshotEvent([
            ...preSnapshotRaiders,
            {
              handle: '@LateOuter',
              tiktokUserId: 'u-late',
              dmg: 1,
              firstReachedAt: new Date(snapBaseMs - 5000).toISOString(),
              lastHitAt: new Date(snapBaseMs - 5000).toISOString(),
            },
          ]),
        ),
      });

      drawnLabels.length = 0;
      rafCallback!(5032);
      expect(drawnLabels).toContain('@LateOut…');
    });

    it('parses sfx.js cleanly and serves /overlay/audio-manifest.js plus whitelisted audio files', async () => {
      const sfxCode = fs.readFileSync(path.join(REAL_OVERLAY_DIR, 'sfx.js'), 'utf8');
      expect(() => new vm.Script(sfxCode, { filename: 'sfx.js' })).not.toThrow();

      // Create temporary overlayDir with a sample local drop-in mp3 file
      const tmpOverlay = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultdrop-audio-'));
      tempDirs.push(tmpOverlay);
      const audioDir = path.join(tmpOverlay, 'audio');
      fs.mkdirSync(audioDir, { recursive: true });
      fs.writeFileSync(path.join(audioDir, 'bgm-christmas.mp3'), Buffer.from('ID3mock'));
      fs.writeFileSync(path.join(audioDir, 'README.txt'), 'ignore me');

      const { engine, logger } = createEngineHarness('simulator');
      const server = createLocalOverlayServer({
        engine,
        overlayDir: tmpOverlay,
        port: 0,
        logger,
        getHealth: () => ({
          ok: true,
          uptimeSec: 1,
          adapter: {
            mode: 'simulator',
            state: 'simulator',
            username: 'simulator',
            reconnectCount: 0,
            lastEventAt: null,
            lastError: null,
          },
          outboxPending: 0,
          activeRunId: engine.getActiveRun().id,
          vaultCode: engine.getActiveRun().vaultCode,
          phase: 'active',
          isSimulated: true,
          overlayClients: 0,
          memoryRssMb: 30,
        }),
      });
      cleanups.push(() => server.stop());
      const { host, port } = await server.start();
      const base = `http://${host}:${port}`;

      const manifestRes = await fetch(`${base}/overlay/audio-manifest.js`);
      expect(manifestRes.status).toBe(200);
      const manifestText = await manifestRes.text();
      expect(manifestText).toContain('bgm-christmas.mp3');
      expect(manifestText).not.toContain('README.txt');

      const mp3Res = await fetch(`${base}/overlay/audio/bgm-christmas.mp3`);
      expect(mp3Res.status).toBe(200);
      expect(mp3Res.headers.get('content-type')).toBe('audio/mpeg');
      expect(await mp3Res.text()).toBe('ID3mock');

      const blockedTxt = await fetch(`${base}/overlay/audio/README.txt`);
      expect(blockedTxt.status).toBe(404);
    });

    it('loads optional TLS config cleanly and serves /overlay over loopback HTTPS + WSS when configured', async () => {
      expect(loadOverlayTlsConfig({})).toBeNull();
      expect(
        loadOverlayTlsConfig({
          OVERLAY_TLS_CERT: 'nonexistent.pem',
          OVERLAY_TLS_KEY: 'nonexistent-key.pem',
        }),
      ).toBeNull();

      // Generate a fresh ephemeral self-signed localhost TLS cert in pure Node (zero external binaries)
      const encodeDerLen = (len: number): Buffer => {
        if (len < 0x80) return Buffer.from([len]);
        const bytes: number[] = [];
        let n = len;
        while (n > 0) {
          bytes.unshift(n & 0xff);
          n >>= 8;
        }
        return Buffer.from([0x80 | bytes.length, ...bytes]);
      };
      const derTag = (tag: number, content: Buffer): Buffer =>
        Buffer.concat([Buffer.from([tag]), encodeDerLen(content.length), content]);
      const derSeq = (...items: Buffer[]): Buffer => derTag(0x30, Buffer.concat(items));
      const derSet = (...items: Buffer[]): Buffer => derTag(0x31, Buffer.concat(items));
      const derBitStr = (buf: Buffer): Buffer =>
        derTag(0x03, Buffer.concat([Buffer.from([0x00]), buf]));
      const derInt = (bytes: number[]): Buffer => derTag(0x02, Buffer.from(bytes));
      const derOid = (bytes: number[]): Buffer => derTag(0x06, Buffer.from(bytes));
      const derUtcTime = (s: string): Buffer => derTag(0x17, Buffer.from(s, 'ascii'));

      const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
      const keyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }) as string;
      const spkiDer = publicKey.export({ type: 'spki', format: 'der' }) as Buffer;
      // sha256WithRSAEncryption OID 1.2.840.113549.1.1.11
      const algId = derSeq(
        derOid([0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
        Buffer.from([0x05, 0x00]),
      );
      const cnName = derSeq(
        derSet(derSeq(derOid([0x55, 0x04, 0x03]), derTag(0x0c, Buffer.from('localhost', 'utf8')))),
      );
      const tbs = derSeq(
        derInt([0x01]),
        algId,
        cnName,
        derSeq(derUtcTime('250101000000Z'), derUtcTime('350101000000Z')),
        cnName,
        spkiDer,
      );
      const sig = crypto.sign('sha256', tbs, privateKey);
      const certDer = derSeq(tbs, algId, derBitStr(sig));
      const certPem = `-----BEGIN CERTIFICATE-----\n${certDer.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`;

      const certDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultdrop-tls-'));
      tempDirs.push(certDir);
      const keyPath = path.join(certDir, 'key.pem');
      const certPath = path.join(certDir, 'cert.pem');
      fs.writeFileSync(keyPath, keyPem, 'utf8');
      fs.writeFileSync(certPath, certPem, 'utf8');

      const tls = loadOverlayTlsConfig(
        {
          OVERLAY_TLS_CERT: certPath,
          OVERLAY_TLS_KEY: keyPath,
          OVERLAY_HTTPS_PORT: '0',
        },
        certDir,
      );
      expect(tls).not.toBeNull();

      const { engine, logger } = createEngineHarness('simulator');
      const server = createLocalOverlayServer({
        engine,
        overlayDir: REAL_OVERLAY_DIR,
        port: 0,
        tls,
        logger,
        getHealth: () => ({
          ok: true,
          uptimeSec: 1,
          adapter: {
            mode: 'simulator',
            state: 'simulator',
            username: 'simulator',
            reconnectCount: 0,
            lastEventAt: null,
            lastError: null,
          },
          outboxPending: 0,
          activeRunId: engine.getActiveRun().id,
          vaultCode: engine.getActiveRun().vaultCode,
          phase: 'active',
          isSimulated: true,
          overlayClients: 0,
          memoryRssMb: 30,
        }),
      });
      cleanups.push(() => server.stop());
      const bound = await server.start();
      expect(bound.httpsPort).toBeGreaterThan(0);

      // Verify HTTPS GET /overlay returns 200
      const httpsBody = await new Promise<{ status: number; body: string }>((resolve, reject) => {
        const req = https.get(
          {
            host: '127.0.0.1',
            port: bound.httpsPort,
            path: '/overlay',
            rejectUnauthorized: false,
          },
          (res) => {
            let data = '';
            res.setEncoding('utf8');
            res.on('data', (chunk) => {
              data += chunk;
            });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body: data }));
          },
        );
        req.on('error', reject);
      });
      expect(httpsBody.status).toBe(200);
      expect(httpsBody.body).toContain('gameCanvas');

      // Verify WSS /ws/overlay receives immediate snapshot
      const ws = new WebSocket(`wss://127.0.0.1:${bound.httpsPort}/ws/overlay`, {
        rejectUnauthorized: false,
      });
      const firstMsg = await new Promise<string>((resolve, reject) => {
        ws.once('message', (buf) => resolve(buf.toString('utf8')));
        ws.once('error', reject);
      });
      ws.close();
      expect(JSON.parse(firstMsg)).toMatchObject({ type: 'snapshot' });
    }, 20_000);

    it('serves proxied /overlay/avatar/<hex>.img clips cleanly and rejects invalid avatar paths', async () => {
      const { engine, logger } = createEngineHarness('simulator');
      const samplePng = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      const server = createLocalOverlayServer({
        engine,
        overlayDir: REAL_OVERLAY_DIR,
        port: 0,
        logger,
        getAvatarClip: (id: string) =>
          id === '0123456789abcdef' ? { bytes: samplePng, contentType: 'image/png' } : null,
        getHealth: () => ({
          ok: true,
          uptimeSec: 1,
          adapter: {
            mode: 'simulator',
            state: 'simulator',
            username: 'simulator',
            reconnectCount: 0,
            lastEventAt: null,
            lastError: null,
          },
          outboxPending: 0,
          activeRunId: engine.getActiveRun().id,
          vaultCode: engine.getActiveRun().vaultCode,
          phase: 'active',
          isSimulated: true,
          overlayClients: 0,
          memoryRssMb: 30,
        }),
      });
      cleanups.push(() => server.stop());
      const bound = await server.start();
      const base = `http://127.0.0.1:${bound.port}`;

      const okRes = await fetch(`${base}/overlay/avatar/0123456789abcdef.img`);
      expect(okRes.status).toBe(200);
      expect(okRes.headers.get('content-type')).toBe('image/png');
      const okBytes = Buffer.from(await okRes.arrayBuffer());
      expect(okBytes.equals(samplePng)).toBe(true);

      const missRes = await fetch(`${base}/overlay/avatar/fedcba9876543210.img`);
      expect(missRes.status).toBe(404);

      const badRes = await fetch(`${base}/overlay/avatar/..%2Fsecret.img`);
      expect(badRes.status).toBe(404);
    });
  });
});
