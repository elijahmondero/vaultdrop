import { useCallback, useEffect, useState } from 'react';
import type { GiftEvent, RunMode, VaultRun } from '@vaultdrop/shared';
import { dateInputToNzIso } from '../lib/accountingView';
import { fetchGiftAuditLog, fetchRecentVaultRuns } from '../lib/supabase';

const PAGE_SIZE = 25;

type PhaseFilter = 'all' | 'active' | 'overtime';
type ModeFilter = 'all' | 'real' | 'beta';

export function AuditLogTab() {
  const [handleInput, setHandleInput] = useState('');
  const [debouncedHandle, setDebouncedHandle] = useState('');
  const [vaultRunId, setVaultRunId] = useState<string>('all');
  const [phase, setPhase] = useState<PhaseFilter>('all');
  const [runModeFilter, setRunModeFilter] = useState<ModeFilter>('all');
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [includeSimulated, setIncludeSimulated] = useState(false);
  const [page, setPage] = useState(1);

  const [runs, setRuns] = useState<VaultRun[]>([]);
  const [rows, setRows] = useState<Array<GiftEvent & { vaultCode?: string; runMode?: RunMode }>>([]);
  const [totalCount, setTotalCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Debounce @handle search so typing stays smooth without flooding Supabase
  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedHandle(handleInput.trim());
      setPage(1);
    }, 250);
    return () => clearTimeout(timer);
  }, [handleInput]);

  useEffect(() => {
    let cancelled = false;
    fetchRecentVaultRuns({ includeSimulated, limit: 50 })
      .then((loadedRuns) => {
        if (cancelled) return;
        setRuns(loadedRuns);
        if (
          vaultRunId !== 'all' &&
          !loadedRuns.some((r) => r.id === vaultRunId)
        ) {
          setVaultRunId('all');
        }
      })
      .catch(() => {
        // Non-fatal: table fetch below surfaces query errors
      });
    return () => {
      cancelled = true;
    };
  }, [includeSimulated, vaultRunId]);

  const loadAuditLog = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const startIso = startDate
        ? dateInputToNzIso(startDate, 'start')
        : undefined;
      const endIso = endDate ? dateInputToNzIso(endDate, 'end') : undefined;

      const res = await fetchGiftAuditLog({
        handleSearch: debouncedHandle || undefined,
        vaultRunId: vaultRunId === 'all' ? undefined : vaultRunId,
        phase,
        runModeFilter,
        includeSimulated,
        startIso,
        endIso,
        page,
        pageSize: PAGE_SIZE,
      });

      setRows(res.rows);
      setTotalCount(res.totalCount);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load gift audit log.',
      );
    } finally {
      setLoading(false);
    }
  }, [
    debouncedHandle,
    vaultRunId,
    phase,
    runModeFilter,
    includeSimulated,
    startDate,
    endDate,
    page,
  ]);

  useEffect(() => {
    void loadAuditLog();
  }, [loadAuditLog]);

  const totalPages = Math.max(1, Math.ceil(totalCount / PAGE_SIZE));
  const rangeStart = totalCount === 0 ? 0 : (page - 1) * PAGE_SIZE + 1;
  const rangeEnd = Math.min(totalCount, page * PAGE_SIZE);

  const handleClearFilters = () => {
    setHandleInput('');
    setDebouncedHandle('');
    setVaultRunId('all');
    setPhase('all');
    setRunModeFilter('all');
    setStartDate('');
    setEndDate('');
    setIncludeSimulated(false);
    setPage(1);
  };

  return (
    <div className="space-y-4">
      {/* Filter Bar */}
      <section className="rounded-xl border border-[#252a38] bg-[#13161f] p-4 space-y-3">
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
          <label className="block lg:col-span-2">
            <span className="block text-xs text-[#9aa3b5] mb-1">
              Search @Handle
            </span>
            <input
              type="text"
              value={handleInput}
              onChange={(e) => setHandleInput(e.target.value)}
              placeholder="@KiwiRaider"
              className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] placeholder-[#6c7589] focus:border-blue-500 focus:outline-none"
            />
          </label>

          <label className="block">
            <span className="block text-xs text-[#9aa3b5] mb-1">
              Vault Run
            </span>
            <select
              value={vaultRunId}
              onChange={(e) => {
                setVaultRunId(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
            >
              <option value="all">All Vault Runs</option>
              {runs.map((run) => (
                <option key={run.id} value={run.id}>
                  {run.vaultCode} — {run.tierSnapshot.name}
                  {run.isSimulated ? ' [SIM]' : ''}
                </option>
              ))}
            </select>
          </label>

          <label className="block">
            <span className="block text-xs text-[#9aa3b5] mb-1">Phase</span>
            <select
              value={phase}
              onChange={(e) => {
                setPhase(e.target.value as PhaseFilter);
                setPage(1);
              }}
              className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
            >
              <option value="all">All Phases</option>
              <option value="active">Active</option>
              <option value="overtime">Overtime</option>
            </select>
          </label>

          <label className="block">
            <span className="block text-xs text-[#9aa3b5] mb-1">
              Start Date (NZT)
            </span>
            <input
              type="date"
              value={startDate}
              onChange={(e) => {
                setStartDate(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-2.5 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
            />
          </label>

          <label className="block">
            <span className="block text-xs text-[#9aa3b5] mb-1">
              End Date (NZT)
            </span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => {
                setEndDate(e.target.value);
                setPage(1);
              }}
              className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-2.5 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
            />
          </label>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#252a38] pt-3">
          <div className="flex flex-wrap items-center gap-3">
            <div className="inline-flex items-center gap-1">
              {(['all', 'real', 'beta'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setRunModeFilter(m);
                    setPage(1);
                  }}
                  className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                    runModeFilter === m
                      ? m === 'beta'
                        ? 'border-sky-500 bg-sky-600/25 text-sky-200'
                        : 'border-emerald-500/60 bg-emerald-600/20 text-emerald-200'
                      : 'border-[#252a38] bg-[#10131b] text-[#9aa3b5] hover:border-[#363e52]'
                  }`}
                >
                  {m === 'all' ? 'All Live' : m === 'real' ? 'Real Only' : 'Beta Only'}
                </button>
              ))}
            </div>
            <label className="inline-flex items-center gap-2 text-xs text-[#f3f5f9] cursor-pointer">
              <input
                type="checkbox"
                checked={includeSimulated}
                onChange={(e) => {
                  setIncludeSimulated(e.target.checked);
                  setPage(1);
                }}
                className="h-4 w-4 rounded border-[#252a38] bg-[#10131b] accent-violet-500"
              />
              <span>
                Include <span className="font-bold text-violet-300">[SIM]</span>{' '}
                simulated events
              </span>
              <span className="text-[11px] text-[#6c7589]">
                (default OFF — never counted in IRD totals)
              </span>
            </label>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleClearFilters}
              className="rounded-lg border border-[#252a38] bg-[#10131b] hover:border-[#363e52] px-3 py-1.5 text-xs font-semibold text-[#9aa3b5] hover:text-[#f3f5f9] cursor-pointer"
            >
              Clear Filters
            </button>
            <button
              type="button"
              disabled={loading}
              onClick={() => void loadAuditLog()}
              className="rounded-lg border border-[#252a38] bg-[#191d28] hover:border-[#363e52] px-3 py-1.5 text-xs font-semibold text-[#f3f5f9] disabled:opacity-50 cursor-pointer"
            >
              {loading ? 'Loading…' : 'Reload'}
            </button>
          </div>
        </div>
      </section>

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200"
        >
          {error}
        </div>
      )}

      {/* Read-only Paginated Ledger Table */}
      <section className="rounded-xl border border-[#252a38] bg-[#13161f] overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#9aa3b5]">
            Loading gift audit ledger…
          </div>
        ) : rows.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#6c7589]">
            No gift events match the selected filters.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#252a38] bg-[#10131b] text-[11px] font-semibold uppercase tracking-wider text-[#6c7589]">
                  <th className="py-3 px-4">Timestamp</th>
                  <th className="py-3 px-3">Vault Code</th>
                  <th className="py-3 px-3">@Handle</th>
                  <th className="py-3 px-3">Gift Name</th>
                  <th className="py-3 px-3 text-right">Coins</th>
                  <th className="py-3 px-3">Phase</th>
                  <th className="py-3 px-3">Source</th>
                  <th className="py-3 px-4 text-right">FX Snapshot</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#252a38] text-xs">
                {rows.map((row) => (
                  <tr
                    key={row.id}
                    className="hover:bg-[#191d28]/50 transition-colors"
                  >
                    <td
                      className="py-2.5 px-4 text-[#9aa3b5] tabular-nums whitespace-nowrap"
                      title={row.occurredAt}
                    >
                      {new Date(row.occurredAt).toLocaleString('en-NZ')}
                    </td>

                    <td className="py-2.5 px-3 font-mono text-[#9aa3b5] whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span>{row.vaultCode ?? row.vaultRunId.slice(0, 8)}</span>
                        {(row.runMode === 'beta' || row.vaultCode?.startsWith('BETA-')) && (
                          <span className="rounded border border-sky-500/50 bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-bold text-sky-200">
                            BETA
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="py-2.5 px-3 font-semibold text-[#f3f5f9] whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <span>{row.handle}</span>
                        {row.isSimulated && (
                          <span className="rounded border border-violet-500/50 bg-violet-500/20 px-1.5 py-0.5 text-[10px] font-bold text-violet-200">
                            [SIM]
                          </span>
                        )}
                      </div>
                    </td>

                    <td className="py-2.5 px-3 text-[#f3f5f9] whitespace-nowrap">
                      {row.giftName}{' '}
                      <span className="text-[#9aa3b5] tabular-nums">
                        × {row.deltaCount}
                      </span>
                    </td>

                    <td className="py-2.5 px-3 text-right font-bold text-[#f3f5f9] tabular-nums whitespace-nowrap">
                      {row.totalCoins.toLocaleString('en-US')}
                    </td>

                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold uppercase ${
                          row.phase === 'overtime'
                            ? 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                            : 'border-blue-500/40 bg-blue-500/15 text-blue-300'
                        }`}
                      >
                        {row.phase}
                      </span>
                    </td>

                    <td className="py-2.5 px-3 font-mono text-[11px] text-[#9aa3b5] whitespace-nowrap">
                      {row.source}
                    </td>

                    <td className="py-2.5 px-4 text-right text-[#9aa3b5] tabular-nums whitespace-nowrap">
                      {row.fxNzdPerUsdSnapshot.toFixed(4)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {/* Pagination Footer */}
        <div className="border-t border-[#252a38] bg-[#10131b] px-4 py-3 flex flex-wrap items-center justify-between gap-3 text-xs">
          <span className="text-[#9aa3b5] tabular-nums">
            Showing <strong className="text-[#f3f5f9]">{rangeStart}</strong>–
            <strong className="text-[#f3f5f9]">{rangeEnd}</strong> of{' '}
            <strong className="text-[#f3f5f9]">
              {totalCount.toLocaleString('en-US')}
            </strong>{' '}
            gift events
          </span>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={page <= 1 || loading}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="rounded-lg border border-[#252a38] bg-[#191d28] hover:border-[#363e52] px-3 py-1.5 text-xs font-semibold text-[#f3f5f9] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              Previous
            </button>
            <span className="text-[#9aa3b5] tabular-nums px-1">
              Page <strong className="text-[#f3f5f9]">{page}</strong> of{' '}
              {totalPages}
            </span>
            <button
              type="button"
              disabled={page >= totalPages || loading}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              className="rounded-lg border border-[#252a38] bg-[#191d28] hover:border-[#363e52] px-3 py-1.5 text-xs font-semibold text-[#f3f5f9] disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
            >
              Next
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}
