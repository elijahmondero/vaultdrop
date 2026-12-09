import crypto from 'node:crypto';
import type { JsonlLogger } from '../observability/logger.js';

export interface CachedAvatar {
  bytes: Buffer;
  contentType: string;
}

export interface AvatarCacheOptions {
  logger?: JsonlLogger;
  fetchImpl?: typeof fetch;
  maxEntries?: number;
  maxBytes?: number;
  timeoutMs?: number;
}

const DEFAULT_MAX_ENTRIES = 120;
const DEFAULT_MAX_BYTES = 256 * 1024;
const DEFAULT_TIMEOUT_MS = 4_000;

const PRIVATE_HOST_RE =
  /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?|\[?fc|\[?fd|\[?fe80|172\.(1[6-9]|2\d|3[01])\.)/i;

function isSafeHttpsAvatarUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    if (parsed.protocol !== 'https:') return false;
    if (!parsed.hostname || PRIVATE_HOST_RE.test(parsed.hostname)) return false;
    return true;
  } catch {
    return false;
  }
}

/**
 * Bounded, SSRF-guarded server-side TikTok profile avatar cache so `/overlay`
 * renders real viewer avatars from local `/overlay/avatar/<id>.img` with zero
 * external browser requests, CORS errors, or CDN stalls.
 */
export class AvatarCache {
  private readonly logger?: JsonlLogger;
  private readonly fetchImpl: typeof fetch;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly timeoutMs: number;
  private readonly cache = new Map<string, CachedAvatar>();
  private readonly inFlight = new Set<string>();
  private readonly failedUntilMs = new Map<string, number>();

  constructor(options: AvatarCacheOptions = {}) {
    this.logger = options.logger;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.maxEntries = options.maxEntries ?? DEFAULT_MAX_ENTRIES;
    this.maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  /**
   * Register a remote `https://` TikTok avatar URL, trigger a non-blocking local fetch
   * if not yet cached, and return its local loopback path (`/overlay/avatar/<id>.img`).
   */
  registerAvatarUrl(remoteUrl: string | null | undefined): string | null {
    const trimmed = typeof remoteUrl === 'string' ? remoteUrl.trim() : '';
    if (!trimmed || !isSafeHttpsAvatarUrl(trimmed)) {
      return null;
    }

    const id = crypto.createHash('sha256').update(trimmed).digest('hex').slice(0, 16);
    const localPath = `/overlay/avatar/${id}.img`;

    if (this.cache.has(id) || this.inFlight.has(id)) {
      return localPath;
    }

    const retryAfter = this.failedUntilMs.get(id) ?? 0;
    if (Date.now() < retryAfter) {
      return localPath;
    }

    this.inFlight.add(id);
    void this.fetchAndCache(id, trimmed).finally(() => {
      this.inFlight.delete(id);
    });

    return localPath;
  }

  getAvatar(id: string): CachedAvatar | null {
    const entry = this.cache.get(id);
    if (!entry) return null;
    // Refresh LRU order
    this.cache.delete(id);
    this.cache.set(id, entry);
    return entry;
  }

  private async fetchAndCache(id: string, url: string): Promise<void> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const res = await this.fetchImpl(url, {
        method: 'GET',
        signal: controller.signal,
        headers: {
          Accept: 'image/webp,image/jpeg,image/png,image/*;q=0.8',
        },
      });
      if (!res.ok) {
        this.failedUntilMs.set(id, Date.now() + 60_000);
        return;
      }
      const rawType = (res.headers.get('content-type') ?? '').split(';')[0].trim().toLowerCase();
      if (!rawType.startsWith('image/')) {
        this.failedUntilMs.set(id, Date.now() + 300_000);
        return;
      }
      const arr = await res.arrayBuffer();
      if (arr.byteLength === 0 || arr.byteLength > this.maxBytes) {
        this.failedUntilMs.set(id, Date.now() + 300_000);
        return;
      }
      this.cache.set(id, {
        bytes: Buffer.from(arr),
        contentType: rawType,
      });
      while (this.cache.size > this.maxEntries) {
        const oldestKey = this.cache.keys().next().value;
        if (oldestKey !== undefined) {
          this.cache.delete(oldestKey);
        } else {
          break;
        }
      }
    } catch (err) {
      this.failedUntilMs.set(id, Date.now() + 60_000);
      this.logger?.info('server', 'Avatar fetch skipped; falling back to initials orb', {
        id,
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      clearTimeout(timer);
    }
  }
}
