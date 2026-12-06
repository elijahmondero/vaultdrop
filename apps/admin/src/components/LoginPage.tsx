import { useState, type FormEvent } from 'react';
import {
  checkAdminMembership,
  getSupabaseClient,
  isSupabaseConfigured,
} from '../lib/supabase';

interface LoginPageProps {
  initialError?: string | null;
  onAuthenticated: (email: string) => void;
}

export function LoginPage({ initialError, onAuthenticated }: LoginPageProps) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const visibleError = error ?? initialError ?? null;

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!isSupabaseConfigured || submitting) return;

    const cleanEmail = email.trim();
    if (!cleanEmail || !password) {
      setError('Enter both email and password.');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const client = getSupabaseClient();
      const { data, error: authError } = await client.auth.signInWithPassword({
        email: cleanEmail,
        password,
      });

      if (authError || !data.user) {
        setError(authError?.message ?? 'Unable to sign in with these credentials.');
        return;
      }

      const allowed = await checkAdminMembership(data.user.id);
      if (!allowed) {
        await client.auth.signOut();
        setError(
          'Your account signed in, but is not on the public.admin_users allowlist. Ask the project owner to add your user_id.',
        );
        return;
      }

      onAuthenticated(data.user.email ?? cleanEmail);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : 'Unexpected sign-in failure.',
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-[#0b0d12] text-[#f3f5f9] flex items-center justify-center p-6">
      <div className="w-full max-w-md rounded-2xl border border-[#252a38] bg-[#13161f] p-7 shadow-2xl">
        <div className="flex items-center justify-between gap-3 mb-2">
          <div className="flex items-center gap-2.5">
            <h1 className="text-xl font-bold tracking-tight">VaultDrop</h1>
            <span className="rounded-full bg-blue-600 px-2.5 py-0.5 text-[11px] font-semibold text-white">
              Admin Portal
            </span>
          </div>
          <span className="text-[11px] font-medium text-[#6c7589]">RLS Protected</span>
        </div>

        <p className="text-xs text-[#9aa3b5] mb-6">
          Sign in with an allowlisted Supabase admin account to manage live vaults,
          fulfillment drops, and NZ IRD exports.
        </p>

        {!isSupabaseConfigured && (
          <div className="mb-5 rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200 leading-relaxed">
            <div className="font-semibold text-amber-300 mb-1">
              Supabase environment not configured
            </div>
            Set <code className="font-mono text-amber-100">VITE_SUPABASE_URL</code>{' '}
            and{' '}
            <code className="font-mono text-amber-100">VITE_SUPABASE_ANON_KEY</code>{' '}
            (see <code className="font-mono text-amber-100">apps/admin/.env.example</code>
            ) and rebuild before signing in.
          </div>
        )}

        {visibleError && (
          <div
            role="alert"
            className="mb-5 rounded-xl border border-red-500/40 bg-red-500/10 p-3.5 text-xs text-red-200 leading-relaxed"
          >
            {visibleError}
          </div>
        )}

        <form onSubmit={handleSubmit} className="space-y-4">
          <label className="block">
            <span className="block text-xs font-medium text-[#9aa3b5] mb-1.5">
              Admin Email
            </span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={!isSupabaseConfigured || submitting}
              placeholder="operator@example.com"
              className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2.5 text-sm text-[#f3f5f9] placeholder-[#6c7589] focus:border-blue-500 focus:outline-none disabled:opacity-50"
            />
          </label>

          <label className="block">
            <span className="block text-xs font-medium text-[#9aa3b5] mb-1.5">
              Password
            </span>
            <input
              type="password"
              required
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              disabled={!isSupabaseConfigured || submitting}
              placeholder="••••••••••••"
              className="w-full rounded-lg border border-[#252a38] bg-[#10131b] px-3 py-2.5 text-sm text-[#f3f5f9] placeholder-[#6c7589] focus:border-blue-500 focus:outline-none disabled:opacity-50"
            />
          </label>

          <button
            type="submit"
            disabled={!isSupabaseConfigured || submitting}
            className="w-full rounded-lg bg-blue-600 hover:bg-blue-500 disabled:bg-blue-600/40 disabled:cursor-not-allowed px-4 py-2.5 text-sm font-semibold text-white transition-colors cursor-pointer"
          >
            {submitting ? 'Signing in…' : 'Sign In to Admin Portal'}
          </button>
        </form>

        <p className="mt-5 text-[11px] text-[#6c7589] text-center">
          Static GitHub Pages build · Public anon key + Supabase Auth RLS only
        </p>
      </div>
    </div>
  );
}
