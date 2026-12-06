import { afterEach, describe, expect, it } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { JsonlLogger } from '../logger.js';

describe('JsonlLogger', () => {
  const tempDirs: string[] = [];

  function makeTempDir(): string {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vaultdrop-logger-'));
    tempDirs.push(dir);
    return dir;
  }

  afterEach(() => {
    for (const dir of tempDirs.splice(0)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('creates logDir lazily on first write and appends valid JSONL entries to vaultdrop-YYYY-MM-DD.jsonl', () => {
    const rootDir = makeTempDir();
    const logDir = path.join(rootDir, 'nested', 'logs');
    const fixedDate = new Date('2026-12-06T14:22:33.456Z');

    const logger = new JsonlLogger({
      logDir,
      now: () => fixedDate,
      alsoConsole: false,
    });

    // Lazy creation: directory must not exist prior to first log entry
    expect(fs.existsSync(logDir)).toBe(false);

    logger.info('system', 'Engine started', { port: 4321 });
    logger.warn('tiktok', 'Stream reconnecting', { attempt: 1 });
    logger.error('supabase', 'Sync batch failed', { count: 4 });

    expect(fs.existsSync(logDir)).toBe(true);

    const logFile = path.join(logDir, 'vaultdrop-2026-12-06.jsonl');
    expect(fs.existsSync(logFile)).toBe(true);

    const lines = fs
      .readFileSync(logFile, 'utf8')
      .trim()
      .split('\n');
    expect(lines).toHaveLength(3);

    const parsed = lines.map((line) => JSON.parse(line));
    expect(parsed).toEqual([
      {
        ts: '2026-12-06T14:22:33.456Z',
        severity: 'info',
        category: 'system',
        message: 'Engine started',
        context: { port: 4321 },
      },
      {
        ts: '2026-12-06T14:22:33.456Z',
        severity: 'warn',
        category: 'tiktok',
        message: 'Stream reconnecting',
        context: { attempt: 1 },
      },
      {
        ts: '2026-12-06T14:22:33.456Z',
        severity: 'error',
        category: 'supabase',
        message: 'Sync batch failed',
        context: { count: 4 },
      },
    ]);
  });

  it('rotates output filename across UTC date boundaries using injectable now', () => {
    const logDir = makeTempDir();
    let current = new Date('2026-12-06T23:59:59.999Z');

    const logger = new JsonlLogger({
      logDir,
      now: () => current,
    });

    logger.info('game', 'Last event of Dec 6');

    current = new Date('2026-12-07T00:00:00.000Z');
    logger.info('game', 'First event of Dec 7');

    const dec6Path = path.join(logDir, 'vaultdrop-2026-12-06.jsonl');
    const dec7Path = path.join(logDir, 'vaultdrop-2026-12-07.jsonl');

    expect(fs.existsSync(dec6Path)).toBe(true);
    expect(fs.existsSync(dec7Path)).toBe(true);

    const dec6Line = JSON.parse(fs.readFileSync(dec6Path, 'utf8').trim());
    const dec7Line = JSON.parse(fs.readFileSync(dec7Path, 'utf8').trim());

    expect(dec6Line).toMatchObject({
      ts: '2026-12-06T23:59:59.999Z',
      severity: 'info',
      category: 'game',
      message: 'Last event of Dec 6',
    });
    expect(dec7Line).toMatchObject({
      ts: '2026-12-07T00:00:00.000Z',
      severity: 'info',
      category: 'game',
      message: 'First event of Dec 7',
    });
  });

  it('safely serializes Error instances inside context without throwing', () => {
    const logDir = makeTempDir();
    const logger = new JsonlLogger({
      logDir,
      now: () => new Date('2026-12-06T10:00:00.000Z'),
    });

    logger.error('server', 'Unexpected failure', { err: new Error('boom') });

    const logFile = path.join(logDir, 'vaultdrop-2026-12-06.jsonl');
    const entry = JSON.parse(fs.readFileSync(logFile, 'utf8').trim());
    expect(entry.context.err).toMatchObject({
      name: 'Error',
      message: 'boom',
    });
  });
});
