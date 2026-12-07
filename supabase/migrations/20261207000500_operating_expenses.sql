-- Operating expenses ledger for NZ IRD deductible business costs (APIs, software, gear, utilities)

CREATE TABLE IF NOT EXISTS public.operating_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  incurred_on date NOT NULL,
  category text NOT NULL CHECK (
    category IN (
      'ai_api',
      'software_saas',
      'hardware_gear',
      'internet_power',
      'music_assets',
      'other'
    )
  ),
  vendor text NOT NULL,
  description text NOT NULL,
  currency text NOT NULL DEFAULT 'NZD' CHECK (currency IN ('NZD', 'USD')),
  original_amount numeric(12,2) NOT NULL CHECK (original_amount > 0),
  fx_nzd_per_usd numeric(10,4) NOT NULL DEFAULT 1.0000 CHECK (fx_nzd_per_usd > 0),
  amount_nzd numeric(12,2) NOT NULL CHECK (amount_nzd > 0),
  business_use_pct numeric(5,2) NOT NULL DEFAULT 100.00 CHECK (business_use_pct > 0 AND business_use_pct <= 100),
  deductible_nzd numeric(12,2) NOT NULL CHECK (deductible_nzd > 0),
  gst_included boolean NOT NULL DEFAULT false,
  invoice_ref text,
  notes text,
  created_by uuid REFERENCES auth.users(id),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_operating_expenses_incurred_on
  ON public.operating_expenses (incurred_on DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_operating_expenses_created_by
  ON public.operating_expenses (created_by);

ALTER TABLE public.operating_expenses ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON public.operating_expenses FROM anon;

DROP POLICY IF EXISTS admin_all_operating_expenses ON public.operating_expenses;
CREATE POLICY admin_all_operating_expenses
  ON public.operating_expenses
  FOR ALL
  TO authenticated
  USING ((SELECT private.is_admin()))
  WITH CHECK ((SELECT private.is_admin()));
