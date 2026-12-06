import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  DEFAULT_ADMIN_SETTINGS,
  DEFAULT_TIERS,
  type OverlayDeltaEvent,
} from '@vaultdrop/shared';
import { openVaultDb } from '../../storage/db.js';
import { VaultRepository } from '../../storage/repository.js';
import { VaultEngine } from '../../game/engine.js';
import { StreakDeduplicator } from '../../game/streak.js';
import { JsonlLogger } from '../../observability/logger.js';
import { TikTokConnectorAdapter, type TikTokLikeClient } from '../tiktok.js';
import { TikFinityAdapter, type TikFinityWebSocketLike } from '../tikfinity.js';
import { SimulatorAdapter } from '../simulator.js';

class MockTikTokClient extends EventEmitter implements TikTokLikeClient {
  public connectCalls = 0;
  public disconnectCalls = 0;
  public connectImpl: () => Promise<unknown> = async () => ({ roomId: 'room-1' });

  async connect(): Promise<unknown> {
    this.connectCalls += 1;
    const res = await this.connectImpl();
    this.emit('connected', res);
    return res;
  }

  async disconnect(): Promise<void> {
    this.disconnectCalls += 1;
  }
}

class MockWebSocket extends EventEmitter implements TikFinityWebSocketLike {
  public closeCalls = 0;

  close(): void {
    this.closeCalls += 1;
  }
}

describe('GiftAdapters', () => {
  const tempDirs: string[] = [];
  const openDbs: DatabaseSync[] = [];

  function createHarness(adapterMode: 'tiktok_connector' | 'tikfinity' | 'simulator') {
    const logDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultdrop-adapters-'));
    tempDirs.push(logDir);
    const db = openVaultDb(':memory:');
    openDbs.push(db);
    const repo = new VaultRepository(db);
    const engine = new VaultEngine(
      repo,
      DEFAULT_TIERS,
      { ...DEFAULT_ADMIN_SETTINGS },
      { adapterMode, now: () => Date.now() },
    );
    engine.hydrate();
    const dedup = new StreakDeduplicator();
    const logger = new JsonlLogger({ logDir, now: () => new Date(Date.now()) });
    return { db, repo, engine, dedup, logger, logDir };
  }

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-06T12:00:00.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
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

  describe('TikFinityAdapter', () => {
    it('normalizes combo gift ticks via StreakDeduplicator and likes into VaultEngine with source tikfinity and isSimulated=false', async () => {
      const { db, engine, dedup, logger } = createHarness('tikfinity');
      const socket = new MockWebSocket();
      const events: OverlayDeltaEvent[] = [];
      engine.on('overlay_event', (ev: OverlayDeltaEvent) => events.push(ev));

      const adapter = new TikFinityAdapter({
        wsUrl: 'ws://localhost:21213',
        username: 'creator_nz',
        engine,
        dedup,
        logger,
        wsFactory: () => socket,
      });

      await adapter.start();
      expect(adapter.getStatus().state).toBe('connecting');

      socket.emit('open');
      expect(adapter.getStatus()).toMatchObject({
        mode: 'tikfinity',
        state: 'connected',
        username: 'creator_nz',
        reconnectCount: 0,
      });

      // Combo tick 1 (repeatCount: 1)
      socket.emit(
        'message',
        JSON.stringify({
          event: 'gift',
          data: {
            userId: 'u42',
            uniqueId: 'kiwiraider',
            giftId: 5655,
            giftName: 'Rose',
            diamondCount: 10,
            repeatCount: 1,
            repeatEnd: false,
            giftType: 1,
            groupId: 'grp-1',
          },
        }),
      );

      // Combo tick 2 (repeatCount: 3 -> delta +2)
      socket.emit(
        'message',
        JSON.stringify({
          event: 'gift',
          data: {
            userId: 'u42',
            uniqueId: 'kiwiraider',
            giftId: 5655,
            giftName: 'Rose',
            diamondCount: 10,
            repeatCount: 3,
            repeatEnd: false,
            giftType: 1,
            groupId: 'grp-1',
          },
        }),
      );

      // Final repeatEnd tick at repeatCount: 3 -> delta 0 (must NOT double count)
      socket.emit(
        'message',
        JSON.stringify({
          event: 'gift',
          data: {
            userId: 'u42',
            uniqueId: 'kiwiraider',
            giftId: 5655,
            giftName: 'Rose',
            diamondCount: 10,
            repeatCount: 3,
            repeatEnd: true,
            giftType: 1,
            groupId: 'grp-1',
          },
        }),
      );

      // Likes frame triggering Frenzy at 1000
      socket.emit(
        'message',
        JSON.stringify({
          event: 'like',
          data: {
            uniqueId: 'kiwiraider',
            likeCount: 1000,
          },
        }),
      );

      // Malformed JSON should be safely ignored
      socket.emit('message', '{not-json');

      const snap = engine.getOverlaySnapshot();
      expect(snap.isSimulated).toBe(false);
      expect(snap.damageDealt).toBe(30); // (1 + 2) * 10 = 30
      expect(snap.mvpHandle).toBe('@kiwiraider');
      expect(snap.frenzyLeftSec).toBe(6);
      expect(events.some((e) => e.type === 'frenzy_start')).toBe(true);

      const giftRows = db
        .prepare('SELECT source, is_simulated, delta_count, total_coins FROM gift_events ORDER BY rowid ASC')
        .all() as Array<{
        source: string;
        is_simulated: number;
        delta_count: number;
        total_coins: number;
      }>;
      expect(giftRows).toEqual([
        { source: 'tikfinity', is_simulated: 0, delta_count: 1, total_coins: 10 },
        { source: 'tikfinity', is_simulated: 0, delta_count: 2, total_coins: 20 },
      ]);

      await adapter.stop();
    });

    it('reconnects with exponential backoff (2s -> 5s -> 15s -> 30s) until stop()', async () => {
      const { engine, dedup, logger } = createHarness('tikfinity');
      const sockets: MockWebSocket[] = [];
      const alerts: Array<{ severity: string; msg: string }> = [];

      const adapter = new TikFinityAdapter({
        engine,
        dedup,
        logger,
        onAlert: (severity, msg) => alerts.push({ severity, msg }),
        wsFactory: () => {
          const ws = new MockWebSocket();
          sockets.push(ws);
          return ws;
        },
      });

      await adapter.start();
      expect(sockets).toHaveLength(1);
      sockets[0].emit('open');

      // Disconnect 1 -> backoff 2000ms
      sockets[0].emit('close', 1006, 'dropped');
      expect(adapter.getStatus().state).toBe('reconnecting');
      expect(alerts[0]?.severity).toBe('warn');

      await vi.advanceTimersByTimeAsync(1999);
      expect(sockets).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(2);
      expect(adapter.getStatus().reconnectCount).toBe(1);

      // Disconnect 2 -> backoff 5000ms
      sockets[1].emit('error', new Error('ECONNREFUSED'));
      await vi.advanceTimersByTimeAsync(4999);
      expect(sockets).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(3);
      expect(adapter.getStatus().reconnectCount).toBe(2);

      // Disconnect 3 -> backoff 15000ms
      sockets[2].emit('close', 1006, 'offline');
      await vi.advanceTimersByTimeAsync(14999);
      expect(sockets).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(4);
      expect(adapter.getStatus().reconnectCount).toBe(3);

      // Disconnect 4 -> backoff capped at 30000ms
      sockets[3].emit('close', 1006, 'offline');
      await vi.advanceTimersByTimeAsync(29999);
      expect(sockets).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(1);
      expect(sockets).toHaveLength(5);
      expect(adapter.getStatus().reconnectCount).toBe(4);

      // Disconnect 5 -> still capped at 30000ms, then stop() cancels pending timer
      sockets[4].emit('close', 1006, 'offline');
      await adapter.stop();
      expect(adapter.getStatus().state).toBe('disconnected');

      await vi.advanceTimersByTimeAsync(60_000);
      expect(sockets).toHaveLength(5);
    });
  });

  describe('TikTokConnectorAdapter', () => {
    it('ingests v2 proto and flat gift/like events into VaultEngine with source tiktok_connector and isSimulated=false', async () => {
      const { db, engine, dedup, logger } = createHarness('tiktok_connector');
      const client = new MockTikTokClient();

      const adapter = new TikTokConnectorAdapter({
        username: 'vault_streamer',
        engine,
        dedup,
        logger,
        connectorFactory: () => client,
      });

      await adapter.start();
      expect(client.connectCalls).toBe(1);
      expect(adapter.getStatus()).toMatchObject({
        mode: 'tiktok_connector',
        state: 'connected',
        username: 'vault_streamer',
      });

      // v2/v3 tiktok-live-connector gift payload shape
      client.emit('gift', {
        giftId: '5879',
        repeatCount: 2,
        repeatEnd: 1,
        groupId: 'g-v3-1',
        user: {
          id: '9001',
          displayId: 'alice_nz',
        },
        gift: {
          id: '5879',
          name: 'Doughnut',
          diamondCount: 30,
          type: 0,
        },
      });

      // Flat legacy-style gift payload shape (including numeric userId and empty repeatCount)
      client.emit('gift', {
        userId: 9002,
        uniqueId: 'bob_nz',
        giftId: 5655,
        giftName: 'Galaxy',
        diamondCount: 1000,
        repeatCount: '',
        repeatEnd: true,
        giftType: 0,
        groupId: 'g-flat-1',
      });

      // Like event (v3 uses `count`, legacy uses `likeCount`)
      client.emit('like', {
        count: 450,
        user: { displayId: 'alice_nz' },
      });
      client.emit('like', {
        likeCount: 600,
        uniqueId: 'bob_nz',
      });

      const snap = engine.getOverlaySnapshot();
      expect(snap.isSimulated).toBe(false);
      expect(snap.damageDealt).toBe(1060); // 2*30 + 1000
      expect(snap.mvpHandle).toBe('@bob_nz');
      expect(snap.likes).toBe(50); // 1050 wrapped by 1000 -> Frenzy triggered!
      expect(snap.frenzyLeftSec).toBe(6);

      const rows = db
        .prepare('SELECT tiktok_user_id, handle, source, is_simulated, total_coins FROM gift_events ORDER BY rowid ASC')
        .all() as Array<{
        tiktok_user_id: string;
        handle: string;
        source: string;
        is_simulated: number;
        total_coins: number;
      }>;
      expect(rows).toEqual([
        { tiktok_user_id: '9001', handle: '@alice_nz', source: 'tiktok_connector', is_simulated: 0, total_coins: 60 },
        { tiktok_user_id: '9002', handle: '@bob_nz', source: 'tiktok_connector', is_simulated: 0, total_coins: 1000 },
      ]);

      await adapter.stop();
      expect(client.disconnectCalls).toBe(1);
    });

    it('reconnects with exponential backoff (2s -> 5s -> 15s -> 30s) and fires warn alert on disconnect', async () => {
      const { engine, dedup, logger } = createHarness('tiktok_connector');
      const clients: MockTikTokClient[] = [];
      const alerts: Array<{ severity: string; msg: string; ctx?: Record<string, unknown> }> = [];

      const adapter = new TikTokConnectorAdapter({
        username: 'vault_streamer',
        engine,
        dedup,
        logger,
        onAlert: (severity, msg, ctx) => alerts.push({ severity, msg, ctx }),
        connectorFactory: () => {
          const c = new MockTikTokClient();
          clients.push(c);
          return c;
        },
      });

      await adapter.start();
      expect(clients).toHaveLength(1);

      // Subsequent reconnect attempts fail
      const makeFailingFactoryClient = (c: MockTikTokClient) => {
        c.connectImpl = async () => {
          throw new Error('stream offline');
        };
      };

      // Emit disconnect on initial client
      clients[0].emit('disconnected', { code: 1006, reason: 'socket reset' });
      expect(adapter.getStatus().state).toBe('reconnecting');
      expect(alerts.some((a) => a.severity === 'warn')).toBe(true);

      // Override factory behavior before reconnects run by modifying each created client?
      // Better: let connectorFactory fail from client #2 onward via wrapper
      await adapter.stop();

      const failingClients: MockTikTokClient[] = [];
      let shouldFail = false;
      const adapter2 = new TikTokConnectorAdapter({
        username: 'vault_streamer',
        engine,
        dedup,
        logger,
        onAlert: (severity, msg, ctx) => alerts.push({ severity, msg, ctx }),
        connectorFactory: () => {
          const c = new MockTikTokClient();
          if (shouldFail) {
            makeFailingFactoryClient(c);
          }
          failingClients.push(c);
          return c;
        },
      });

      alerts.length = 0;
      await adapter2.start();
      shouldFail = true;

      failingClients[0].emit('disconnected', { code: 1006, reason: 'network drop' });
      expect(alerts.some((a) => a.severity === 'warn')).toBe(true);

      await vi.advanceTimersByTimeAsync(1999);
      expect(failingClients).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(1); // 2000ms
      expect(failingClients).toHaveLength(2);
      expect(adapter2.getStatus().reconnectCount).toBe(1);

      await vi.advanceTimersByTimeAsync(4999);
      expect(failingClients).toHaveLength(2);
      await vi.advanceTimersByTimeAsync(1); // 5000ms
      expect(failingClients).toHaveLength(3);
      expect(adapter2.getStatus().reconnectCount).toBe(2);

      await vi.advanceTimersByTimeAsync(14999);
      expect(failingClients).toHaveLength(3);
      await vi.advanceTimersByTimeAsync(1); // 15000ms
      expect(failingClients).toHaveLength(4);
      expect(adapter2.getStatus().reconnectCount).toBe(3);

      await vi.advanceTimersByTimeAsync(29999);
      expect(failingClients).toHaveLength(4);
      await vi.advanceTimersByTimeAsync(1); // 30000ms
      expect(failingClients).toHaveLength(5);
      expect(adapter2.getStatus().reconnectCount).toBe(4);

      await adapter2.stop();
      expect(adapter2.getStatus().state).toBe('disconnected');
      await vi.advanceTimersByTimeAsync(60_000);
      expect(failingClients).toHaveLength(5);
    });
  });

  describe('SimulatorAdapter', () => {
    it('routes gifts and likes strictly as isSimulated=true with source simulator and stops intervals cleanly on stop()', async () => {
      const { db, repo, engine, logger } = createHarness('simulator');
      const adapter = new SimulatorAdapter({ engine, logger });

      await adapter.start();
      expect(adapter.getStatus()).toMatchObject({
        mode: 'simulator',
        state: 'simulator',
      });

      const outboxBefore = repo.countPendingOutbox();

      adapter.fireSingleGift('@TestSim', 'Galaxy', 1000, 1);
      adapter.fireSingleGift('@TestSim', 'Galaxy', 1000, 1); // unique idempotencyKey each time
      adapter.fireLikes('@TestSim', 1000);

      const snap = engine.getOverlaySnapshot();
      expect(snap.isSimulated).toBe(true);
      expect(snap.damageDealt).toBe(2000);
      expect(snap.frenzyLeftSec).toBe(6);

      // Must NEVER enqueue simulated data into sync_outbox
      expect(repo.countPendingOutbox()).toBe(outboxBefore);
      const simOutboxCount = (
        db
          .prepare("SELECT COUNT(*) AS cnt FROM sync_outbox WHERE entity_type = 'gift_event'")
          .get() as { cnt: number }
      ).cnt;
      expect(simOutboxCount).toBe(0);

      const simGifts = db
        .prepare('SELECT source, is_simulated FROM gift_events')
        .all() as Array<{ source: string; is_simulated: number }>;
      expect(simGifts).toEqual([
        { source: 'simulator', is_simulated: 1 },
        { source: 'simulator', is_simulated: 1 },
      ]);

      // Auto-Crowd 650ms interval
      expect(adapter.toggleAutoCrowd()).toBe(true);
      await vi.advanceTimersByTimeAsync(650);
      const afterCrowd = engine.getOverlaySnapshot().damageDealt;
      expect(afterCrowd).toBeGreaterThan(2000);
      expect(adapter.toggleAutoCrowd()).toBe(false);

      // 100-Player Rush 180ms interval (2 gifts/tick)
      expect(adapter.toggleRush100()).toBe(true);
      await vi.advanceTimersByTimeAsync(180);
      const countBeforeStop = (
        db.prepare('SELECT COUNT(*) AS cnt FROM gift_events').get() as { cnt: number }
      ).cnt;
      expect(countBeforeStop).toBeGreaterThanOrEqual(5); // 2 single + >=1 crowd + 2 rush

      // Verify Rush uses @Raider01..@Raider100 format
      const rushHandles = db
        .prepare("SELECT handle FROM gift_events WHERE handle LIKE '@Raider%'")
        .all() as Array<{ handle: string }>;
      expect(rushHandles.map((r) => r.handle)).toContain('@Raider01');
      expect(rushHandles.map((r) => r.handle)).toContain('@Raider02');

      // stop() must halt all active intervals cleanly
      await adapter.stop();
      expect(adapter.getStatus().state).toBe('disconnected');

      await vi.advanceTimersByTimeAsync(5000);
      const countAfterStop = (
        db.prepare('SELECT COUNT(*) AS cnt FROM gift_events').get() as { cnt: number }
      ).cnt;
      expect(countAfterStop).toBe(countBeforeStop);
    });
  });
});
