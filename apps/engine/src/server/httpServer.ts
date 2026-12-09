import fsSync from 'node:fs';
import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
import https from 'node:https';
import type { Duplex } from 'node:stream';
import path from 'node:path';
import WebSocket, { WebSocketServer } from 'ws';
import type { OverlayDeltaEvent, VaultPhase } from '@vaultdrop/shared';
import type { AdapterStatus } from '../adapters/types.js';
import type { VaultEngine } from '../game/engine.js';
import type { JsonlLogger } from '../observability/logger.js';

export type HealthPayload = {
  ok: boolean;
  uptimeSec: number;
  adapter: AdapterStatus;
  outboxPending: number;
  activeRunId: string;
  vaultCode: string;
  phase: VaultPhase;
  isSimulated: boolean;
  overlayClients: number;
  memoryRssMb: number;
};

export interface OverlayTlsOptions {
  port: number;
  cert: string | Buffer;
  key: string | Buffer;
}

export interface LocalOverlayServerOptions {
  engine: VaultEngine;
  getHealth: () => HealthPayload;
  overlayDir: string;
  host?: '127.0.0.1';
  port: number;
  tls?: OverlayTlsOptions | null;
  logger?: JsonlLogger;
  getCohostAudioClip?: (clipId: string) => Buffer | null;
  getAvatarClip?: (avatarId: string) => { bytes: Buffer; contentType: string } | null;
}

export interface LocalOverlayServer {
  start(): Promise<{ host: string; port: number; httpsPort?: number }>;
  stop(): Promise<void>;
  getClientCount(): number;
}

/**
 * Load optional loopback HTTPS TLS certificate & key from environment variables:
 * `OVERLAY_TLS_CERT`, `OVERLAY_TLS_KEY`, and `OVERLAY_HTTPS_PORT` (default `4443`).
 * Returns `null` when TLS is not configured or cert files are missing.
 */
export function loadOverlayTlsConfig(
  env: NodeJS.ProcessEnv = process.env,
  baseDir: string = process.cwd(),
): OverlayTlsOptions | null {
  const certRaw = env.OVERLAY_TLS_CERT?.trim();
  const keyRaw = env.OVERLAY_TLS_KEY?.trim();
  if (!certRaw || !keyRaw) {
    return null;
  }

  const certPath = path.isAbsolute(certRaw) ? certRaw : path.resolve(baseDir, certRaw);
  const keyPath = path.isAbsolute(keyRaw) ? keyRaw : path.resolve(baseDir, keyRaw);
  if (!fsSync.existsSync(certPath) || !fsSync.existsSync(keyPath)) {
    return null;
  }

  const rawPort = env.OVERLAY_HTTPS_PORT?.trim();
  const port = rawPort ? Number.parseInt(rawPort, 10) : 4443;
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid OVERLAY_HTTPS_PORT: ${rawPort}`);
  }

  return {
    port,
    cert: fsSync.readFileSync(certPath),
    key: fsSync.readFileSync(keyPath),
  };
}

const LOOPBACK_HOST = '127.0.0.1' as const;

const AUDIO_CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.mp3': 'audio/mpeg',
  '.ogg': 'audio/ogg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
};

const SAFE_AUDIO_FILENAME = /^[a-zA-Z0-9_-]+\.(mp3|ogg|wav|m4a)$/i;
const SAFE_COHOST_WAV_FILENAME = /^([a-f0-9-]+)\.wav$/i;
const SAFE_COHOST_ART_FILENAME = /^cohost-(idle|talk|hype)\.(png|webp|gif)$/i;
const SAFE_AVATAR_FILENAME = /^([a-f0-9]{16})\.img$/i;

const IMAGE_CONTENT_TYPES: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
};

const OVERLAY_ASSETS: ReadonlyMap<string, { file: string; contentType: string }> = new Map([
  ['/overlay', { file: 'index.html', contentType: 'text/html; charset=utf-8' }],
  ['/overlay/', { file: 'index.html', contentType: 'text/html; charset=utf-8' }],
  [
    '/overlay/renderer.js',
    { file: 'renderer.js', contentType: 'application/javascript; charset=utf-8' },
  ],
  ['/overlay/sfx.js', { file: 'sfx.js', contentType: 'application/javascript; charset=utf-8' }],
]);

function parsePathname(rawUrl: string | undefined): string | null {
  try {
    const parsed = new URL(rawUrl ?? '/', `http://${LOOPBACK_HOST}`);
    return parsed.pathname;
  } catch {
    return null;
  }
}

function writeNotFound(res: ServerResponse): void {
  res.statusCode = 404;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end('Not Found');
}

function formatErr(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Create the strictly loopback (`127.0.0.1`) HTTP and WebSocket server serving
 * the clean 9:16 OBS Browser Source overlay and `/healthz` telemetry.
 */
export function createLocalOverlayServer(options: LocalOverlayServerOptions): LocalOverlayServer {
  const requestedHost = options.host ?? LOOPBACK_HOST;
  if (requestedHost !== LOOPBACK_HOST) {
    throw new Error(`Overlay server must bind strictly to 127.0.0.1, got: ${String(requestedHost)}`);
  }

  const { engine, getHealth, port, tls, logger, getCohostAudioClip, getAvatarClip } = options;
  const resolvedOverlayDir = path.resolve(options.overlayDir);

  let started = false;
  let stopped = false;
  let boundAddress: { host: string; port: number; httpsPort?: number } | null = null;
  let listenerAttached = false;

  const wss = new WebSocketServer({ noServer: true });

  const onOverlayEvent = (event: OverlayDeltaEvent): void => {
    if (wss.clients.size === 0) {
      return;
    }
    const payload = JSON.stringify(event);
    for (const client of wss.clients) {
      if (client.readyState !== WebSocket.OPEN) {
        continue;
      }
      try {
        client.send(payload, (err) => {
          if (err) {
            logger?.warn('server', 'Failed to send overlay WS delta', {
              error: formatErr(err),
            });
            try {
              client.terminate();
            } catch {
              // Ignore already-closed client
            }
          }
        });
      } catch (err) {
        logger?.warn('server', 'Synchronous error sending overlay WS delta', {
          error: formatErr(err),
        });
        try {
          client.terminate();
        } catch {
          // Ignore already-closed client
        }
      }
    }
  };

  wss.on('connection', (ws) => {
    ws.on('error', (err) => {
      logger?.warn('server', 'Overlay WebSocket client error', { error: formatErr(err) });
      try {
        ws.terminate();
      } catch {
        // Ignore
      }
    });

    if (ws.readyState === WebSocket.OPEN) {
      try {
        const snapshotEvent: OverlayDeltaEvent = {
          type: 'snapshot',
          data: engine.getOverlaySnapshot(),
        };
        ws.send(JSON.stringify(snapshotEvent));
      } catch (err) {
        logger?.warn('server', 'Failed to send initial overlay snapshot', {
          error: formatErr(err),
        });
      }
    }
  });

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      writeNotFound(res);
      return;
    }

    const pathname = parsePathname(req.url);
    if (!pathname) {
      writeNotFound(res);
      return;
    }

    if (pathname === '/healthz') {
      try {
        const body = JSON.stringify(getHealth());
        res.statusCode = 200;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(req.method === 'HEAD' ? undefined : body);
      } catch (err) {
        logger?.error('server', 'Failed to build /healthz response', { error: formatErr(err) });
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json; charset=utf-8');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ ok: false }));
      }
      return;
    }

    if (pathname === '/overlay/cohost-manifest.js') {
      const cohostDir = path.resolve(resolvedOverlayDir, 'cohost');
      let files: string[] = [];
      try {
        const entries = await fs.readdir(cohostDir);
        files = entries.filter((name) => SAFE_COHOST_ART_FILENAME.test(name)).sort();
      } catch {
        files = [];
      }
      const scriptBody = `window.VaultOverlayCohostFiles = ${JSON.stringify(files)};\n`;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(req.method === 'HEAD' ? undefined : scriptBody);
      return;
    }

    if (pathname.startsWith('/overlay/cohost-art/')) {
      const filename = pathname.slice('/overlay/cohost-art/'.length);
      if (!SAFE_COHOST_ART_FILENAME.test(filename)) {
        writeNotFound(res);
        return;
      }
      const ext = path.extname(filename).toLowerCase();
      const contentType = IMAGE_CONTENT_TYPES[ext];
      if (!contentType) {
        writeNotFound(res);
        return;
      }
      const cohostDir = path.resolve(resolvedOverlayDir, 'cohost');
      const filePath = path.resolve(cohostDir, filename);
      if (!filePath.startsWith(cohostDir + path.sep)) {
        writeNotFound(res);
        return;
      }
      try {
        const content = await fs.readFile(filePath);
        res.statusCode = 200;
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(req.method === 'HEAD' ? undefined : content);
      } catch {
        writeNotFound(res);
      }
      return;
    }

    if (pathname.startsWith('/overlay/cohost/')) {
      const filename = pathname.slice('/overlay/cohost/'.length);
      const match = SAFE_COHOST_WAV_FILENAME.exec(filename);
      if (!match || !getCohostAudioClip) {
        writeNotFound(res);
        return;
      }
      const wav = getCohostAudioClip(match[1]);
      if (!wav) {
        writeNotFound(res);
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', 'audio/wav');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(req.method === 'HEAD' ? undefined : wav);
      return;
    }

    if (pathname.startsWith('/overlay/avatar/')) {
      const filename = pathname.slice('/overlay/avatar/'.length);
      const match = SAFE_AVATAR_FILENAME.exec(filename);
      if (!match || !getAvatarClip) {
        writeNotFound(res);
        return;
      }
      const avatar = getAvatarClip(match[1]);
      if (!avatar) {
        writeNotFound(res);
        return;
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', avatar.contentType);
      res.setHeader('Cache-Control', 'public, max-age=600');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(req.method === 'HEAD' ? undefined : avatar.bytes);
      return;
    }

    if (pathname === '/overlay/audio-manifest.js') {
      const audioDir = path.resolve(resolvedOverlayDir, 'audio');
      let files: string[] = [];
      try {
        const entries = await fs.readdir(audioDir);
        files = entries.filter((name) => SAFE_AUDIO_FILENAME.test(name)).sort();
      } catch {
        files = [];
      }
      const scriptBody = `window.VaultOverlayAudioFiles = ${JSON.stringify(files)};\n`;
      res.statusCode = 200;
      res.setHeader('Content-Type', 'application/javascript; charset=utf-8');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(req.method === 'HEAD' ? undefined : scriptBody);
      return;
    }

    if (pathname.startsWith('/overlay/audio/')) {
      const filename = pathname.slice('/overlay/audio/'.length);
      if (!SAFE_AUDIO_FILENAME.test(filename)) {
        writeNotFound(res);
        return;
      }
      const ext = path.extname(filename).toLowerCase();
      const contentType = AUDIO_CONTENT_TYPES[ext];
      if (!contentType) {
        writeNotFound(res);
        return;
      }
      const audioDir = path.resolve(resolvedOverlayDir, 'audio');
      const filePath = path.resolve(audioDir, filename);
      if (!filePath.startsWith(audioDir + path.sep)) {
        writeNotFound(res);
        return;
      }
      try {
        const content = await fs.readFile(filePath);
        res.statusCode = 200;
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        res.end(req.method === 'HEAD' ? undefined : content);
      } catch {
        writeNotFound(res);
      }
      return;
    }

    const asset = OVERLAY_ASSETS.get(pathname);
    if (!asset) {
      writeNotFound(res);
      return;
    }

    const filePath = path.resolve(resolvedOverlayDir, asset.file);
    try {
      const content = await fs.readFile(filePath);
      res.statusCode = 200;
      res.setHeader('Content-Type', asset.contentType);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch (err) {
      logger?.error('server', 'Failed to read overlay asset', {
        file: asset.file,
        error: formatErr(err),
      });
      writeNotFound(res);
    }
  };

  const dispatchRequest = (req: IncomingMessage, res: ServerResponse): void => {
    void handleRequest(req, res).catch((err) => {
      logger?.error('server', 'Unhandled HTTP request error', { error: formatErr(err) });
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Internal Server Error');
      }
    });
  };

  const dispatchUpgrade = (req: IncomingMessage, socket: Duplex, head: Buffer): void => {
    const pathname = parsePathname(req.url);
    if (pathname !== '/ws/overlay') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  };

  const httpServer = http.createServer(dispatchRequest);
  httpServer.on('upgrade', dispatchUpgrade);

  const httpsServer = tls
    ? https.createServer({ cert: tls.cert, key: tls.key }, dispatchRequest)
    : null;
  httpsServer?.on('upgrade', dispatchUpgrade);

  const getClientCount = (): number => {
    let count = 0;
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        count += 1;
      }
    }
    return count;
  };

  const listenServer = (
    srv: http.Server | https.Server,
    listenPort: number,
    label: string,
  ): Promise<{ host: string; port: number }> =>
    new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        srv.off('error', onError);
        reject(err);
      };

      srv.once('error', onError);
      srv.listen(listenPort, LOOPBACK_HOST, () => {
        srv.off('error', onError);
        const addr = srv.address();
        if (!addr || typeof addr === 'string') {
          reject(new Error(`Overlay ${label} server failed to obtain TCP address`));
          return;
        }
        resolve({ host: addr.address, port: addr.port });
      });
    });

  const start = async (): Promise<{ host: string; port: number; httpsPort?: number }> => {
    if (started && boundAddress) {
      return boundAddress;
    }

    if (!listenerAttached) {
      engine.on('overlay_event', onOverlayEvent);
      listenerAttached = true;
    }

    try {
      const httpBound = await listenServer(httpServer, port, 'HTTP');
      let httpsPort: number | undefined;

      if (httpsServer && tls) {
        const httpsBound = await listenServer(httpsServer, tls.port, 'HTTPS');
        httpsPort = httpsBound.port;
      }

      started = true;
      boundAddress =
        httpsPort !== undefined
          ? { host: httpBound.host, port: httpBound.port, httpsPort }
          : { host: httpBound.host, port: httpBound.port };
      logger?.info('server', 'Local loopback overlay server listening', boundAddress);
      return boundAddress;
    } catch (err) {
      if (listenerAttached) {
        engine.off('overlay_event', onOverlayEvent);
        listenerAttached = false;
      }
      if (httpServer.listening) {
        httpServer.closeAllConnections?.();
        await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      }
      if (httpsServer?.listening) {
        httpsServer.closeAllConnections?.();
        await new Promise<void>((resolve) => httpsServer.close(() => resolve()));
      }
      throw err;
    }
  };

  const stop = async (): Promise<void> => {
    if (stopped) {
      return;
    }
    stopped = true;

    if (listenerAttached) {
      engine.off('overlay_event', onOverlayEvent);
      listenerAttached = false;
    }

    if (wss.clients.size > 0) {
      const terminateTimer = setTimeout(() => {
        for (const client of wss.clients) {
          try {
            client.terminate();
          } catch {
            // Ignore
          }
        }
      }, 250);
      terminateTimer.unref?.();

      for (const client of wss.clients) {
        try {
          client.close(1001, 'Server shutting down');
        } catch {
          try {
            client.terminate();
          } catch {
            // Ignore
          }
        }
      }

      await new Promise<void>((resolve) => {
        wss.close(() => {
          clearTimeout(terminateTimer);
          resolve();
        });
      });
    } else {
      await new Promise<void>((resolve) => {
        wss.close(() => resolve());
      });
    }

    if (started || httpServer.listening) {
      httpServer.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve());
      });
    }

    if (httpsServer && httpsServer.listening) {
      httpsServer.closeAllConnections?.();
      await new Promise<void>((resolve) => {
        httpsServer.close(() => resolve());
      });
    }

    started = false;
    boundAddress = null;
    logger?.info('server', 'Local loopback overlay server stopped');
  };

  return { start, stop, getClientCount };
}
