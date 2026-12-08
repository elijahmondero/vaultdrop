import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  DEFAULT_ADMIN_SETTINGS,
  type AdminSettings,
  type PayoutRole,
  type PayoutStatus,
  type VaultRun,
} from '@vaultdrop/shared';
import {
  buildTikTokProfileUrl,
  buildVerifyBroadcastPayload,
  buildWinnerShoutoutMessage,
  computeEstimatedSwapCost,
  validateNetworkBonusInput,
  validateVoidReason,
} from '../lib/adminLogic';
import {
  createNetworkBonusPayout,
  fetchRecentVaultRuns,
  fetchWinnerPayouts,
  markPayoutGifted,
  sendAdminCommand,
  verifyPayout,
  voidPayout,
  type WinnerPayoutWithRun,
} from '../lib/supabase';

interface FulfillmentTabProps {
  settings: AdminSettings | null;
  onCommandSent?: () => Promise<void>;
}

type FilterOption = PayoutStatus | 'all';
type ModeFilter = 'all' | 'real' | 'beta';

const MODE_FILTER_PILLS: ReadonlyArray<{ value: ModeFilter; label: string }> = [
  { value: 'all', label: 'All Live' },
  { value: 'real', label: 'Real Only' },
  { value: 'beta', label: 'Beta Only' },
];

const FILTER_PILLS: ReadonlyArray<{ value: FilterOption; label: string }> = [
  { value: 'pending', label: 'Pending' },
  { value: 'gifted', label: 'Gifted' },
  { value: 'verified', label: 'Verified' },
  { value: 'void', label: 'Void' },
  { value: 'all', label: 'All' },
];

const ROLE_BADGE: Record<PayoutRole, { label: string; className: string }> = {
  mvp: {
    label: 'MVP',
    className: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  final_blow: {
    label: 'Final Blow',
    className: 'border-blue-500/40 bg-blue-500/15 text-blue-300',
  },
  network_bonus: {
    label: 'Network Bonus',
    className: 'border-purple-500/40 bg-purple-500/15 text-purple-300',
  },
};

const STATUS_BADGE: Record<PayoutStatus, { label: string; className: string }> = {
  pending: {
    label: 'Pending',
    className: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  },
  gifted: {
    label: 'Gifted',
    className: 'border-blue-500/40 bg-blue-500/15 text-blue-300',
  },
  verified: {
    label: 'Verified',
    className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  },
  void: {
    label: 'Void',
    className: 'border-red-500/40 bg-red-500/15 text-red-300',
  },
};

export function FulfillmentTab({ settings, onCommandSent }: FulfillmentTabProps) {
  const [filter, setFilter] = useState<FilterOption>('pending');
  const [modeFilter, setModeFilter] = useState<ModeFilter>('all');
  const [payouts, setPayouts] = useState<WinnerPayoutWithRun[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [copiedPayoutId, setCopiedPayoutId] = useState<string | null>(null);

  const handleCopyWinnerMessage = async (payout: WinnerPayoutWithRun) => {
    const msg = buildWinnerShoutoutMessage({
      winnerHandle: payout.winnerHandle,
      role: payout.role,
      vaultCode: payout.vaultCode,
    });
    try {
      await navigator.clipboard.writeText(msg);
      setCopiedPayoutId(payout.id);
      setFeedback(`Copied friendly message for ${payout.winnerHandle} — paste in TikTok DM!`);
      window.setTimeout(() => {
        setCopiedPayoutId((prev) => (prev === payout.id ? null : prev));
      }, 2500);
    } catch {
      setError('Clipboard access failed — please copy manually from your browser.');
    }
  };

  // Add Network/Bonus Gift modal state
  const [showAddModal, setShowAddModal] = useState(false);
  const [recentRuns, setRecentRuns] = useState<VaultRun[]>([]);
  const [bonusRunId, setBonusRunId] = useState('');
  const [bonusHandle, setBonusHandle] = useState('');
  const [bonusGiftName, setBonusGiftName] = useState('');
  const [bonusCoins, setBonusCoins] = useState('99');
  const [bonusProofNote, setBonusProofNote] = useState('');
  const [modalError, setModalError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Mark Gifted modal state
  const [giftingPayout, setGiftingPayout] = useState<WinnerPayoutWithRun | null>(
    null,
  );
  const [actualUsdInput, setActualUsdInput] = useState('');
  const [actualNzdInput, setActualNzdInput] = useState('');
  const [giftProofNote, setGiftProofNote] = useState('');

  // Verify & Broadcast modal state
  const [verifyingPayout, setVerifyingPayout] =
    useState<WinnerPayoutWithRun | null>(null);
  const [broadcastToObs, setBroadcastToObs] = useState(true);

  // Void modal state
  const [voidingPayout, setVoidingPayout] = useState<WinnerPayoutWithRun | null>(
    null,
  );
  const [voidReason, setVoidReason] = useState('');

  const loadPayouts = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const rows = await fetchWinnerPayouts({
        status: filter,
        includeSimulated: false,
      });
      setPayouts(rows);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Failed to load winner payouts.',
      );
    } finally {
      setLoading(false);
    }
  }, [filter]);

  useEffect(() => {
    void loadPayouts();
  }, [loadPayouts]);

  const effectiveSettings = settings ?? DEFAULT_ADMIN_SETTINGS;
  const parsedBonusCoins = Number(bonusCoins);
  const previewSwap = computeEstimatedSwapCost(
    Number.isFinite(parsedBonusCoins) && parsedBonusCoins > 0
      ? parsedBonusCoins
      : 0,
    effectiveSettings,
  );

  const openAddBonusModal = async () => {
    setModalError(null);
    setBonusHandle('');
    setBonusGiftName('');
    setBonusCoins('99');
    setBonusProofNote('');
    setShowAddModal(true);
    try {
      const runs = await fetchRecentVaultRuns({
        includeSimulated: false,
        limit: 30,
      });
      setRecentRuns(runs);
      if (runs.length > 0) {
        setBonusRunId((prev) =>
          runs.some((r) => r.id === prev) ? prev : runs[0].id,
        );
      }
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Failed to load vault runs.',
      );
    }
  };

  const handleCreateBonus = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const coinsNum = Number(bonusCoins);
    const validation = validateNetworkBonusInput({
      vaultRunId: bonusRunId,
      winnerHandle: bonusHandle,
      prizeGiftName: bonusGiftName,
      prizeCoins: coinsNum,
    });
    if (!validation.ok) {
      setModalError(validation.error);
      return;
    }

    setSubmitting(true);
    setModalError(null);
    try {
      const est = computeEstimatedSwapCost(coinsNum, effectiveSettings);
      await createNetworkBonusPayout({
        vaultRunId: bonusRunId,
        winnerHandle: bonusHandle,
        prizeGiftName: bonusGiftName,
        prizeCoins: coinsNum,
        estSwapUsd: est.estSwapUsd,
        estSwapNzd: est.estSwapNzd,
        proofNote: bonusProofNote,
      });
      setShowAddModal(false);
      setFeedback(`Added Network/Bonus payout for ${bonusHandle.trim()}.`);
      await loadPayouts();
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Failed to create bonus payout.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const openMarkGiftedModal = (payout: WinnerPayoutWithRun) => {
    setModalError(null);
    setGiftingPayout(payout);
    setActualUsdInput(
      String(payout.actualSwapUsd ?? payout.estSwapUsd ?? ''),
    );
    setActualNzdInput(
      String(payout.actualSwapNzd ?? payout.estSwapNzd ?? ''),
    );
    setGiftProofNote(payout.proofNote ?? '');
  };

  const handleMarkGifted = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!giftingPayout) return;

    const usdTrimmed = actualUsdInput.trim();
    const nzdTrimmed = actualNzdInput.trim();
    const actualUsd = usdTrimmed === '' ? null : Number(usdTrimmed);
    const actualNzd = nzdTrimmed === '' ? null : Number(nzdTrimmed);

    if (actualUsd !== null && (!Number.isFinite(actualUsd) || actualUsd < 0)) {
      setModalError('Actual Swap USD must be a non-negative number.');
      return;
    }
    if (actualNzd !== null && (!Number.isFinite(actualNzd) || actualNzd < 0)) {
      setModalError('Actual Swap NZD must be a non-negative number.');
      return;
    }

    setSubmitting(true);
    setModalError(null);
    try {
      await markPayoutGifted({
        payoutId: giftingPayout.id,
        actualSwapUsd: actualUsd,
        actualSwapNzd: actualNzd,
        proofNote: giftProofNote,
        existingGiftedAt: giftingPayout.giftedAt,
      });
      const handle = giftingPayout.winnerHandle;
      setGiftingPayout(null);
      setFeedback(`Marked ${handle} payout as Gifted.`);
      await loadPayouts();
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Failed to mark payout gifted.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const openVerifyModal = (payout: WinnerPayoutWithRun) => {
    setModalError(null);
    setVerifyingPayout(payout);
    setBroadcastToObs(true);
  };

  const handleVerifyAndBroadcast = async () => {
    if (!verifyingPayout) return;

    setSubmitting(true);
    setModalError(null);
    try {
      await verifyPayout({
        payoutId: verifyingPayout.id,
        existingGiftedAt: verifyingPayout.giftedAt,
      });

      if (broadcastToObs) {
        const payload = buildVerifyBroadcastPayload(verifyingPayout);
        await sendAdminCommand('broadcast_verified_drop', payload);
        if (onCommandSent) {
          await onCommandSent();
        }
      }

      const handle = verifyingPayout.winnerHandle;
      setVerifyingPayout(null);
      setFeedback(
        broadcastToObs
          ? `Verified ${handle} and queued OBS Verified Drop broadcast.`
          : `Verified ${handle} payout (no OBS broadcast sent).`,
      );
      await loadPayouts();
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Failed to verify payout.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleBroadcastAgain = async (payout: WinnerPayoutWithRun) => {
    setError(null);
    try {
      const payload = buildVerifyBroadcastPayload(payout);
      await sendAdminCommand('broadcast_verified_drop', payload);
      if (onCommandSent) {
        await onCommandSent();
      }
      setFeedback(
        `Queued OBS Verified Drop broadcast for ${payload.handle}: ${payload.prize}.`,
      );
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : 'Failed to queue OBS verified drop broadcast.',
      );
    }
  };

  const openVoidModal = (payout: WinnerPayoutWithRun) => {
    setModalError(null);
    setVoidingPayout(payout);
    setVoidReason('');
  };

  const handleVoid = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!voidingPayout) return;

    const validation = validateVoidReason(voidReason);
    if (!validation.ok) {
      setModalError(validation.error);
      return;
    }

    setSubmitting(true);
    setModalError(null);
    try {
      await voidPayout({
        payoutId: voidingPayout.id,
        reason: validation.reason,
        existingProofNote: voidingPayout.proofNote,
      });
      const handle = voidingPayout.winnerHandle;
      setVoidingPayout(null);
      setFeedback(`Voided payout for ${handle}.`);
      await loadPayouts();
    } catch (err) {
      setModalError(
        err instanceof Error ? err.message : 'Failed to void payout.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  const visiblePayouts = payouts.filter((p) => {
    if (modeFilter === 'all') return true;
    const effectiveMode = p.runMode ?? (p.vaultCode?.startsWith('BETA-') ? 'beta' : 'real');
    return effectiveMode === modeFilter;
  });

  return (
    <div className="space-y-4">
      <div className="rounded-xl border border-[#252a38] bg-[#13161f] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          {FILTER_PILLS.map((pill) => {
            const active = filter === pill.value;
            return (
              <button
                key={pill.value}
                type="button"
                onClick={() => setFilter(pill.value)}
                className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'border-blue-500 bg-blue-600 text-white'
                    : 'border-[#252a38] bg-[#10131b] text-[#9aa3b5] hover:border-[#363e52] hover:text-[#f3f5f9]'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
          <span className="mx-1 h-4 w-px bg-[#252a38]" />
          {MODE_FILTER_PILLS.map((pill) => {
            const active = modeFilter === pill.value;
            return (
              <button
                key={pill.value}
                type="button"
                onClick={() => setModeFilter(pill.value)}
                className={`rounded-lg border px-2.5 py-1 text-[11px] font-semibold transition-colors cursor-pointer ${
                  active
                    ? pill.value === 'beta'
                      ? 'border-sky-500 bg-sky-600/25 text-sky-200'
                      : 'border-emerald-500/60 bg-emerald-600/20 text-emerald-200'
                    : 'border-[#252a38] bg-[#10131b] text-[#9aa3b5] hover:border-[#363e52]'
                }`}
              >
                {pill.label}
              </button>
            );
          })}
          <span className="ml-2 text-[11px] text-[#6c7589]">
            Simulated runs strictly excluded
          </span>
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadPayouts()}
            className="rounded-lg border border-[#252a38] bg-[#191d28] hover:border-[#363e52] px-3 py-1.5 text-xs font-semibold text-[#9aa3b5] hover:text-[#f3f5f9] cursor-pointer"
          >
            Reload Queue
          </button>
          <button
            type="button"
            onClick={() => void openAddBonusModal()}
            className="rounded-lg bg-blue-600 hover:bg-blue-500 px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer"
          >
            + Add Network/Bonus Gift
          </button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-xl border border-emerald-500/40 bg-emerald-500/10 px-4 py-2.5 text-xs text-emerald-200 flex items-center justify-between gap-2">
          <span>{feedback}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-3 text-xs text-red-200"
        >
          {error}
        </div>
      )}

      <div className="rounded-xl border border-[#252a38] bg-[#13161f] overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-xs text-[#9aa3b5]">
            Loading fulfillment queue…
          </div>
        ) : visiblePayouts.length === 0 ? (
          <div className="p-8 text-center text-xs text-[#6c7589]">
            No {filter === 'all' ? '' : `${filter} `}winner payouts found.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-[#252a38] bg-[#10131b] text-[11px] font-semibold uppercase tracking-wider text-[#6c7589]">
                  <th className="py-3 px-4">Winner</th>
                  <th className="py-3 px-3">Role</th>
                  <th className="py-3 px-3">Prize</th>
                  <th className="py-3 px-3">Vault</th>
                  <th className="py-3 px-3">Est. vs Actual NZD</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3">Proof Note</th>
                  <th className="py-3 px-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#252a38] text-xs">
                {visiblePayouts.map((payout) => {
                  const roleStyle = ROLE_BADGE[payout.role];
                  const statusStyle = STATUS_BADGE[payout.status];
                  const isBetaRun =
                    payout.runMode === 'beta' || Boolean(payout.vaultCode?.startsWith('BETA-'));

                  return (
                    <tr
                      key={payout.id}
                      className="hover:bg-[#191d28]/50 transition-colors"
                    >
                      <td className="py-3 px-4 font-semibold text-[#f3f5f9]">
                        <div>{payout.winnerHandle}</div>
                        <div className="text-[11px] font-normal text-[#6c7589] tabular-nums">
                          {new Date(payout.createdAt).toLocaleDateString()}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1">
                          {(() => {
                            const profileUrl = buildTikTokProfileUrl(payout.winnerHandle);
                            return profileUrl ? (
                              <a
                                href={profileUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="rounded border border-[#2c3345] bg-[#10131b] hover:border-blue-500/60 hover:text-blue-200 px-1.5 py-0.5 text-[10px] font-medium text-[#9aa3b5] transition-colors"
                              >
                                🔗 Profile
                              </a>
                            ) : null;
                          })()}
                          <button
                            type="button"
                            onClick={() => void handleCopyWinnerMessage(payout)}
                            className={`rounded border px-1.5 py-0.5 text-[10px] font-medium transition-colors cursor-pointer ${
                              copiedPayoutId === payout.id
                                ? 'border-emerald-500/50 bg-emerald-500/15 text-emerald-200'
                                : 'border-[#2c3345] bg-[#10131b] hover:border-purple-500/60 hover:text-purple-200 text-[#9aa3b5]'
                            }`}
                          >
                            {copiedPayoutId === payout.id ? '✓ Copied' : '📋 Copy DM'}
                          </button>
                        </div>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${roleStyle.className}`}
                        >
                          {roleStyle.label}
                        </span>
                      </td>

                      <td className="py-3 px-3">
                        <div className="font-medium text-[#f3f5f9]">
                          {payout.prizeGiftName}
                        </div>
                        <div className="text-[11px] text-[#9aa3b5] tabular-nums">
                          {payout.prizeCoins.toLocaleString('en-US')} coins
                        </div>
                      </td>

                      <td className="py-3 px-3 font-mono text-[#9aa3b5] whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          <span>{payout.vaultCode ?? payout.vaultRunId.slice(0, 8)}</span>
                          {isBetaRun && (
                            <span className="rounded border border-sky-500/50 bg-sky-500/20 px-1.5 py-0.5 text-[10px] font-bold text-sky-200">
                              BETA
                            </span>
                          )}
                        </div>
                      </td>

                      <td className="py-3 px-3 tabular-nums whitespace-nowrap">
                        <div className="text-[#9aa3b5]">
                          Est: NZ${payout.estSwapNzd.toFixed(2)}
                        </div>
                        <div className="text-[#f3f5f9] font-semibold">
                          {payout.actualSwapNzd != null
                            ? `Act: NZ$${payout.actualSwapNzd.toFixed(2)}`
                            : 'Act: —'}
                        </div>
                      </td>

                      <td className="py-3 px-3 whitespace-nowrap">
                        <span
                          className={`rounded-full border px-2 py-0.5 text-[11px] font-semibold ${statusStyle.className}`}
                        >
                          {statusStyle.label}
                        </span>
                      </td>

                      <td className="py-3 px-3 max-w-xs">
                        <div className="text-[#9aa3b5] break-words">
                          {payout.proofNote || '—'}
                        </div>
                      </td>

                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {(payout.status === 'pending' ||
                            payout.status === 'gifted') && (
                            <button
                              type="button"
                              onClick={() => openMarkGiftedModal(payout)}
                              className="rounded-md border border-blue-500/40 bg-blue-500/15 hover:bg-blue-500/25 px-2.5 py-1 text-[11px] font-semibold text-blue-200 cursor-pointer"
                            >
                              {payout.status === 'pending'
                                ? 'Mark Gifted'
                                : 'Edit Proof'}
                            </button>
                          )}

                          {(payout.status === 'pending' ||
                            payout.status === 'gifted') && (
                            <button
                              type="button"
                              onClick={() => openVerifyModal(payout)}
                              className="rounded-md border border-emerald-500/40 bg-emerald-500/15 hover:bg-emerald-500/25 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 cursor-pointer"
                            >
                              Verify & Broadcast
                            </button>
                          )}

                          {payout.status === 'verified' && (
                            <button
                              type="button"
                              onClick={() => void handleBroadcastAgain(payout)}
                              className="rounded-md border border-[#252a38] bg-[#191d28] hover:border-[#363e52] px-2.5 py-1 text-[11px] font-semibold text-[#9aa3b5] hover:text-[#f3f5f9] cursor-pointer"
                            >
                              Broadcast Drop
                            </button>
                          )}

                          {payout.status !== 'void' && (
                            <button
                              type="button"
                              onClick={() => openVoidModal(payout)}
                              className="rounded-md border border-red-500/40 bg-red-500/10 hover:bg-red-500/20 px-2.5 py-1 text-[11px] font-semibold text-red-200 cursor-pointer"
                            >
                              Void
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Add Network/Bonus Gift Modal */}
      {showAddModal && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#252a38] bg-[#13161f] p-6 space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-[#f3f5f9]">
              Add Network / Bonus Gift Payout
            </h3>

            {modalError && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-200">
                {modalError}
              </div>
            )}

            <form onSubmit={handleCreateBonus} className="space-y-3">
              <label className="block">
                <span className="block text-xs text-[#9aa3b5] mb-1">
                  Real Vault Run
                </span>
                <select
                  value={bonusRunId}
                  onChange={(e) => setBonusRunId(e.target.value)}
                  className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
                >
                  {recentRuns.length === 0 ? (
                    <option value="">No synced real vault runs found</option>
                  ) : (
                    recentRuns.map((run) => (
                      <option key={run.id} value={run.id}>
                        {run.vaultCode} — {run.tierSnapshot.name} ({run.status})
                      </option>
                    ))
                  )}
                </select>
              </label>

              <label className="block">
                <span className="block text-xs text-[#9aa3b5] mb-1">
                  Recipient @Handle
                </span>
                <input
                  type="text"
                  value={bonusHandle}
                  onChange={(e) => setBonusHandle(e.target.value)}
                  placeholder="@CoHostCreator"
                  className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
                />
              </label>

              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="block text-xs text-[#9aa3b5] mb-1">
                    Prize Gift Name
                  </span>
                  <input
                    type="text"
                    value={bonusGiftName}
                    onChange={(e) => setBonusGiftName(e.target.value)}
                    placeholder="Cap"
                    className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="block text-xs text-[#9aa3b5] mb-1">
                    Prize Coins
                  </span>
                  <input
                    type="number"
                    min={1}
                    step={1}
                    value={bonusCoins}
                    onChange={(e) => setBonusCoins(e.target.value)}
                    className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] tabular-nums focus:border-blue-500 focus:outline-none"
                  />
                </label>
              </div>

              <div className="rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-[11px] text-[#9aa3b5] tabular-nums">
                Est. Swap Cost: ${previewSwap.estSwapUsd.toFixed(2)} USD · NZ$
                {previewSwap.estSwapNzd.toFixed(2)} NZD
              </div>

              <label className="block">
                <span className="block text-xs text-[#9aa3b5] mb-1">
                  Proof / Context Note (optional)
                </span>
                <input
                  type="text"
                  value={bonusProofNote}
                  onChange={(e) => setBonusProofNote(e.target.value)}
                  placeholder="Co-host shoutout network drop"
                  className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowAddModal(false)}
                  className="rounded-lg border border-[#252a38] bg-[#191d28] px-4 py-2 text-xs font-semibold text-[#9aa3b5] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting || recentRuns.length === 0}
                  className="rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  {submitting ? 'Saving…' : 'Create Bonus Payout'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Mark Gifted Modal */}
      {giftingPayout && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#252a38] bg-[#13161f] p-6 space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-[#f3f5f9]">
              Mark Payout Gifted — {giftingPayout.winnerHandle}
            </h3>
            <p className="text-xs text-[#9aa3b5]">
              {giftingPayout.prizeGiftName} (
              {giftingPayout.prizeCoins.toLocaleString('en-US')} coins) · Est. NZ$
              {giftingPayout.estSwapNzd.toFixed(2)}
            </p>

            {modalError && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-200">
                {modalError}
              </div>
            )}

            <form onSubmit={handleMarkGifted} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <label className="block">
                  <span className="block text-xs text-[#9aa3b5] mb-1">
                    Actual Swap USD
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={actualUsdInput}
                    onChange={(e) => setActualUsdInput(e.target.value)}
                    className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] tabular-nums focus:border-blue-500 focus:outline-none"
                  />
                </label>

                <label className="block">
                  <span className="block text-xs text-[#9aa3b5] mb-1">
                    Actual Swap NZD
                  </span>
                  <input
                    type="number"
                    min={0}
                    step="0.01"
                    value={actualNzdInput}
                    onChange={(e) => setActualNzdInput(e.target.value)}
                    className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] tabular-nums focus:border-blue-500 focus:outline-none"
                  />
                </label>
              </div>

              <label className="block">
                <span className="block text-xs text-[#9aa3b5] mb-1">
                  Proof Note (IRD Expense Evidence)
                </span>
                <textarea
                  rows={2}
                  value={giftProofNote}
                  onChange={(e) => setGiftProofNote(e.target.value)}
                  placeholder="Sent Galaxy live on @creator stream at 21:14 NZT"
                  className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none"
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setGiftingPayout(null)}
                  className="rounded-lg border border-[#252a38] bg-[#191d28] px-4 py-2 text-xs font-semibold text-[#9aa3b5] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-blue-600 hover:bg-blue-500 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  {submitting ? 'Saving…' : 'Confirm Gifted'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Verify & Broadcast Modal */}
      {verifyingPayout && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#252a38] bg-[#13161f] p-6 space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-[#f3f5f9]">
              Verify Payout — {verifyingPayout.winnerHandle}
            </h3>

            {modalError && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-200">
                {modalError}
              </div>
            )}

            <div className="rounded-lg border border-[#252a38] bg-[#10131b] p-3 text-xs space-y-1">
              <div className="text-[#9aa3b5]">OBS Verified Drop Preview:</div>
              <div className="font-semibold text-emerald-300">
                {buildVerifyBroadcastPayload(verifyingPayout).handle} →{' '}
                {buildVerifyBroadcastPayload(verifyingPayout).prize}
              </div>
            </div>

            <label className="flex items-center gap-2.5 text-xs text-[#f3f5f9] cursor-pointer">
              <input
                type="checkbox"
                checked={broadcastToObs}
                onChange={(e) => setBroadcastToObs(e.target.checked)}
                className="h-4 w-4 rounded border-[#252a38] bg-[#10131b] accent-emerald-500"
              />
              <span>
                Also send{' '}
                <code className="font-mono text-emerald-300">
                  broadcast_verified_drop
                </code>{' '}
                to live OBS overlay
              </span>
            </label>

            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setVerifyingPayout(null)}
                className="rounded-lg border border-[#252a38] bg-[#191d28] px-4 py-2 text-xs font-semibold text-[#9aa3b5] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => void handleVerifyAndBroadcast()}
                className="rounded-lg bg-emerald-600 hover:bg-emerald-500 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
              >
                {submitting
                  ? 'Verifying…'
                  : broadcastToObs
                    ? 'Verify & Broadcast'
                    : 'Mark Verified'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Void Payout Modal */}
      {voidingPayout && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#252a38] bg-[#13161f] p-6 space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-[#f3f5f9]">
              Void Payout — {voidingPayout.winnerHandle}
            </h3>
            <p className="text-xs text-[#9aa3b5]">
              Voided payouts are excluded from deductible NZ IRD prize expenses.
              An audit reason is required.
            </p>

            {modalError && (
              <div className="rounded-lg border border-red-500/40 bg-red-500/10 p-2.5 text-xs text-red-200">
                {modalError}
              </div>
            )}

            <form onSubmit={handleVoid} className="space-y-3">
              <label className="block">
                <span className="block text-xs text-[#9aa3b5] mb-1">
                  Void Reason (min 3 characters)
                </span>
                <textarea
                  rows={3}
                  required
                  value={voidReason}
                  onChange={(e) => setVoidReason(e.target.value)}
                  placeholder="Account banned / duplicate claim / refused gift"
                  className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-red-500 focus:outline-none"
                />
              </label>

              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setVoidingPayout(null)}
                  className="rounded-lg border border-[#252a38] bg-[#191d28] px-4 py-2 text-xs font-semibold text-[#9aa3b5] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="rounded-lg bg-red-600 hover:bg-red-500 disabled:opacity-50 px-4 py-2 text-xs font-semibold text-white cursor-pointer"
                >
                  {submitting ? 'Voiding…' : 'Confirm Void'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
