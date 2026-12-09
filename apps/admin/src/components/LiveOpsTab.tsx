import { useEffect, useState } from 'react';
import {
  ALL_DEFAULT_TIERS,
  BETA_ALLOWED_TIER_IDS,
  type AdapterMode,
  type AdminCommand,
  type AdminSettings,
  type DamageMode,
  type EngineAlert,
  type EngineHeartbeat,
  type SkinKey,
  type VaultPhase,
  type VaultRun,
  type VaultTier,
} from '@vaultdrop/shared';
import {
  acknowledgeAlert,
  sendAdminCommand,
  updateAdminSettings,
} from '../lib/supabase';

interface LiveOpsTabProps {
  heartbeat: EngineHeartbeat | null;
  activeRun: VaultRun | null;
  tiers: VaultTier[];
  settings: AdminSettings | null;
  alerts: EngineAlert[];
  recentCommands: AdminCommand[];
  onRefresh: () => Promise<void>;
}

const SKIN_OPTIONS: ReadonlyArray<{ key: SkinKey; label: string }> = [
  { key: 'christmas', label: '🎄 Xmas' },
  { key: 'newyear', label: '🎆 NYE' },
  { key: 'cyber', label: '⚡ Cyber' },
];

const ADAPTER_OPTIONS: ReadonlyArray<{ mode: AdapterMode; label: string }> = [
  { mode: 'tiktok_connector', label: 'tiktok_connector (Primary Live)' },
  { mode: 'tikfinity', label: 'tikfinity (Local WS Fallback)' },
  { mode: 'simulator', label: 'simulator (Isolated [SIM] Sandbox)' },
];

const SIM_QUICK_GIFTS: ReadonlyArray<{
  giftName: string;
  unitCoins: number;
  giftId: number;
}> = [
  { giftName: 'Rose', unitCoins: 1, giftId: 5655 },
  { giftName: 'Cap', unitCoins: 99, giftId: 5879 },
  { giftName: 'Money Gun', unitCoins: 500, giftId: 6155 },
  { giftName: 'Galaxy', unitCoins: 1000, giftId: 6200 },
  { giftName: 'Whale', unitCoins: 2150, giftId: 6250 },
  { giftName: 'Lion', unitCoins: 29999, giftId: 6300 },
];

const PHASE_BADGE: Record<VaultPhase, { label: string; className: string }> = {
  active: {
    label: 'ACTIVE',
    className: 'border-blue-500/40 bg-blue-500/15 text-blue-300',
  },
  overtime: {
    label: 'OVERTIME SNIPE WAR',
    className: 'border-amber-500/50 bg-amber-500/20 text-amber-300 animate-pulse',
  },
  celebrate: {
    label: 'CELEBRATE',
    className: 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300',
  },
  completed: {
    label: 'COMPLETED',
    className: 'border-[#363e52] bg-[#191d28] text-[#9aa3b5]',
  },
  archived: {
    label: 'ARCHIVED',
    className: 'border-[#363e52] bg-[#191d28] text-[#6c7589]',
  },
};

const ALERT_BADGE: Record<EngineAlert['severity'], string> = {
  error: 'border-red-500/40 bg-red-500/15 text-red-300',
  warn: 'border-amber-500/40 bg-amber-500/15 text-amber-300',
  info: 'border-blue-500/40 bg-blue-500/15 text-blue-300',
};

const DAMAGE_MODE_TAG: Record<DamageMode, string> = {
  all_gifts: '',
  likes_only: ' • Likes Only (No Reward)',
  one_coin_only: ' • 1-Coin Only',
};

export function LiveOpsTab({
  heartbeat,
  activeRun,
  tiers,
  settings,
  alerts,
  recentCommands,
  onRefresh,
}: LiveOpsTabProps) {
  const availableTiers =
    tiers.length > 0
      ? [...tiers].filter((t) => t.isActive).sort((a, b) => a.sortOrder - b.sortOrder)
      : Object.values(ALL_DEFAULT_TIERS).sort((a, b) => a.sortOrder - b.sortOrder);

  const [selectedTierId, setSelectedTierId] = useState<string>(
    settings?.activeTierId ?? availableTiers[0]?.id ?? 'galaxy',
  );
  const [selectedAdapter, setSelectedAdapter] = useState<AdapterMode>(
    heartbeat?.adapterMode ?? 'tiktok_connector',
  );
  const [simHandle, setSimHandle] = useState('@SimRaider');
  const [cohostSayText, setCohostSayText] = useState('');
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'ok' | 'err';
    text: string;
  } | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  useEffect(() => {
    if (settings?.activeTierId) {
      setSelectedTierId(settings.activeTierId);
    }
  }, [settings?.activeTierId]);

  useEffect(() => {
    if (heartbeat?.adapterMode) {
      setSelectedAdapter(heartbeat.adapterMode);
    }
  }, [heartbeat?.adapterMode]);

  const isSimulatorActive = heartbeat?.adapterMode === 'simulator';
  const liveRunMode: 'beta' | 'real' = settings?.runMode === 'beta' ? 'beta' : 'real';
  const isProdBeta = !isSimulatorActive && liveRunMode === 'beta';
  const isProdReal = !isSimulatorActive && liveRunMode === 'real';

  const handleSelectEnvironmentMode = async (target: 'sandbox' | 'beta' | 'real') => {
    setBusyAction(`env:${target}`);
    setFeedback(null);
    try {
      if (target === 'sandbox') {
        await sendAdminCommand('switch_adapter', { mode: 'simulator' });
        setFeedback({
          type: 'ok',
          text: 'Switched to Sandbox [SIM]: local-only test gifts, zero Supabase or IRD impact.',
        });
      } else {
        await sendAdminCommand('set_run_mode', { mode: target });
        if (isSimulatorActive) {
          await sendAdminCommand('switch_adapter', { mode: 'tiktok_connector' });
        }
        setFeedback({
          type: 'ok',
          text:
            target === 'beta'
              ? 'Switched to Production Beta: real TikTok Live with BETA overlay badge, capped to Free Likes / 1-Coin Rose / Galaxy, tagged BETA in Supabase & included in IRD.'
              : 'Switched to Real Production: real TikTok Live with all 7 tiers unlocked up to TTU.',
        });
      }
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to switch mode.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const dispatchCommand = async (
    actionKey: string,
    commandType: Parameters<typeof sendAdminCommand>[0],
    payload: Record<string, unknown>,
    successLabel: string,
  ) => {
    setBusyAction(actionKey);
    setFeedback(null);
    try {
      await sendAdminCommand(commandType, payload);
      setFeedback({ type: 'ok', text: successLabel });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to queue command.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleAutoRollover = async () => {
    const nextVal = !(settings?.autoRolloverNextVault ?? true);
    setBusyAction('toggle_rollover');
    setFeedback(null);
    try {
      await updateAdminSettings({ autoRolloverNextVault: nextVal });
      setFeedback({
        type: 'ok',
        text: nextVal
          ? 'Auto-Rollover enabled: next queued vault will open automatically after Celebrate.'
          : 'Rollover paused: stream will stop on the Celebrate screen after this vault until you click Start Next Vault.',
      });
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof Error ? err.message : 'Failed to update rollover setting.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleAcknowledgeAlert = async (alertId: string) => {
    setBusyAction(`ack:${alertId}`);
    setFeedback(null);
    try {
      await acknowledgeAlert(alertId);
      await onRefresh();
    } catch (err) {
      setFeedback({
        type: 'err',
        text:
          err instanceof Error ? err.message : 'Failed to acknowledge alert.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const hpPct =
    activeRun && activeRun.targetHp > 0
      ? Math.min(100, Math.round((activeRun.damageDealt / activeRun.targetHp) * 1000) / 10)
      : 0;
  const remainingHp = activeRun
    ? Math.max(0, activeRun.targetHp - activeRun.damageDealt)
    : 0;

  const sortedAlerts = [...alerts].sort(
    (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt),
  );

  return (
    <div className="space-y-5">
      {feedback && (
        <div
          className={`rounded-xl border px-4 py-2.5 text-xs font-medium flex items-center justify-between gap-2 ${
            feedback.type === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-200'
              : 'border-red-500/40 bg-red-500/10 text-red-200'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-[11px] opacity-75 hover:opacity-100 cursor-pointer"
          >
            Dismiss
          </button>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
        {/* Live Vault Monitor */}
        <section className="lg:col-span-5 rounded-xl border border-[#252a38] bg-[#13161f] p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#f3f5f9]">
                Live Vault Monitor
              </h2>
              <p className="text-xs text-[#6c7589] mt-0.5">
                Synced live vault state from Windows local engine
              </p>
            </div>
            {activeRun && (
              <span
                className={`rounded-full border px-2.5 py-0.5 text-[11px] font-bold tracking-wide ${PHASE_BADGE[activeRun.status].className}`}
              >
                {PHASE_BADGE[activeRun.status].label}
              </span>
            )}
          </div>

          {isSimulatorActive && (
            <div className="rounded-lg border border-violet-500/40 bg-violet-500/10 px-3 py-2 text-xs text-violet-200">
              <strong>[SIM] Sandbox Active:</strong> Local OBS overlay is running in
              isolated simulator mode. Real vault progress below is safely paused.
            </div>
          )}

          {isProdBeta && (
            <div className="rounded-lg border border-sky-500/40 bg-sky-500/10 px-3 py-2 text-xs text-sky-200">
              <strong>🚧 Production Beta Active:</strong> Connected to real TikTok
              Live with a <strong>BETA</strong> badge on OBS. High tiers (Whale–TTU)
              are locked; real coins are tagged <code>BETA</code> in Supabase and
              included in NZ IRD totals.
            </div>
          )}

          {activeRun ? (
            <div className="space-y-4">
              <div className="flex items-baseline justify-between gap-2 rounded-lg border border-[#252a38] bg-[#10131b] px-3.5 py-2.5">
                <div>
                  <div className="text-xs text-[#9aa3b5]">
                    {activeRun.tierSnapshot.name}
                  </div>
                  <div className="text-lg font-bold tracking-tight text-[#f3f5f9] tabular-nums">
                    {activeRun.vaultCode}
                  </div>
                </div>
                <div className="text-right text-xs text-[#9aa3b5]">
                  {activeRun.tierSnapshot.damageMode === 'likes_only' ? (
                    <div className="text-pink-300 font-semibold">
                      Likes-Only Warm-Up • Ranking Only (No Reward)
                    </div>
                  ) : (
                    <>
                      <div>
                        MVP Prize:{' '}
                        <span className="text-[#fbbf24] font-semibold">
                          {activeRun.tierSnapshot.prizeName} (
                          {activeRun.tierSnapshot.mvpCoins.toLocaleString('en-US')})
                        </span>
                      </div>
                      <div>
                        Final Blow:{' '}
                        <span className="text-blue-300 font-semibold">
                          {activeRun.tierSnapshot.finalName} (
                          {activeRun.tierSnapshot.finalCoins.toLocaleString('en-US')})
                        </span>
                      </div>
                    </>
                  )}
                </div>
              </div>

              {/* HP Progress Bar */}
              <div className="space-y-1.5">
                <div className="flex justify-between text-xs tabular-nums">
                  <span className="text-[#9aa3b5]">
                    Vault HP:{' '}
                    <strong className="text-[#f3f5f9]">
                      {remainingHp.toLocaleString('en-US')}
                    </strong>{' '}
                    / {activeRun.targetHp.toLocaleString('en-US')} left
                  </span>
                  <span className="font-semibold text-blue-300">{hpPct}% DMG</span>
                </div>
                <div className="h-3 w-full overflow-hidden rounded-full bg-[#10131b] border border-[#252a38]">
                  <div
                    className={`h-full transition-all duration-300 ${
                      activeRun.status === 'overtime'
                        ? 'bg-gradient-to-r from-amber-500 to-rose-500'
                        : 'bg-gradient-to-r from-blue-600 to-emerald-400'
                    }`}
                    style={{ width: `${hpPct}%` }}
                  />
                </div>
              </div>

              {/* Coin Totals */}
              <div className="grid grid-cols-3 gap-2.5 tabular-nums">
                <div className="rounded-lg border border-[#252a38] bg-[#10131b] p-3">
                  <div className="text-[11px] text-[#6c7589]">Main Coins</div>
                  <div className="text-sm font-bold text-[#f3f5f9] mt-0.5">
                    {activeRun.damageDealt.toLocaleString('en-US')}
                  </div>
                </div>
                <div className="rounded-lg border border-[#252a38] bg-[#10131b] p-3">
                  <div className="text-[11px] text-[#6c7589]">OT Coins</div>
                  <div className="text-sm font-bold text-amber-300 mt-0.5">
                    {activeRun.overtimeCoins.toLocaleString('en-US')}
                  </div>
                </div>
                <div className="rounded-lg border border-[#252a38] bg-[#10131b] p-3">
                  <div className="text-[11px] text-[#6c7589]">Total In</div>
                  <div className="text-sm font-bold text-emerald-300 mt-0.5">
                    {(
                      activeRun.damageDealt + activeRun.overtimeCoins
                    ).toLocaleString('en-US')}
                  </div>
                </div>
              </div>

              {/* MVP & Final Blow */}
              <div className="grid grid-cols-2 gap-2.5">
                <div className="rounded-lg border border-[#252a38] bg-[#10131b] p-3">
                  <div className="text-[11px] text-[#9aa3b5]">👑 Current MVP</div>
                  <div className="text-sm font-bold text-[#fbbf24] truncate mt-0.5">
                    {activeRun.mvpHandle ?? 'No raiders yet'}
                  </div>
                  <div className="text-[11px] text-[#6c7589] tabular-nums">
                    {activeRun.mvpDamage.toLocaleString('en-US')} DMG
                  </div>
                </div>
                <div className="rounded-lg border border-[#252a38] bg-[#10131b] p-3">
                  <div className="text-[11px] text-[#9aa3b5]">⚔️ Final Blow</div>
                  <div className="text-sm font-bold text-blue-300 truncate mt-0.5">
                    {activeRun.finalBlowHandle ?? 'Locked at 0 HP'}
                  </div>
                  <div className="text-[11px] text-[#6c7589] truncate">
                    {activeRun.finalBlowGiftName
                      ? `${activeRun.finalBlowGiftName} (${(activeRun.finalBlowCoins ?? 0).toLocaleString('en-US')})`
                      : 'Awaiting crack'}
                  </div>
                </div>
              </div>
            </div>
          ) : (
            <div className="rounded-lg border border-dashed border-[#252a38] bg-[#10131b] p-6 text-center text-xs text-[#6c7589]">
              No synced live vault run yet. Start the local engine with Supabase sync
              configured to publish live vault runs.
            </div>
          )}
        </section>

        {/* Remote Controls */}
        <section className="lg:col-span-7 rounded-xl border border-[#252a38] bg-[#13161f] p-5 space-y-5">
          <div className="flex items-baseline justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-[#f3f5f9]">
                Remote Engine Controls
              </h2>
              <p className="text-xs text-[#6c7589] mt-0.5">
                Dispatches queued commands via{' '}
                <code className="font-mono text-[#9aa3b5]">admin_commands</code>{' '}
                (Realtime + 5s poll)
              </p>
            </div>
            {settings?.activeSkin && (
              <span className="text-xs text-[#9aa3b5]">
                Active skin:{' '}
                <strong className="text-[#f3f5f9]">{settings.activeSkin}</strong>
              </span>
            )}
          </div>

          {/* 3-Mode Environment Switcher: Sandbox [SIM] · Production Beta · Real Production */}
          <div className="space-y-2 rounded-xl border border-[#252a38] bg-[#10131b] p-3.5">
            <div className="flex items-center justify-between gap-2">
              <div className="text-xs font-semibold text-[#f3f5f9]">
                Stream Environment Mode
              </div>
              <span className="text-[11px] text-[#6c7589]">
                Safe progression: Sandbox → Beta → Real
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSelectEnvironmentMode('sandbox')}
                className={`rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-50 ${
                  isSimulatorActive
                    ? 'border-violet-500 bg-violet-600/25 text-violet-100'
                    : 'border-[#252a38] bg-[#13161f] text-[#9aa3b5] hover:border-violet-500/40'
                }`}
              >
                <div className="text-xs font-bold">🧪 Sandbox [SIM]</div>
                <div className="text-[10px] opacity-80 mt-0.5">
                  Fake gifts · Local SQLite only · Zero IRD
                </div>
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSelectEnvironmentMode('beta')}
                className={`rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-50 ${
                  isProdBeta
                    ? 'border-sky-500 bg-sky-600/25 text-sky-100'
                    : 'border-[#252a38] bg-[#13161f] text-[#9aa3b5] hover:border-sky-500/40'
                }`}
              >
                <div className="text-xs font-bold">🚧 Production Beta</div>
                <div className="text-[10px] opacity-80 mt-0.5">
                  Real TikTok · BETA badge · Max Galaxy
                </div>
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => void handleSelectEnvironmentMode('real')}
                className={`rounded-lg border px-3 py-2.5 text-left transition-colors cursor-pointer disabled:opacity-50 ${
                  isProdReal
                    ? 'border-emerald-500 bg-emerald-600/25 text-emerald-100'
                    : 'border-[#252a38] bg-[#13161f] text-[#9aa3b5] hover:border-emerald-500/40'
                }`}
              >
                <div className="text-xs font-bold">🚀 Real Production</div>
                <div className="text-[10px] opacity-80 mt-0.5">
                  Real TikTok · All 7 tiers up to TTU
                </div>
              </button>
            </div>
          </div>

          {/* Seasonal Skin Swap */}
          <div className="space-y-2">
            <div className="text-xs font-medium text-[#9aa3b5]">
              Seasonal Overlay Skin
            </div>
            <div className="flex flex-wrap gap-2">
              {SKIN_OPTIONS.map((skin) => {
                const isActive = settings?.activeSkin === skin.key;
                return (
                  <button
                    key={skin.key}
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() =>
                      void dispatchCommand(
                        `skin:${skin.key}`,
                        'swap_skin',
                        { skin: skin.key },
                        `Queued skin swap to ${skin.label}.`,
                      )
                    }
                    className={`rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                      isActive
                        ? 'border-blue-500 bg-blue-600 text-white'
                        : 'border-[#252a38] bg-[#10131b] text-[#9aa3b5] hover:border-[#363e52] hover:text-[#f3f5f9]'
                    }`}
                  >
                    {skin.label}
                  </button>
                );
              })}
            </div>
          </div>

          {/* Vault Tier Queue + Adapter Switch */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2 min-w-0">
              <label className="block text-xs font-medium text-[#9aa3b5]">
                Queue Next Vault Tier
              </label>
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <select
                  value={selectedTierId}
                  onChange={(e) => setSelectedTierId(e.target.value)}
                  className="flex-1 min-w-0 w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none truncate"
                >
                  {availableTiers.map((tier) => {
                    const lockedInBeta =
                      isProdBeta && !BETA_ALLOWED_TIER_IDS.includes(tier.id);
                    return (
                      <option key={tier.id} value={tier.id} disabled={lockedInBeta}>
                        {tier.name} ({tier.targetHp.toLocaleString('en-US')}{' '}
                        {tier.damageMode === 'likes_only' ? 'Likes' : 'HP'}
                        {DAMAGE_MODE_TAG[tier.damageMode ?? 'all_gifts']})
                        {lockedInBeta ? ' — 🔒 Real Mode Only' : ''}
                      </option>
                    );
                  })}
                </select>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'queue_tier',
                      'queue_tier',
                      { tierId: selectedTierId },
                      `Queued tier "${selectedTierId}".`,
                    )
                  }
                  className="shrink-0 rounded-lg border border-blue-500/50 bg-blue-600/20 hover:bg-blue-600/30 px-3 py-2 text-xs font-semibold text-blue-200 whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  Queue Tier
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'clear_queue',
                      'queue_tier',
                      { tierId: null },
                      'Cleared queued next tier.',
                    )
                  }
                  className="shrink-0 rounded-lg border border-[#252a38] bg-[#10131b] hover:border-[#363e52] px-2.5 py-2 text-xs font-medium text-[#9aa3b5] hover:text-[#f3f5f9] whitespace-nowrap cursor-pointer disabled:opacity-50"
                  title="Clear any pending queued tier switch"
                >
                  Clear
                </button>
              </div>
              <p className="text-[11px] text-[#6c7589]">
                Applies immediately if vault has 0 damage; otherwise shows a{' '}
                <strong className="text-[#9aa3b5]">NEXT: ...</strong> badge on
                the overlay and switches automatically after Celebrate.
              </p>
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'scale:smart',
                      'queue_tier',
                      { scalingMode: 'smart' },
                      'Smart Auto-Scale ON: scales UP on fast active clears, scales DOWN when viewers/gifters slow down or a 0-coin vault sits idle.',
                    )
                  }
                  className="rounded-md border border-emerald-500/45 bg-emerald-500/15 hover:bg-emerald-500/25 px-2.5 py-1 text-[11px] font-bold text-emerald-200 cursor-pointer disabled:opacity-50"
                >
                  🧠 Smart Auto-Scale (Up & Down)
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'ladder:on',
                      'queue_tier',
                      { scalingMode: 'ladder' },
                      'Ladder Only ON: vaults always climb up one tier after each Celebrate.',
                    )
                  }
                  className="rounded-md border border-violet-500/35 bg-violet-500/10 hover:bg-violet-500/20 px-2.5 py-1 text-[11px] font-semibold text-violet-200 cursor-pointer disabled:opacity-50"
                >
                  📈 Ladder Up
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'ladder:off',
                      'queue_tier',
                      { scalingMode: 'manual' },
                      'Fixed Tier mode: vaults repeat the current tier until you queue another.',
                    )
                  }
                  className="rounded-md border border-[#252a38] bg-[#10131b] hover:border-[#363e52] px-2.5 py-1 text-[11px] font-medium text-[#9aa3b5] hover:text-[#f3f5f9] cursor-pointer disabled:opacity-50"
                >
                  🔒 Fixed Tier
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'shield:on',
                      'queue_tier',
                      { oneShotShield: true },
                      'One-Shot Shield ON: no single gift can deal more than 50% of Vault HP (full coins still count for MVP & IRD).',
                    )
                  }
                  className="rounded-md border border-sky-500/35 bg-sky-500/10 hover:bg-sky-500/20 px-2.5 py-1 text-[11px] font-semibold text-sky-200 cursor-pointer disabled:opacity-50"
                >
                  🛡️ One-Shot Shield ON
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'shield:off',
                      'queue_tier',
                      { oneShotShield: false },
                      'One-Shot Shield OFF: mega gifts can one-shot small vaults.',
                    )
                  }
                  className="rounded-md border border-[#252a38] bg-[#10131b] hover:border-[#363e52] px-2.5 py-1 text-[11px] font-medium text-[#9aa3b5] hover:text-[#f3f5f9] cursor-pointer disabled:opacity-50"
                >
                  Shield OFF
                </button>
              </div>
            </div>

            <div className="space-y-2 min-w-0">
              <label className="block text-xs font-medium text-[#9aa3b5]">
                TikTok Ingestion Adapter
              </label>
              <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                <select
                  value={selectedAdapter}
                  onChange={(e) =>
                    setSelectedAdapter(e.target.value as AdapterMode)
                  }
                  className="flex-1 min-w-0 w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2 text-xs text-[#f3f5f9] focus:border-blue-500 focus:outline-none truncate"
                >
                  {ADAPTER_OPTIONS.map((opt) => (
                    <option key={opt.mode} value={opt.mode}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'switch_adapter',
                      'switch_adapter',
                      { mode: selectedAdapter },
                      `Queued adapter switch to ${selectedAdapter}.`,
                    )
                  }
                  className="shrink-0 rounded-lg border border-[#252a38] bg-[#191d28] hover:border-[#363e52] px-3 py-2 text-xs font-semibold text-[#f3f5f9] whitespace-nowrap cursor-pointer disabled:opacity-50"
                >
                  Switch
                </button>
              </div>
              <p className="text-[11px] text-[#6c7589]">
                Simulator mode isolates test gifts in a sandbox slot away from IRD
                totals.
              </p>
            </div>
          </div>

          {/* Rollover Pause / Auto-Continue Control */}
          <div className="rounded-lg border border-[#252a38] bg-[#10131b] px-3.5 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-[#f3f5f9] flex items-center gap-2">
                <span>Vault Rollover Queue</span>
                <span
                  className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${
                    (settings?.autoRolloverNextVault ?? true)
                      ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                      : 'border-amber-500/40 bg-amber-500/15 text-amber-300'
                  }`}
                >
                  {(settings?.autoRolloverNextVault ?? true)
                    ? 'AUTO-ROLLOVER ON'
                    : 'PAUSED AFTER THIS VAULT'}
                </span>
              </div>
              <p className="text-[11px] text-[#6c7589]">
                {(settings?.autoRolloverNextVault ?? true)
                  ? 'After Celebrate ends, the queued tier (or same tier) spawns automatically.'
                  : 'Engine will stop on the Celebrate screen after this vault until you click Start Next Vault.'}
              </p>
            </div>
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() => void handleToggleAutoRollover()}
              className={`rounded-lg border px-3 py-1.5 text-xs font-semibold transition-colors cursor-pointer disabled:opacity-50 ${
                (settings?.autoRolloverNextVault ?? true)
                  ? 'border-amber-500/40 bg-amber-500/10 hover:bg-amber-500/20 text-amber-200'
                  : 'border-emerald-500/40 bg-emerald-500/10 hover:bg-emerald-500/20 text-emerald-200'
              }`}
            >
              {(settings?.autoRolloverNextVault ?? true)
                ? '⏸ Pause After This Vault'
                : '▶ Resume Auto-Rollover'}
            </button>
          </div>

          {/* TikTok-Safe Overlay Display Mode Strip */}
          <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/15 px-3.5 py-3 flex flex-wrap items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-[#f3f5f9] flex items-center gap-2">
                <span>🛡️ Overlay Display Mode (TikTok Compliance)</span>
              </div>
              <p className="text-[11px] text-[#9aa3b5]">
                <strong>Safe Arcade Mode (Default ON):</strong> Hides all gift/coin reward promises on OBS — shows{' '}
                <code>#1 MVP CROWN</code>, <code>BOSS SLAYER</code> &amp; <code>HALL OF FAME</code> to avoid gift-for-gift / gambling flags.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void dispatchCommand(
                    'safe_arcade:on',
                    'queue_tier',
                    { safeArcadeMode: true },
                    'Safe Arcade Mode ON: OBS overlay shows #1 MVP Crown, Boss Slayer & Hall of Fame (zero gift payout promises).',
                  )
                }
                className="rounded-md border border-emerald-500/45 bg-emerald-500/20 hover:bg-emerald-500/30 px-2.5 py-1 text-[11px] font-semibold text-emerald-200 cursor-pointer disabled:opacity-50"
              >
                🛡️ Safe Arcade ON
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void dispatchCommand(
                    'safe_arcade:off',
                    'queue_tier',
                    { safeArcadeMode: false },
                    'Show Gift Rewards ON: OBS overlay now displays MVP & Final Blow gift prizes (note: higher TikTok moderation risk).',
                  )
                }
                className="rounded-md border border-amber-500/35 bg-[#10131b] hover:border-amber-500/60 hover:text-amber-200 px-2.5 py-1 text-[11px] font-medium text-[#9aa3b5] cursor-pointer disabled:opacity-50"
              >
                🎁 Show Gift Rewards
              </button>
              <span className="mx-0.5 h-4 w-px bg-[#252a38]" />
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void dispatchCommand(
                    'avatars:on',
                    'queue_tier',
                    { showAvatars: true },
                    'TikTok Profile Avatars ON: viewer profile pics appear on orbiting orbs.',
                  )
                }
                className="rounded-md border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 px-2.5 py-1 text-[11px] font-semibold text-sky-200 cursor-pointer disabled:opacity-50"
              >
                🖼️ Avatars ON
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void dispatchCommand(
                    'avatars:off',
                    'queue_tier',
                    { showAvatars: false },
                    'Initials Only ON: viewer profile pictures hidden behind pastel initial orbs.',
                  )
                }
                className="rounded-md border border-[#252a38] bg-[#10131b] hover:border-[#363e52] px-2.5 py-1 text-[11px] font-medium text-[#9aa3b5] hover:text-[#f3f5f9] cursor-pointer disabled:opacity-50"
              >
                🔤 Initials Only
              </button>
            </div>
          </div>

          {/* AI Co-Host (Gemini + PNGTuber) Control Strip */}
          <div className="rounded-lg border border-purple-500/30 bg-purple-950/15 px-3.5 py-3 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="space-y-0.5">
                <div className="text-xs font-semibold text-[#f3f5f9] flex items-center gap-2">
                  <span>🐱 Pip — Cat Co-Host (Gemini Voice)</span>
                </div>
                <p className="text-[11px] text-[#9aa3b5]">
                  Cheerful playful hype commentary + full-body chibi cat mascot with anti-troll safety filtering &amp; API usage logging.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'cohost:on',
                      'cohost_control',
                      { enabled: true },
                      'Pip enabled on OBS overlay.',
                    )
                  }
                  className="rounded-md border border-purple-500/45 bg-purple-500/20 hover:bg-purple-500/30 px-2.5 py-1 text-[11px] font-semibold text-purple-200 cursor-pointer disabled:opacity-50"
                >
                  🐱 Pip ON
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'cohost:off',
                      'cohost_control',
                      { enabled: false },
                      'Pip hidden & muted.',
                    )
                  }
                  className="rounded-md border border-[#252a38] bg-[#10131b] hover:border-[#363e52] px-2.5 py-1 text-[11px] font-medium text-[#9aa3b5] cursor-pointer disabled:opacity-50"
                >
                  🔇 Mute / Hide
                </button>
                <button
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      'cohost:test',
                      'cohost_control',
                      { enabled: true, action: 'test_hype' },
                      'Triggered Pip hype shoutout!',
                    )
                  }
                  className="rounded-md border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 px-2.5 py-1 text-[11px] font-semibold text-amber-200 cursor-pointer disabled:opacity-50"
                >
                  ✨ Test Pip
                </button>
              </div>
            </div>

            <div className="flex gap-2">
              <input
                type="text"
                value={cohostSayText}
                onChange={(e) => setCohostSayText(e.target.value)}
                placeholder="Type a custom announcement for Pip to speak live..."
                className="flex-1 rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-1.5 text-xs text-[#f3f5f9] focus:border-purple-500 focus:outline-none"
              />
              <button
                type="button"
                disabled={busyAction !== null || !cohostSayText.trim()}
                onClick={() => {
                  const text = cohostSayText.trim();
                  setCohostSayText('');
                  void dispatchCommand(
                    'cohost:say',
                    'cohost_control',
                    { enabled: true, action: 'say', text, mood: 'hype' },
                    `Pip speaking: "${text}"`,
                  );
                }}
                className="rounded-lg bg-purple-600 hover:bg-purple-500 px-3.5 py-1.5 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                Speak
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-purple-500/20">
              <span className="text-[11px] font-medium text-[#9aa3b5] mr-1">
                Live Screen Hooks:
              </span>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void dispatchCommand(
                    'fx:burst',
                    'cohost_control',
                    { action: 'demo_effect', effect: 'burst' },
                    'Fired Live Demo Burst (Zap + Confetti + Pet) — zero fake coins or API spend!',
                  )
                }
                className="rounded-md border border-pink-500/45 bg-pink-500/20 hover:bg-pink-500/30 px-2.5 py-1 text-[11px] font-bold text-pink-200 cursor-pointer disabled:opacity-50"
              >
                ✨ Demo Burst
              </button>
              {(
                [
                  { id: 'pet', label: '🐾 !pet' },
                  { id: 'zap', label: '⚡ !zap' },
                  { id: 'confetti', label: '🎉 !confetti' },
                  { id: 'dance', label: '🎵 !dance' },
                  { id: 'bubbles', label: '🫧 !bubbles' },
                ] as const
              ).map((fx) => (
                <button
                  key={fx.id}
                  type="button"
                  disabled={busyAction !== null}
                  onClick={() =>
                    void dispatchCommand(
                      `fx:${fx.id}`,
                      'cohost_control',
                      { action: 'demo_effect', effect: fx.id },
                      `Triggered live ${fx.label} effect on overlay!`,
                    )
                  }
                  className="rounded-md border border-[#252a38] bg-[#10131b] hover:border-purple-400/50 hover:text-purple-200 px-2 py-1 text-[11px] font-medium text-[#9aa3b5] cursor-pointer disabled:opacity-50"
                >
                  {fx.label}
                </button>
              ))}
            </div>
          </div>

          {/* Vault Actions */}
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[#252a38] pt-4">
            <div className="flex flex-wrap gap-2.5">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() =>
                  void dispatchCommand(
                    'start_next_vault',
                    'start_next_vault',
                    {},
                    'Queued Start Next Vault.',
                  )
                }
                className="rounded-lg bg-blue-600 hover:bg-blue-500 px-4 py-2 text-xs font-semibold text-white transition-colors cursor-pointer disabled:opacity-50"
              >
                Start Next Vault
              </button>

              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => setShowResetConfirm(true)}
                className="rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 px-4 py-2 text-xs font-semibold text-rose-200 transition-colors cursor-pointer disabled:opacity-50"
              >
                Safe Reset Vault
              </button>
            </div>

            <span className="text-[11px] text-[#6c7589]">
              Safe reset archives partial real runs for IRD audit integrity
            </span>
          </div>

          {/* Recent Command Queue */}
          {recentCommands.length > 0 && (
            <div className="border-t border-[#252a38] pt-3 space-y-2">
              <div className="text-[11px] font-semibold uppercase tracking-wider text-[#6c7589]">
                Recent Remote Commands
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5">
                {recentCommands.slice(0, 4).map((cmd) => (
                  <div
                    key={cmd.id}
                    className="flex items-center justify-between gap-2 rounded-lg border border-[#252a38] bg-[#10131b] px-2.5 py-1.5 text-[11px]"
                  >
                    <span className="font-mono text-[#9aa3b5] truncate">
                      {cmd.commandType}
                    </span>
                    <span
                      className={`font-semibold shrink-0 ${
                        cmd.status === 'applied'
                          ? 'text-emerald-300'
                          : cmd.status === 'failed'
                            ? 'text-red-300'
                            : 'text-amber-300'
                      }`}
                      title={cmd.errorMessage ?? undefined}
                    >
                      {cmd.status}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>
      </div>

      {/* Sandbox Simulator Card */}
      <section
        className={`rounded-xl border p-5 space-y-4 transition-colors ${
          isSimulatorActive
            ? 'border-violet-500/50 bg-[#151726]'
            : 'border-[#252a38] bg-[#13161f]/70 opacity-70'
        }`}
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="rounded-md border border-violet-500/50 bg-violet-500/20 px-2 py-0.5 text-[11px] font-bold text-violet-200">
              [SIM]
            </span>
            <div>
              <h2 className="text-sm font-bold text-[#f3f5f9]">
                Sandbox Gift Simulator
              </h2>
              <p className="text-xs text-[#9aa3b5]">
                {isSimulatorActive
                  ? 'Engine is in Simulator mode. Trigger test gifts safely without touching IRD ledgers or live payouts.'
                  : 'Disabled while live adapter is active. Switch adapter to "simulator" above to unlock [SIM] triggers.'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <label className="text-xs text-[#9aa3b5]">Handle</label>
            <input
              type="text"
              value={simHandle}
              disabled={!isSimulatorActive}
              onChange={(e) => setSimHandle(e.target.value)}
              placeholder="@SimRaider"
              className="w-40 rounded-lg border border-[#252a38] bg-[#10131b] px-2.5 py-1.5 text-xs text-[#f3f5f9] focus:border-violet-500 focus:outline-none disabled:opacity-50"
            />
          </div>
        </div>

        {/* 100-Player Rush, Auto-Crowd & Likes Sim Controls */}
        <div className="flex flex-wrap items-center gap-2 border-b border-[#252a38] pb-3.5">
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:start_tier_ladder',
                'sim_control',
                { action: 'start_tier_ladder' },
                '[SIM] Started Full 7-Tier Ladder Test (Free Likes → 1-Coin → Galaxy → Whale → Interstellar → Lion → TTU) with 100 players!',
              )
            }
            className="rounded-lg border border-emerald-500/50 bg-emerald-500/20 hover:bg-emerald-500/30 disabled:cursor-not-allowed disabled:opacity-50 px-3 py-1.5 text-xs font-bold text-emerald-200 transition-colors cursor-pointer"
          >
            🚀 Test All 7 Tiers (Ladder)
          </button>
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:start_rush_100',
                'sim_control',
                { action: 'start_rush_100' },
                '[SIM] Started 100-Player Rush (@Raider01..@Raider100).',
              )
            }
            className="rounded-lg border border-amber-500/40 bg-amber-500/15 hover:bg-amber-500/25 disabled:cursor-not-allowed disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-amber-200 transition-colors cursor-pointer"
          >
            🔥 Start 100-Player Rush
          </button>
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:start_realistic_pace',
                'sim_control',
                { action: 'start_realistic_pace' },
                '[SIM] Started Realistic Small-Room Pace (1 gift every ~2s + gentle likes).',
              )
            }
            className="rounded-lg border border-sky-500/40 bg-sky-500/15 hover:bg-sky-500/25 disabled:cursor-not-allowed disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-sky-200 transition-colors cursor-pointer"
          >
            🐢 Realistic Live Pace
          </button>
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:stop_all',
                'sim_control',
                { action: 'stop_all' },
                '[SIM] Stopped all active simulator loops.',
              )
            }
            className="rounded-lg border border-rose-500/40 bg-rose-500/10 hover:bg-rose-500/20 disabled:cursor-not-allowed disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-rose-200 transition-colors cursor-pointer"
          >
            ⏹ Stop All Sim
          </button>
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:start_auto_crowd',
                'sim_control',
                { action: 'start_auto_crowd' },
                '[SIM] Started Auto-Crowd stream.',
              )
            }
            className="rounded-lg border border-violet-500/40 bg-violet-500/15 hover:bg-violet-500/25 disabled:cursor-not-allowed disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-violet-200 transition-colors cursor-pointer"
          >
            👥 Start Auto-Crowd
          </button>
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:stop_auto_crowd',
                'sim_control',
                { action: 'stop_auto_crowd' },
                '[SIM] Stopped Auto-Crowd stream.',
              )
            }
            className="rounded-lg border border-[#363e52] bg-[#10131b] hover:bg-[#191d28] disabled:cursor-not-allowed disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-[#9aa3b5] transition-colors cursor-pointer"
          >
            ⏹ Stop Crowd
          </button>
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:likes_250',
                'sim_control',
                {
                  action: 'fire_likes',
                  handle: simHandle.trim() || '@SimRaider',
                  count: 250,
                },
                `[SIM] Sent +250 Likes from ${simHandle.trim() || '@SimRaider'}.`,
              )
            }
            className="rounded-lg border border-pink-500/40 bg-pink-500/15 hover:bg-pink-500/25 disabled:cursor-not-allowed disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-pink-200 transition-colors cursor-pointer"
          >
            ❤️ +250 Likes
          </button>
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:likes_1000',
                'sim_control',
                {
                  action: 'fire_likes',
                  handle: simHandle.trim() || '@SimRaider',
                  count: 1000,
                },
                `[SIM] Sent +1,000 Likes from ${simHandle.trim() || '@SimRaider'}.`,
              )
            }
            className="rounded-lg border border-pink-500/40 bg-pink-500/15 hover:bg-pink-500/25 disabled:cursor-not-allowed disabled:opacity-50 px-3 py-1.5 text-xs font-semibold text-pink-200 transition-colors cursor-pointer"
          >
            ❤️ +1,000 Likes
          </button>
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:viewers_8',
                'sim_control',
                { action: 'set_viewers', count: 8 },
                '[SIM] Simulated room dropped to 8 viewers (Smart Auto-Scale will step down!).',
              )
            }
            className="rounded-lg border border-[#363e52] bg-[#10131b] hover:bg-[#191d28] disabled:cursor-not-allowed disabled:opacity-50 px-2.5 py-1.5 text-xs font-medium text-[#9aa3b5] cursor-pointer"
          >
            📉 8 Viewers
          </button>
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:viewers_50',
                'sim_control',
                { action: 'set_viewers', count: 50 },
                '[SIM] Simulated room at 50 viewers (supports up to Whale Vault).',
              )
            }
            className="rounded-lg border border-[#363e52] bg-[#10131b] hover:bg-[#191d28] disabled:cursor-not-allowed disabled:opacity-50 px-2.5 py-1.5 text-xs font-medium text-[#9aa3b5] cursor-pointer"
          >
            👥 50 Viewers
          </button>
          <button
            type="button"
            disabled={!isSimulatorActive || busyAction !== null}
            onClick={() =>
              void dispatchCommand(
                'sim:viewers_350',
                'sim_control',
                { action: 'set_viewers', count: 350 },
                '[SIM] Simulated hype room at 350 viewers (supports up to TTU Vault!).',
              )
            }
            className="rounded-lg border border-[#363e52] bg-[#10131b] hover:bg-[#191d28] disabled:cursor-not-allowed disabled:opacity-50 px-2.5 py-1.5 text-xs font-medium text-[#9aa3b5] cursor-pointer"
          >
            🔥 350 Viewers
          </button>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          {SIM_QUICK_GIFTS.map((gift) => (
            <button
              key={gift.giftName}
              type="button"
              disabled={!isSimulatorActive || busyAction !== null}
              onClick={() =>
                void dispatchCommand(
                  `sim:${gift.giftName}`,
                  'simulate_gift',
                  {
                    handle: simHandle.trim() || '@SimRaider',
                    giftName: gift.giftName,
                    unitCoins: gift.unitCoins,
                    deltaCount: 1,
                    giftId: gift.giftId,
                  },
                  `[SIM] Queued ${gift.giftName} (${gift.unitCoins.toLocaleString('en-US')}) from ${simHandle.trim() || '@SimRaider'}.`,
                )
              }
              className="rounded-lg border border-[#252a38] bg-[#10131b] hover:border-violet-400/60 hover:bg-[#191d2e] disabled:cursor-not-allowed disabled:opacity-50 px-3 py-2.5 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center justify-between gap-1">
                <span className="text-xs font-semibold text-[#f3f5f9]">
                  {gift.giftName}
                </span>
                <span className="text-[10px] font-bold text-violet-300">[SIM]</span>
              </div>
              <div className="text-[11px] text-[#9aa3b5] tabular-nums mt-0.5">
                {gift.unitCoins.toLocaleString('en-US')} coins
              </div>
            </button>
          ))}
        </div>
      </section>

      {/* Alert Feed */}
      <section className="rounded-xl border border-[#252a38] bg-[#13161f] p-5 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-[#f3f5f9]">
              Engine Observability Alert Feed
            </h2>
            <p className="text-xs text-[#6c7589]">
              Newest first from{' '}
              <code className="font-mono text-[#9aa3b5]">engine_alerts</code>
            </p>
          </div>
          <span className="text-xs text-[#9aa3b5] tabular-nums">
            {sortedAlerts.filter((a) => !a.acknowledged).length} unacknowledged
          </span>
        </div>

        {sortedAlerts.length === 0 ? (
          <div className="rounded-lg border border-dashed border-[#252a38] bg-[#10131b] p-5 text-center text-xs text-[#6c7589]">
            No engine alerts recorded.
          </div>
        ) : (
          <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
            {sortedAlerts.map((alert) => (
              <div
                key={alert.id}
                className={`rounded-lg border px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-3 ${
                  alert.acknowledged
                    ? 'border-[#252a38]/60 bg-[#10131b]/50 opacity-65'
                    : 'border-[#252a38] bg-[#10131b]'
                }`}
              >
                <div className="space-y-1 min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`rounded border px-1.5 py-0.5 text-[10px] font-bold uppercase ${ALERT_BADGE[alert.severity]}`}
                    >
                      {alert.severity}
                    </span>
                    <span className="rounded border border-[#252a38] bg-[#191d28] px-1.5 py-0.5 text-[10px] font-medium text-[#9aa3b5]">
                      {alert.category}
                    </span>
                    <span className="text-[11px] text-[#6c7589] tabular-nums">
                      {new Date(alert.createdAt).toLocaleString()}
                    </span>
                  </div>
                  <div className="text-xs text-[#f3f5f9] break-words">
                    {alert.message}
                  </div>
                </div>

                {alert.acknowledged ? (
                  <span className="text-[11px] font-medium text-[#6c7589] shrink-0">
                    Acknowledged
                  </span>
                ) : (
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => void handleAcknowledgeAlert(alert.id)}
                    className="rounded-lg border border-[#252a38] bg-[#191d28] hover:border-[#363e52] px-3 py-1.5 text-xs font-semibold text-[#f3f5f9] shrink-0 cursor-pointer disabled:opacity-50"
                  >
                    Acknowledge
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Safe Reset Confirmation Modal */}
      {showResetConfirm && (
        <div className="fixed inset-0 z-50 bg-black/70 flex items-center justify-center p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#252a38] bg-[#13161f] p-6 space-y-4 shadow-2xl">
            <h3 className="text-base font-bold text-[#f3f5f9]">
              Confirm Safe Reset Vault
            </h3>
            <p className="text-xs text-[#9aa3b5] leading-relaxed">
              If the current live vault already received coins, resetting will{' '}
              <strong className="text-[#f3f5f9]">archive</strong> the partial run
              with its gift ledger preserved for NZ IRD accounting, then open a
              fresh vault. Zero-coin active runs reset cleanly in place.
            </p>
            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setShowResetConfirm(false)}
                className="rounded-lg border border-[#252a38] bg-[#191d28] px-4 py-2 text-xs font-semibold text-[#9aa3b5] hover:text-[#f3f5f9] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => {
                  setShowResetConfirm(false);
                  void dispatchCommand(
                    'reset_vault',
                    'reset_vault',
                    {},
                    'Queued Safe Reset Vault (partial real runs archived for IRD).',
                  );
                }}
                className="rounded-lg bg-rose-600 hover:bg-rose-500 px-4 py-2 text-xs font-semibold text-white cursor-pointer disabled:opacity-50"
              >
                Confirm Safe Reset
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
