import { TikTokLiveConnection } from 'tiktok-live-connector';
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

export interface TikTokLikeClient {
  connect(roomId?: string): Promise<unknown>;
  disconnect(): Promise<void>;
  on(event: 'gift', listener: (payload: any) => void): unknown;
  on(event: 'like', listener: (payload: any) => void): unknown;
  on(event: 'roomUser', listener: (payload: any) => void): unknown;
  on(event: 'chat', listener: (payload: any) => void): unknown;
  on(event: 'member', listener: (payload: any) => void): unknown;
  on(event: 'connected', listener: (payload: any) => void): unknown;
  on(event: 'disconnected', listener: (payload: any) => void): unknown;
  on(event: 'error', listener: (payload: any) => void): unknown;
  on(event: 'streamEnd', listener: (payload: any) => void): unknown;
  removeAllListeners?(event?: any): unknown;
}

export interface TikTokConnectorAdapterOptions {
  username: string;
  engine: VaultEngine;
  dedup: StreakDeduplicator;
  logger: JsonlLogger;
  onAlert?: AdapterAlertHandler;
  onChat?: (handle: string, comment: string) => void;
  onMemberJoin?: (handle: string) => void;
  resolveAvatarUrl?: (remoteUrl: string | null | undefined) => string | null;
  connectorFactory?: (username: string) => TikTokLikeClient;
  now?: () => number;
}

function asNonEmptyString(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function extractRawAvatarUrl(raw: any): string | null {
  const user = raw?.user ?? {};
  const candidates = [
    raw?.profilePictureUrl,
    user?.profilePictureUrl,
    user?.avatarThumb?.urlList?.[0],
    user?.avatarThumb?.urls?.[0],
    user?.profilePicture?.urls?.[0],
  ];
  for (const c of candidates) {
    if (typeof c === 'string' && c.trim().startsWith('https://')) {
      return c.trim();
    }
  }
  return null;
}

function normalizeGiftPayload(raw: any, nowMs: number) {
  const user = raw?.user ?? {};
  const giftObj = raw?.gift ?? {};
  const ext = raw?.extendedGiftInfo ?? {};
  const details = raw?.giftDetails ?? {};

  const tiktokUserId =
    asIdString(raw?.userId) ||
    asIdString(user?.id) ||
    asIdString(user?.idStr) ||
    asIdString(user?.userId) ||
    asIdString(raw?.uniqueId) ||
    asIdString(user?.displayId) ||
    asIdString(user?.uniqueId) ||
    'unknown';

  const rawHandle =
    asNonEmptyString(raw?.uniqueId) ||
    asNonEmptyString(user?.uniqueId) ||
    asNonEmptyString(user?.displayId) ||
    asNonEmptyString(raw?.nickname) ||
    asNonEmptyString(user?.nickname);

  const giftId = toFiniteInt(raw?.giftId ?? giftObj?.id ?? ext?.id, 0);
  const giftName =
    asNonEmptyString(raw?.giftName) ||
    asNonEmptyString(giftObj?.name) ||
    asNonEmptyString(ext?.name) ||
    asNonEmptyString(details?.giftName) ||
    `Gift #${giftId}`;

  const unitCoins = toFiniteInt(
    raw?.diamondCount ?? giftObj?.diamondCount ?? ext?.diamondCount ?? details?.diamondCount,
    0,
  );

  const rawGiftType = raw?.giftType ?? giftObj?.type ?? ext?.type ?? details?.giftType;
  const giftType =
    rawGiftType !== undefined && rawGiftType !== null
      ? toFiniteInt(rawGiftType, 0)
      : giftObj?.combo === true || ext?.combo === true
        ? 1
        : 0;

  const repeatCount = Math.max(1, toFiniteInt(raw?.repeatCount, 1));
  const repeatEnd = Boolean(raw?.repeatEnd);
  const rawGroupId = asIdString(raw?.groupId);
  const groupId = rawGroupId !== '' ? rawGroupId : undefined;

  return {
    tiktokUserId,
    handle: formatTikTokHandle(rawHandle, tiktokUserId),
    giftId,
    giftName,
    unitCoins,
    giftType,
    repeatCount,
    repeatEnd,
    groupId,
    occurredAtMs: nowMs,
    rawAvatarUrl: extractRawAvatarUrl(raw),
  };
}

/**
 * Live TikTok ingestion adapter backed by `tiktok-live-connector` (`TikTokLiveConnection`)
 * with combo deduplication and capped exponential backoff reconnection.
 */
export class TikTokConnectorAdapter implements GiftAdapter {
  readonly mode = 'tiktok_connector' as const;

  private readonly username: string;
  private readonly engine: VaultEngine;
  private readonly dedup: StreakDeduplicator;
  private readonly logger: JsonlLogger;
  private readonly onAlert?: AdapterAlertHandler;
  private readonly onChat?: (handle: string, comment: string) => void;
  private readonly onMemberJoin?: (handle: string) => void;
  private readonly resolveAvatarUrl?: (remoteUrl: string | null | undefined) => string | null;
  private readonly connectorFactory: (username: string) => TikTokLikeClient;
  private readonly now: () => number;

  private state: HeartbeatTikTokStatus = 'disconnected';
  private reconnectCount = 0;
  private backoffAttempt = 0;
  private lastEventAt: string | null = null;
  private lastError: string | null = null;
  private stopped = true;
  private connecting = false;
  private client: TikTokLikeClient | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(options: TikTokConnectorAdapterOptions) {
    this.username = options.username.trim();
    this.engine = options.engine;
    this.dedup = options.dedup;
    this.logger = options.logger;
    this.onAlert = options.onAlert;
    this.onChat = options.onChat;
    this.onMemberJoin = options.onMemberJoin;
    this.resolveAvatarUrl = options.resolveAvatarUrl;
    this.now = options.now ?? (() => Date.now());
    this.connectorFactory =
      options.connectorFactory ??
      ((username: string) =>
        new TikTokLiveConnection(username, {
          enableExtendedGiftInfo: true,
        }) as unknown as TikTokLikeClient);
  }

  /**
   * Connect to the configured TikTok Live room and begin ingesting gifts/likes.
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
    await this.connectAttempt();
  }

  /**
   * Disconnect cleanly and cancel any pending reconnect timers.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.clearReconnectTimer();
    const active = this.client;
    this.client = null;
    this.state = 'disconnected';
    if (active) {
      active.removeAllListeners?.();
      try {
        await active.disconnect();
      } catch (err) {
        this.logger.warn('tiktok', 'Error disconnecting TikTok client', {
          username: this.username,
          error: formatAdapterError(err),
        });
      }
    }
    this.logger.info('tiktok', 'TikTokConnectorAdapter stopped', { username: this.username });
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

  private detachClient(client: TikTokLikeClient): void {
    if (this.client === client) {
      this.client = null;
    }
    client.removeAllListeners?.();
  }

  private async connectAttempt(): Promise<void> {
    if (this.stopped) {
      return;
    }
    if (this.client) {
      const stale = this.client;
      this.detachClient(stale);
      void stale.disconnect().catch(() => {});
    }

    const client = this.connectorFactory(this.username);
    this.client = client;
    this.attachListeners(client);

    this.connecting = true;
    try {
      await client.connect();
      if (this.stopped || this.client !== client) {
        await client.disconnect().catch(() => {});
        return;
      }
      this.markConnected();
    } catch (err) {
      if (this.stopped || this.client !== client) {
        return;
      }
      const message = formatAdapterError(err);
      this.lastError = message;
      this.detachClient(client);
      this.logger.warn('tiktok', 'TikTok connection attempt failed', {
        username: this.username,
        error: message,
      });
      this.onAlert?.('warn', `TikTok connection failed: ${message}`, {
        username: this.username,
      });
      this.scheduleReconnect();
    } finally {
      this.connecting = false;
    }
  }

  private markConnected(): void {
    if (this.state !== 'connected') {
      this.state = 'connected';
      this.backoffAttempt = 0;
      this.lastError = null;
      this.logger.info('tiktok', 'Connected to TikTok Live stream', {
        username: this.username,
        reconnectCount: this.reconnectCount,
      });
    }
  }

  private attachListeners(client: TikTokLikeClient): void {
    client.on('connected', () => {
      if (this.stopped || this.client !== client) {
        return;
      }
      this.markConnected();
    });

    client.on('gift', (raw: any) => {
      if (this.stopped || this.client !== client) {
        return;
      }
      const nowMs = this.now();
      this.lastEventAt = new Date(nowMs).toISOString();
      const { rawAvatarUrl, ...giftBase } = normalizeGiftPayload(raw, nowMs);
      const avatarUrl = this.resolveAvatarUrl?.(rawAvatarUrl) ?? null;
      ingestNormalizedGift({
        gift: { ...giftBase, avatarUrl },
        source: this.mode,
        dedup: this.dedup,
        engine: this.engine,
        logger: this.logger,
      });
    });

    client.on('like', (raw: any) => {
      if (this.stopped || this.client !== client) {
        return;
      }
      const nowMs = this.now();
      this.lastEventAt = new Date(nowMs).toISOString();
      const count = toFiniteInt(raw?.likeCount ?? raw?.count, 0);
      if (count <= 0) {
        return;
      }
      const user = raw?.user ?? {};
      const rawHandle =
        asNonEmptyString(raw?.uniqueId) ||
        asNonEmptyString(user?.uniqueId) ||
        asNonEmptyString(user?.displayId) ||
        asNonEmptyString(raw?.nickname) ||
        asNonEmptyString(user?.nickname);
      const fallbackId = asIdString(raw?.userId) || asIdString(user?.id) || 'viewer';
      const avatarUrl = this.resolveAvatarUrl?.(extractRawAvatarUrl(raw)) ?? null;
      this.engine.ingestLikes({
        handle: formatTikTokHandle(rawHandle, fallbackId),
        count,
        isSimulated: false,
        avatarUrl,
      });
    });

    client.on('roomUser', (raw: any) => {
      if (this.stopped || this.client !== client) {
        return;
      }
      const viewerCount = toFiniteInt(raw?.viewerCount, -1);
      if (viewerCount >= 0) {
        this.engine.updateViewerCount(viewerCount, false);
      }
    });

    client.on('chat', (raw: any) => {
      if (this.stopped || this.client !== client || !this.onChat) {
        return;
      }
      const comment = asNonEmptyString(raw?.comment);
      if (!comment) {
        return;
      }
      const user = raw?.user ?? {};
      const rawHandle =
        asNonEmptyString(raw?.uniqueId) ||
        asNonEmptyString(user?.uniqueId) ||
        asNonEmptyString(user?.displayId) ||
        asNonEmptyString(raw?.nickname) ||
        asNonEmptyString(user?.nickname);
      const fallbackId = asIdString(raw?.userId) || asIdString(user?.id) || 'viewer';
      this.onChat(formatTikTokHandle(rawHandle, fallbackId), comment);
    });

    client.on('member', (raw: any) => {
      if (this.stopped || this.client !== client || !this.onMemberJoin) {
        return;
      }
      const user = raw?.user ?? {};
      const rawHandle =
        asNonEmptyString(raw?.uniqueId) ||
        asNonEmptyString(user?.uniqueId) ||
        asNonEmptyString(user?.displayId) ||
        asNonEmptyString(raw?.nickname) ||
        asNonEmptyString(user?.nickname);
      if (!rawHandle) {
        return;
      }
      this.onMemberJoin(formatTikTokHandle(rawHandle, 'viewer'));
    });

    client.on('streamEnd', () => {
      if (this.stopped || this.client !== client) {
        return;
      }
      this.logger.info('tiktok', 'TikTok stream ended', { username: this.username });
    });

    client.on('disconnected', (payload: any) => {
      if (this.stopped || this.client !== client) {
        return;
      }
      const reason = formatAdapterError(payload ?? 'Disconnected from TikTok Live');
      this.lastError = reason;
      this.detachClient(client);
      this.logger.warn('tiktok', 'TikTok Live disconnected; scheduling reconnect', {
        username: this.username,
        reason,
      });
      this.onAlert?.('warn', `TikTok Live disconnected: ${reason}`, {
        username: this.username,
      });
      this.scheduleReconnect();
    });

    client.on('error', (err: any) => {
      if (this.stopped || this.client !== client) {
        return;
      }
      const message = formatAdapterError(err);
      this.lastError = message;
      this.logger.error('tiktok', 'TikTok connector error', {
        username: this.username,
        error: message,
      });
      if (!this.connecting) {
        this.detachClient(client);
        void client.disconnect().catch(() => {});
        this.onAlert?.('warn', `TikTok connector error: ${message}`, {
          username: this.username,
        });
        this.scheduleReconnect();
      }
    });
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
      void this.connectAttempt();
    }, delayMs);
  }
}
