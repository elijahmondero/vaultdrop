import fs from 'node:fs/promises';
import http, { type IncomingMessage, type ServerResponse } from 'node:http';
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

export interface LocalOverlayServerOptions {
  engine: VaultEngine;
  getHealth: () => HealthPayload;
  overlayDir: string;
  host?: '127.0.0.1';
  port: number;
  logger?: JsonlLogger;
  getCohostAudioClip?: (clipId: string) => Buffer | null;
}

export interface LocalOverlayServer {
  start(): Promise<{ host: string; port: number }>;
  stop(): Promise<void>;
  getClientCount(): number;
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

  const { engine, getHealth, port, logger, getCohostAudioClip } = options;
  const resolvedOverlayDir = path.resolve(options.overlayDir);

  let started = false;
  let stopped = false;
  let boundAddress: { host: string; port: number } | null = null;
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

  const httpServer = http.createServer((req, res) => {
    void handleRequest(req, res).catch((err) => {
      logger?.error('server', 'Unhandled HTTP request error', { error: formatErr(err) });
      if (!res.headersSent) {
        res.statusCode = 500;
        res.end('Internal Server Error');
      }
    });
  });

  httpServer.on('upgrade', (req, socket, head) => {
    const pathname = parsePathname(req.url);
    if (pathname !== '/ws/overlay') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit('connection', ws, req);
    });
  });

  const getClientCount = (): number => {
    let count = 0;
    for (const client of wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        count += 1;
      }
    }
    return count;
  };

  const start = async (): Promise<{ host: string; port: number }> => {
    if (started && boundAddress) {
      return boundAddress;
    }

    if (!listenerAttached) {
      engine.on('overlay_event', onOverlayEvent);
      listenerAttached = true;
    }

    return new Promise((resolve, reject) => {
      const onError = (err: Error) => {
        httpServer.off('error', onError);
        if (listenerAttached) {
          engine.off('overlay_event', onOverlayEvent);
          listenerAttached = false;
        }
        reject(err);
      };

      httpServer.once('error', onError);
      httpServer.listen(port, LOOPBACK_HOST, () => {
        httpServer.off('error', onError);
        const addr = httpServer.address();
        if (!addr || typeof addr === 'string') {
          if (listenerAttached) {
            engine.off('overlay_event', onOverlayEvent);
            listenerAttached = false;
          }
          reject(new Error('Overlay HTTP server failed to obtain TCP address'));
          return;
        }
        started = true;
        boundAddress = { host: addr.address, port: addr.port };
        logger?.info('server', 'Local loopback overlay server listening', boundAddress);
        resolve(boundAddress);
      });
    });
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

    started = false;
    boundAddress = null;
    logger?.info('server', 'Local loopback overlay server stopped');
  };

  return { start, stop, getClientCount };
}
