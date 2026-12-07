import { useEffect, useState } from 'react';
import type { AdminSettings, EngineHeartbeat } from '@vaultdrop/shared';
import { classifyHeartbeat, formatUptime } from '../lib/adminLogic';

interface HealthStripProps {
  heartbeat: EngineHeartbeat | null;
  settings?: AdminSettings | null;
  lastPolledAtMs: number | null;
}

const ADAPTER_BADGE_STYLES: Record<
  EngineHeartbeat['tiktokStatus'],
  { label: string; className: string }
> = {
  connected: {
    label: 'Connected',
    className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  },
  connecting: {
    label: 'Connecting',
    className: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  reconnecting: {
    label: 'Reconnecting',
    className: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  simulator: {
    label: 'Simulator [SIM]',
    className: 'border-violet-500/40 bg-violet-500/15 text-violet-300',
  },
  disconnected: {
    label: 'Disconnected',
    className: 'border-red-500/40 bg-red-500/15 text-red-300',
  },
};

export function HealthStrip({ heartbeat, settings, lastPolledAtMs }: HealthStripProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => clearInterval(id);
  }, []);

  const health = classifyHeartbeat(heartbeat, nowMs);

  const trafficPill =
    health.status === 'online'
      ? {
          label: 'Online',
          dot: 'bg-emerald-400',
          box: 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300',
        }
      : health.status === 'degraded'
        ? {
            label: 'Degraded',
            dot: 'bg-amber-400',
            box: 'border-amber-500/40 bg-amber-500/10 text-amber-300',
          }
        : {
            label: 'Offline',
            dot: 'bg-red-400',
            box: 'border-red-500/40 bg-red-500/15 text-red-300',
          };

  const outboxCount = heartbeat?.unsyncedOutboxCount ?? 0;
  const outboxClass =
    outboxCount > 10
      ? 'border-red-500/40 bg-red-500/15 text-red-300'
      : outboxCount > 0
        ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
        : 'border-[#252a38] bg-[#10131b] text-[#9aa3b5]';

  const adapterBadge = heartbeat
    ? ADAPTER_BADGE_STYLES[heartbeat.tiktokStatus]
    : null;

  const envModeBadge =
    heartbeat?.adapterMode === 'simulator'
      ? {
          label: '🧪 SANDBOX [SIM]',
          className: 'border-violet-500/50 bg-violet-500/20 text-violet-200',
        }
      : settings?.runMode === 'beta'
        ? {
            label: '🚧 PROD BETA',
            className: 'border-sky-500/50 bg-sky-500/20 text-sky-200',
          }
        : {
            label: '🚀 LIVE REAL',
            className: 'border-emerald-500/50 bg-emerald-500/20 text-emerald-200',
          };

  return (
    <div className="space-y-2.5">
      {health.status === 'offline' && health.bannerText && (
        <div
          role="alert"
          className="w-full rounded-xl border border-red-500/60 bg-red-950/70 px-4 py-3 text-sm font-semibold text-red-200 flex flex-wrap items-center justify-between gap-2 shadow-lg"
        >
          <div className="flex items-center gap-2.5">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-red-400 animate-pulse" />
            <span>{health.bannerText}</span>
          </div>
          <span className="text-xs font-normal text-red-300/90 tabular-nums">
            {health.ageSec !== null
              ? `Last heartbeat ${health.ageSec}s ago`
              : 'No heartbeat record found in Supabase'}
          </span>
        </div>
      )}

      {health.status === 'degraded' && health.bannerText && (
        <div className="w-full rounded-xl border border-amber-500/50 bg-amber-950/50 px-4 py-2 text-xs font-medium text-amber-200 flex items-center justify-between gap-2">
          <span>⚠ {health.bannerText}</span>
          <span className="tabular-nums text-amber-300">
            Last heartbeat {health.ageSec}s ago (&gt;45s triggers Offline)
          </span>
        </div>
      )}

      <div className="rounded-xl border border-[#252a38] bg-[#13161f] px-4 py-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2.5">
          <span
            className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-semibold ${trafficPill.box}`}
          >
            <span className={`h-2 w-2 rounded-full ${trafficPill.dot}`} />
            Engine: {trafficPill.label}
          </span>

          <span
            className={`inline-flex items-center rounded-full border px-2.5 py-1 text-[11px] font-bold tracking-wide ${envModeBadge.className}`}
          >
            {envModeBadge.label}
          </span>

          <span className="rounded-lg border border-[#252a38] bg-[#10131b] px-2.5 py-1 text-xs text-[#9aa3b5] tabular-nums">
            Heartbeat:{' '}
            <strong className="text-[#f3f5f9]">
              {health.ageSec !== null ? `${health.ageSec}s ago` : 'Never'}
            </strong>
          </span>

          {adapterBadge && heartbeat ? (
            <span
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-xs font-medium ${adapterBadge.className}`}
            >
              <span>TikTok: {adapterBadge.label}</span>
              <span className="opacity-75">({heartbeat.adapterMode})</span>
              {heartbeat.tiktokUsername && (
                <span className="font-mono text-[11px] opacity-90">
                  {heartbeat.tiktokUsername}
                </span>
              )}
            </span>
          ) : (
            <span className="rounded-lg border border-[#252a38] bg-[#10131b] px-2.5 py-1 text-xs text-[#6c7589]">
              TikTok: Unknown
            </span>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
          <span className={`rounded-lg border px-2.5 py-1 font-medium ${outboxClass}`}>
            Outbox Pending: <strong>{outboxCount}</strong>
          </span>

          <span className="rounded-lg border border-[#252a38] bg-[#10131b] px-2.5 py-1 text-[#9aa3b5]">
            Events/min:{' '}
            <strong className="text-[#f3f5f9]">
              {heartbeat?.eventsLastMin ?? 0}
            </strong>
          </span>

          <span
            className={`rounded-lg border px-2.5 py-1 ${
              (heartbeat?.reconnectCount ?? 0) > 0
                ? 'border-amber-500/40 bg-amber-500/10 text-amber-300'
                : 'border-[#252a38] bg-[#10131b] text-[#9aa3b5]'
            }`}
          >
            Reconnects:{' '}
            <strong className="text-[#f3f5f9]">
              {heartbeat?.reconnectCount ?? 0}
            </strong>
          </span>

          {heartbeat && (
            <span className="rounded-lg border border-[#252a38] bg-[#10131b] px-2.5 py-1 text-[#9aa3b5]">
              Uptime:{' '}
              <strong className="text-[#f3f5f9]">
                {formatUptime(heartbeat.localUptimeSec)}
              </strong>
            </span>
          )}

          {lastPolledAtMs && (
            <span className="text-[11px] text-[#6c7589] pl-1">
              Synced {new Date(lastPolledAtMs).toLocaleTimeString()}
            </span>
          )}
        </div>
      </div>
    </div>
  );
}
