import { useCallback, useEffect, useState } from 'react';
import {
  checkAdminMembership,
  fetchLiveOpsState,
  getSupabaseClient,
  isSupabaseConfigured,
  type LiveOpsState,
} from './lib/supabase';
import { LoginPage } from './components/LoginPage';
import { HealthStrip } from './components/HealthStrip';
import { LiveOpsTab } from './components/LiveOpsTab';
import { FulfillmentTab } from './components/FulfillmentTab';

type AdminTab = 'live_ops' | 'fulfillment' | 'accounting' | 'audit_log';

const NAV_TABS: ReadonlyArray<{ id: AdminTab; label: string }> = [
  { id: 'live_ops', label: 'Live Ops' },
  { id: 'fulfillment', label: 'Fulfillment' },
  { id: 'accounting', label: 'NZ IRD Accounting' },
  { id: 'audit_log', label: 'Gift Audit Log' },
];

export function App() {
  const [authChecking, setAuthChecking] = useState(isSupabaseConfigured);
  const [adminEmail, setAdminEmail] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<AdminTab>('live_ops');
  const [liveOps, setLiveOps] = useState<LiveOpsState>({
    heartbeat: null,
    alerts: [],
    activeRun: null,
    tiers: [],
    settings: null,
    recentCommands: [],
  });
  const [lastPolledAtMs, setLastPolledAtMs] = useState<number | null>(null);
  const [opsError, setOpsError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);

  const verifySession = useCallback(async (showSpinner = false) => {
    if (!isSupabaseConfigured) {
      setAuthChecking(false);
      return;
    }

    if (showSpinner) {
      setAuthChecking(true);
    }
    try {
      const client = getSupabaseClient();
      const { data } = await client.auth.getSession();
      const user = data.session?.user;
      if (!user) {
        setAdminEmail(null);
        return;
      }

      const allowed = await checkAdminMembership(user.id);
      if (!allowed) {
        await client.auth.signOut();
        setAdminEmail(null);
        setAuthError(
          'Signed-in user is not allowlisted in public.admin_users.',
        );
        return;
      }

      setAuthError(null);
      setAdminEmail(user.email ?? 'admin');
    } catch (err) {
      setAdminEmail(null);
      setAuthError(
        err instanceof Error ? err.message : 'Unable to verify admin session.',
      );
    } finally {
      if (showSpinner) {
        setAuthChecking(false);
      }
    }
  }, []);

  useEffect(() => {
    void verifySession(true);
    if (!isSupabaseConfigured) return;

    const client = getSupabaseClient();
    const { data } = client.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_OUT') {
        setAdminEmail(null);
      } else if (event === 'SIGNED_IN') {
        void verifySession(false);
      }
    });

    return () => {
      data.subscription.unsubscribe();
    };
  }, [verifySession]);

  const refreshLiveOps = useCallback(async () => {
    if (!isSupabaseConfigured || !adminEmail) return;
    setRefreshing(true);
    try {
      const next = await fetchLiveOpsState();
      setLiveOps(next);
      setLastPolledAtMs(Date.now());
      setOpsError(null);
    } catch (err) {
      setOpsError(
        err instanceof Error
          ? err.message
          : 'Failed to refresh Live Ops state from Supabase.',
      );
    } finally {
      setRefreshing(false);
    }
  }, [adminEmail]);

  useEffect(() => {
    if (!adminEmail) return;
    void refreshLiveOps();
    const timer = setInterval(() => {
      void refreshLiveOps();
    }, 5000);
    return () => clearInterval(timer);
  }, [adminEmail, refreshLiveOps]);

  const handleSignOut = async () => {
    if (!isSupabaseConfigured) return;
    await getSupabaseClient().auth.signOut();
    setAdminEmail(null);
    setAuthError(null);
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-[#0b0d12] text-[#9aa3b5] flex items-center justify-center text-sm">
        Verifying admin session…
      </div>
    );
  }

  if (!isSupabaseConfigured || !adminEmail) {
    return (
      <LoginPage
        initialError={authError}
        onAuthenticated={(email) => {
          setAuthError(null);
          setAdminEmail(email);
        }}
      />
    );
  }

  return (
    <div className="min-h-screen bg-[#0b0d12] text-[#f3f5f9]">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 py-5 space-y-5">
        {/* Top Header */}
        <header className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-3">
            <h1 className="text-xl font-bold tracking-tight">VaultDrop</h1>
            <span className="rounded-full bg-blue-600 px-2.5 py-0.5 text-[11px] font-semibold text-white">
              Admin Portal
            </span>
            <span className="text-xs text-[#6c7589] hidden sm:inline">
              Signed in as <strong className="text-[#9aa3b5]">{adminEmail}</strong>
            </span>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              disabled={refreshing}
              onClick={() => void refreshLiveOps()}
              className="rounded-lg border border-[#252a38] bg-[#191d28] hover:border-[#363e52] px-3 py-1.5 text-xs font-semibold text-[#f3f5f9] disabled:opacity-50 cursor-pointer"
            >
              {refreshing ? 'Refreshing…' : 'Refresh'}
            </button>
            <button
              type="button"
              onClick={() => void handleSignOut()}
              className="rounded-lg border border-[#252a38] bg-[#13161f] hover:border-[#363e52] px-3 py-1.5 text-xs font-semibold text-[#9aa3b5] hover:text-[#f3f5f9] cursor-pointer"
            >
              Sign Out
            </button>
          </div>
        </header>

        {/* Persistent Observability & Dead-Man Switch Strip */}
        <HealthStrip
          heartbeat={liveOps.heartbeat}
          lastPolledAtMs={lastPolledAtMs}
        />

        {opsError && (
          <div
            role="alert"
            className="rounded-xl border border-red-500/40 bg-red-500/10 px-4 py-2.5 text-xs text-red-200"
          >
            {opsError}
          </div>
        )}

        {/* 4-Tab Navigation */}
        <nav className="flex flex-wrap gap-1.5 border-b border-[#252a38] pb-3">
          {NAV_TABS.map((tab) => {
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`rounded-lg border px-4 py-2 text-xs font-semibold transition-colors cursor-pointer ${
                  active
                    ? 'border-blue-500 bg-blue-600 text-white'
                    : 'border-[#252a38] bg-[#13161f] text-[#9aa3b5] hover:border-[#363e52] hover:text-[#f3f5f9]'
                }`}
              >
                {tab.label}
              </button>
            );
          })}
        </nav>

        {/* Active Tab View */}
        <main>
          {activeTab === 'live_ops' && (
            <LiveOpsTab
              heartbeat={liveOps.heartbeat}
              activeRun={liveOps.activeRun}
              tiers={liveOps.tiers}
              settings={liveOps.settings}
              alerts={liveOps.alerts}
              recentCommands={liveOps.recentCommands}
              onRefresh={refreshLiveOps}
            />
          )}

          {activeTab === 'fulfillment' && (
            <FulfillmentTab
              settings={liveOps.settings}
              onCommandSent={refreshLiveOps}
            />
          )}

          {activeTab === 'accounting' && (
            <section className="rounded-xl border border-dashed border-[#252a38] bg-[#13161f] p-8 text-center space-y-2">
              <h2 className="text-base font-bold text-[#f3f5f9]">
                NZ IRD Accounting & Margin Calculator
              </h2>
              <p className="text-xs text-[#9aa3b5] max-w-xl mx-auto leading-relaxed">
                Scheduled for Task 8: NZ IRD period KPIs, rolling 12-month
                NZ$60,000 GST threshold meter, editable{' '}
                <code className="font-mono text-[#f3f5f9]">admin_settings</code>,
                Tier Margin Calculator, and 3 IRD CSV exports.
              </p>
            </section>
          )}

          {activeTab === 'audit_log' && (
            <section className="rounded-xl border border-dashed border-[#252a38] bg-[#13161f] p-8 text-center space-y-2">
              <h2 className="text-base font-bold text-[#f3f5f9]">
                Gift Audit Log
              </h2>
              <p className="text-xs text-[#9aa3b5] max-w-xl mx-auto leading-relaxed">
                Scheduled for Task 8: Searchable, paginated read-only{' '}
                <code className="font-mono text-[#f3f5f9]">gift_events</code>{' '}
                ledger filtered by @handle, vault run, phase, and date range.
              </p>
            </section>
          )}
        </main>
      </div>
    </div>
  );
}

export default App;
