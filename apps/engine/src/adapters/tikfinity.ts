import WebSocket, { type RawData } from 'ws';
import type { HeartbeatTikTokStatus } from '@vaultdrop/shared';
import type { VaultEngine } from '../game/engine.js';
import type { StreakDeduplicator } from '../game/streak.js';
import type { JsonlLogger } from '../observability/logger.js';
import type { AdapterStatus, GiftAdapter } from './types.js';
import {
  asIdString,
  formatAdapterError,
  formatTikTokHandle,
  getReconnectDelayMs,
  ingestNormalizedGift,
  toFiniteInt,
  type AdapterAlertHandler,
} from './helpers.js';

export const DEFAULT_TIKFINITY_WS_URL = 'ws://localhost:21213';

export interface TikFinityWebSocketLike {
  on(event: 'open', listener: () => void): unknown;
  on(event: 'message', listener: (data: RawData | string | Buffer) => void): unknown;
  on(event: 'close', listener: (code: number, reason: Buffer | string) => void): unknown;
  on(event: 'error', listener: (err: Error) => void): unknown;
  close(code?: number, data?: string): void;
  terminate?(): void;
  removeAllListeners?(): unknown;
}

export interface TikFinityAdapterOptions {
  wsUrl?: string;
  username?: string;
  engine: VaultEngine;
  dedup: StreakDeduplicator;
  logger: JsonlLogger;
  onAlert?: AdapterAlertHandler;
  onChat?: (handle: string, comment: string) => void;
  onMemberJoin?: (handle: string) => void;
  resolveAvatarUrl?: (remoteUrl: string | null | undefined) => string | null;
  wsFactory?: (url: string) => TikFinityWebSocketLike;
  now?: () => number;
}

function decodeRawData(raw: RawData | string | Buffer): string {
  if (typeof raw === 'string') {
    return raw;
  }
  if (Buffer.isBuffer(raw)) {
    return raw.toString('utf8');
  }
  if (Array.isArray(raw)) {
    return Buffer.concat(raw).toString('utf8');
  }
  return Buffer.from(raw).toString('utf8');
}

/**
 * Live TikTok ingestion adapter consuming TikFinity desktop WebSocket JSON events
 * (`gift` and `like`) with combo deduplication and exponential backoff reconnection.
 */
export class TikFinityAdapter implements GiftAdapter {
  readonly mode = 'tikfinity' as const;

  private readonly wsUrl: string;
  private readonly username: string;
  private readonly engine: VaultEngine;
  private readonly dedup: StreakDeduplicator;
  private readonly logger: JsonlLogger;
  private readonly onAlert?: AdapterAlertHandler;
  private readonly onChat?: (handle: string, comment: string) => void;
  private readonly onMemberJoin?: (handle: string) => void;
  private readonly resolveAvatarUrl?: (remoteUrl: string | null | undefined) => string | null;
  private readonly wsFactory: (url: string) => TikFinityWebSocketLike;
  private readonly now: () => number;

  private state: HeartbeatTikTokStatus = 'disconnected';
  private reconnectCount = 0;
  private backoffAttempt = 0;
  private lastEventAt: string | null = null;
  private lastError: string | null = null;
  private stopped = true;
  private socket: TikFinityWebSocketLike | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: TikFinityAdapterOptions) {
    this.wsUrl = options.wsUrl ?? DEFAULT_TIKFINITY_WS_URL;
    this.username = (options.username ?? '').trim();
    this.engine = options.engine;
    this.dedup = options.dedup;
    this.logger = options.logger;
    this.onAlert = options.onAlert;
    this.onChat = options.onChat;
    this.onMemberJoin = options.onMemberJoin;
    this.resolveAvatarUrl = options.resolveAvatarUrl;
    this.now = options.now ?? (() => Date.now());
    this.wsFactory = options.wsFactory ?? ((url: string) => new WebSocket(url));
  }

  /**
   * Open the TikFinity WebSocket connection and begin ingesting frames.
   */
  async start(): Promise<void> {
    if (!this.stopped && (this.state === 'connected' || this.state === 'connecting')) {
      return;
    }
    this.stopped = false;
    this.lastError = null;
    this.backoffAttempt = 0;
    this.clearReconnectTimer();
    this.state = 'connecting';
    this.connectSocket();
  }

  /**
   * Close the TikFinity WebSocket cleanly and halt reconnect timers.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.clearReconnectTimer();
    const active = this.socket;
    this.socket = null;
    this.state = 'disconnected';
    if (active) {
      active.removeAllListeners?.();
      try {
        active.close();
      } catch {
        // Ignore close errors during shutdown
      }
    }
    this.logger.info('tiktok', 'TikFinityAdapter stopped', { wsUrl: this.wsUrl });
  }

  /**
   * Return current adapter connectivity and telemetry status.
   */
  getStatus(): AdapterStatus {
    return {
      mode: this.mode,
      state: this.state,
      username: this.username,
      reconnectCount: this.reconnectCount,
      lastEventAt: this.lastEventAt,
      lastError: this.lastError,
    };
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private detachSocket(ws: TikFinityWebSocketLike): void {
    if (this.socket === ws) {
      this.socket = null;
    }
    ws.removeAllListeners?.();
    try {
      ws.close();
    } catch {
      // Socket may already be closed
    }
  }

  private connectSocket(): void {
    if (this.stopped) {
      return;
    }

    let ws: TikFinityWebSocketLike;
    try {
      ws = this.wsFactory(this.wsUrl);
    } catch (err) {
      const message = formatAdapterError(err);
      this.lastError = message;
      this.logger.warn('tiktok', 'Failed to create TikFinity WebSocket', {
        wsUrl: this.wsUrl,
        error: message,
      });
      this.onAlert?.('warn', `TikFinity connection failed: ${message}`, { wsUrl: this.wsUrl });
      this.scheduleReconnect();
      return;
    }

    this.socket = ws;

    ws.on('open', () => {
      if (this.stopped || this.socket !== ws) {
        return;
      }
      this.state = 'connected';
      this.backoffAttempt = 0;
      this.lastError = null;
      this.logger.info('tiktok', 'Connected to TikFinity WebSocket', {
        wsUrl: this.wsUrl,
        reconnectCount: this.reconnectCount,
      });
    });

    ws.on('message', (raw: RawData | string | Buffer) => {
      if (this.stopped || this.socket !== ws) {
        return;
      }
      this.handleMessage(raw);
    });

    ws.on('close', (code: number, reason: Buffer | string) => {
      if (this.stopped || this.socket !== ws) {
        return;
      }
      const reasonStr = Buffer.isBuffer(reason) ? reason.toString('utf8') : String(reason ?? '');
      const msg = reasonStr || `WebSocket closed (${code})`;
      this.lastError = msg;
      this.detachSocket(ws);
      this.logger.warn('tiktok', 'TikFinity WebSocket closed; scheduling reconnect', {
        wsUrl: this.wsUrl,
        code,
        reason: msg,
      });
      this.onAlert?.('warn', `TikFinity disconnected: ${msg}`, { wsUrl: this.wsUrl, code });
      this.scheduleReconnect();
    });

    ws.on('error', (err: Error) => {
      if (this.stopped || this.socket !== ws) {
        return;
      }
      const msg = formatAdapterError(err);
      this.lastError = msg;
      this.detachSocket(ws);
      this.logger.error('tiktok', 'TikFinity WebSocket error', {
        wsUrl: this.wsUrl,
        error: msg,
      });
      this.onAlert?.('warn', `TikFinity WebSocket error: ${msg}`, { wsUrl: this.wsUrl });
      this.scheduleReconnect();
    });
  }

  private handleMessage(raw: RawData | string | Buffer): void {
    let frame: { event?: unknown; data?: Record<string, unknown> };
    try {
      const parsed = JSON.parse(decodeRawData(raw));
      if (!parsed || typeof parsed !== 'object') {
        return;
      }
      frame = parsed as { event?: unknown; data?: Record<string, unknown> };
    } catch (err) {
      this.logger.warn('tiktok', 'Ignoring malformed TikFinity JSON frame', {
        error: formatAdapterError(err),
      });
      return;
    }

    const data = frame.data;
    if (!data || typeof data !== 'object') {
      return;
    }

    const nowMs = this.now();
    if (frame.event === 'gift') {
      this.lastEventAt = new Date(nowMs).toISOString();
      const tiktokUserId = asIdString(data.userId) || asIdString(data.uniqueId) || 'unknown';
      const handle = formatTikTokHandle(data.uniqueId ?? data.nickname, tiktokUserId);
      const giftId = toFiniteInt(data.giftId, 0);
      const giftName =
        typeof data.giftName === 'string' && data.giftName.trim()
          ? data.giftName.trim()
          : `Gift #${giftId}`;
      const unitCoins = toFiniteInt(data.diamondCount, 0);
      const giftType = toFiniteInt(data.giftType, 0);
      const repeatCount = Math.max(1, toFiniteInt(data.repeatCount, 1));
      const repeatEnd = Boolean(data.repeatEnd);
      const groupIdRaw = asIdString(data.groupId);
      const groupId = groupIdRaw !== '' ? groupIdRaw : undefined;

      const rawAvatar = typeof data.profilePictureUrl === 'string' ? data.profilePictureUrl : null;
      const avatarUrl = this.resolveAvatarUrl?.(rawAvatar) ?? null;

      ingestNormalizedGift({
        gift: {
          tiktokUserId,
          handle,
          giftId,
          giftName,
          unitCoins,
          giftType,
          repeatCount,
          repeatEnd,
          groupId,
          occurredAtMs: nowMs,
          avatarUrl,
        },
        source: this.mode,
        dedup: this.dedup,
        engine: this.engine,
        logger: this.logger,
      });
      return;
    }

    if (frame.event === 'like') {
      this.lastEventAt = new Date(nowMs).toISOString();
      const count = toFiniteInt(data.likeCount ?? data.count, 0);
      if (count <= 0) {
        return;
      }
      const handle = formatTikTokHandle(
        data.uniqueId ?? data.nickname ?? data.userId,
        'viewer',
      );
      const rawAvatar = typeof data.profilePictureUrl === 'string' ? data.profilePictureUrl : null;
      const avatarUrl = this.resolveAvatarUrl?.(rawAvatar) ?? null;
      this.engine.ingestLikes({
        handle,
        count,
        isSimulated: false,
        avatarUrl,
      });
      return;
    }

    if (frame.event === 'roomUser') {
      const viewerCount = toFiniteInt(data.viewerCount, -1);
      if (viewerCount >= 0) {
        this.lastEventAt = new Date(nowMs).toISOString();
        this.engine.updateViewerCount(viewerCount, false);
      }
      return;
    }

    if (frame.event === 'chat' && this.onChat) {
      this.lastEventAt = new Date(nowMs).toISOString();
      const comment = typeof data.comment === 'string' ? data.comment.trim() : '';
      if (!comment) {
        return;
      }
      const handle = formatTikTokHandle(
        data.uniqueId ?? data.nickname ?? data.userId,
        'viewer',
      );
      this.onChat(handle, comment);
      return;
    }

    if ((frame.event === 'member' || frame.event === 'join') && this.onMemberJoin) {
      this.lastEventAt = new Date(nowMs).toISOString();
      const rawName = data.uniqueId ?? data.nickname;
      if (typeof rawName !== 'string' || !rawName.trim()) {
        return;
      }
      this.onMemberJoin(formatTikTokHandle(rawName, 'viewer'));
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.reconnectTimer !== null) {
      return;
    }
    this.state = 'reconnecting';
    const delayMs = getReconnectDelayMs(this.backoffAttempt);
    this.backoffAttempt += 1;

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.stopped) {
        return;
      }
      this.reconnectCount += 1;
      this.state = 'reconnecting';
      this.connectSocket();
    }, delayMs);
  }
}
