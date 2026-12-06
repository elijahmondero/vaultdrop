import fs from 'node:fs';
import path from 'node:path';

export type LogSeverity = 'info' | 'warn' | 'error';

export type LogCategory = 'tiktok' | 'supabase' | 'game' | 'accounting' | 'server' | 'system';

export interface JsonlLoggerOptions {
  logDir: string;
  now?: () => Date;
  alsoConsole?: boolean;
}

export interface JsonlLogRecord {
  ts: string;
  severity: LogSeverity;
  category: LogCategory;
  message: string;
  context?: Record<string, unknown>;
}

function jsonReplacer(_key: string, value: unknown): unknown {
  if (value instanceof Error) {
    return {
      name: value.name,
      message: value.message,
      ...(value.stack ? { stack: value.stack } : {}),
    };
  }
  if (typeof value === 'bigint') {
    return value.toString();
  }
  return value;
}

/**
 * Append-only structured JSONL logger with lazy directory creation and
 * daily UTC filename rotation (`vaultdrop-YYYY-MM-DD.jsonl`).
 */
export class JsonlLogger {
  private readonly logDir: string;
  private readonly now: () => Date;
  private readonly alsoConsole: boolean;
  private dirCreated = false;

  constructor(options: JsonlLoggerOptions) {
    this.logDir = options.logDir;
    this.now = options.now ?? (() => new Date());
    this.alsoConsole = options.alsoConsole ?? false;
  }

  /**
   * Append an informational log entry.
   */
  info(category: LogCategory, message: string, context?: Record<string, unknown>): void {
    this.write('info', category, message, context);
  }

  /**
   * Append a warning log entry.
   */
  warn(category: LogCategory, message: string, context?: Record<string, unknown>): void {
    this.write('warn', category, message, context);
  }

  /**
   * Append an error log entry.
   */
  error(category: LogCategory, message: string, context?: Record<string, unknown>): void {
    this.write('error', category, message, context);
  }

  private ensureDir(): void {
    if (!this.dirCreated) {
      fs.mkdirSync(this.logDir, { recursive: true });
      this.dirCreated = true;
    }
  }

  private write(
    severity: LogSeverity,
    category: LogCategory,
    message: string,
    context?: Record<string, unknown>,
  ): void {
    const ts = this.now().toISOString();
    const datePart = ts.slice(0, 10);
    const filePath = path.join(this.logDir, `vaultdrop-${datePart}.jsonl`);

    const record: JsonlLogRecord = {
      ts,
      severity,
      category,
      message,
      ...(context !== undefined ? { context } : {}),
    };

    const line = `${JSON.stringify(record, jsonReplacer)}\n`;
    this.ensureDir();
    try {
      fs.appendFileSync(filePath, line, 'utf8');
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') {
        fs.mkdirSync(this.logDir, { recursive: true });
        fs.appendFileSync(filePath, line, 'utf8');
      } else {
        throw err;
      }
    }

    if (this.alsoConsole) {
      const prefix = `[${ts}] [${severity.toUpperCase()}] [${category}] ${message}`;
      const fn = severity === 'error' ? console.error : severity === 'warn' ? console.warn : console.info;
      if (context !== undefined) {
        fn(prefix, context);
      } else {
        fn(prefix);
      }
    }
  }
}
