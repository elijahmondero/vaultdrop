import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

interface OrderCall {
  column: string;
  ascending: boolean;
}

interface QueryInvocation {
  table: string;
  orders: OrderCall[];
  range: [number, number] | null;
}

function createFakeSupabaseClient(invocations: QueryInvocation[]) {
  return {
    auth: {
      getUser: async () => ({ data: { user: null } }),
    },
    from(table: string) {
      const record: QueryInvocation = {
        table,
        orders: [],
        range: null,
      };
      invocations.push(record);

      const builder: Record<string, unknown> = {
        select: () => builder,
        eq: () => builder,
        gte: () => builder,
        lte: () => builder,
        ilike: () => builder,
        in: () => builder,
        order: (column: string, opts?: { ascending?: boolean }) => {
          record.orders.push({
            column,
            ascending: opts?.ascending ?? true,
          });
          return builder;
        },
        range: (from: number, to: number) => {
          record.range = [from, to];
          return builder;
        },
        then: (
          onFulfilled?: (val: { data: unknown[]; error: null; count: number }) => unknown,
          onRejected?: (err: unknown) => unknown,
        ) => Promise.resolve({ data: [], error: null, count: 0 }).then(onFulfilled, onRejected),
      };

      return builder;
    },
  };
}

describe('paginated Supabase queries deterministic id tie-breakers', () => {
  const invocations: QueryInvocation[] = [];

  beforeEach(() => {
    invocations.length = 0;
    vi.resetModules();
    vi.stubEnv('VITE_SUPABASE_URL', 'https://example.supabase.co');
    vi.stubEnv('VITE_SUPABASE_ANON_KEY', 'anon-test-key');
    vi.doMock('@supabase/supabase-js', () => ({
      createClient: () => createFakeSupabaseClient(invocations),
    }));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.doUnmock('@supabase/supabase-js');
  });

  it('adds deterministic .order("id") tie-breakers to all 5 fetchAccountingData queries', async () => {
    const { fetchAccountingData } = await import('../supabase.js');

    await fetchAccountingData({
      startIso: '2026-12-06T11:00:00.000Z',
      endIso: '2026-12-07T10:59:59.999Z',
      rolling12mStartIso: '2025-12-07T11:00:00.000Z',
    });

    expect(invocations).toHaveLength(5);

    // 1. giftsInPeriod
    expect(invocations[0]).toMatchObject({
      table: 'gift_events',
      orders: [
        { column: 'occurred_at', ascending: true },
        { column: 'id', ascending: true },
      ],
      range: [0, 999],
    });

    // 2. rolling12mGifts
    expect(invocations[1]).toMatchObject({
      table: 'gift_events',
      orders: [
        { column: 'occurred_at', ascending: true },
        { column: 'id', ascending: true },
      ],
      range: [0, 999],
    });

    // 3. payouts
    expect(invocations[2]).toMatchObject({
      table: 'winner_payouts',
      orders: [
        { column: 'created_at', ascending: true },
        { column: 'id', ascending: true },
      ],
      range: [0, 999],
    });

    // 4. runs
    expect(invocations[3]).toMatchObject({
      table: 'vault_runs',
      orders: [
        { column: 'started_at', ascending: true },
        { column: 'id', ascending: true },
      ],
      range: [0, 999],
    });

    // 5. operatingExpenses
    expect(invocations[4]).toMatchObject({
      table: 'operating_expenses',
      orders: [
        { column: 'incurred_on', ascending: false },
        { column: 'created_at', ascending: false },
        { column: 'id', ascending: false },
      ],
      range: [0, 999],
    });
  });

  it('adds secondary .order("id", { ascending: false }) to fetchGiftAuditLog', async () => {
    const { fetchGiftAuditLog } = await import('../supabase.js');

    await fetchGiftAuditLog({
      page: 2,
      pageSize: 50,
    });

    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toMatchObject({
      table: 'gift_events',
      orders: [
        { column: 'occurred_at', ascending: false },
        { column: 'id', ascending: false },
      ],
      range: [50, 99],
    });
  });
});
