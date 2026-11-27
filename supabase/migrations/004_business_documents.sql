-- ============================================
-- Migration 004: Rechnungen & Angebote (own company design)
-- ============================================
-- company_profile     : ONE row with the company data printed on every document
--                       (address, bank, tax number ...). Filled in the app, never in code.
-- business_documents  : invoices ("rechnung") and offers ("angebot").
-- Admin only (RLS). Safe to re-run.
-- ============================================

CREATE TABLE IF NOT EXISTS public.company_profile (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  logo_text_invoice TEXT NOT NULL DEFAULT 'S.T.H',
  logo_text_offer TEXT NOT NULL DEFAULT 'S.T.H Selbitz',
  tagline TEXT DEFAULT '',
  owner_name TEXT DEFAULT '',
  short_name TEXT DEFAULT '',
  street TEXT DEFAULT '',
  postal_city TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  phone_office TEXT DEFAULT '',
  email TEXT DEFAULT '',
  website TEXT DEFAULT '',
  bank_name TEXT DEFAULT '',
  iban TEXT DEFAULT '',
  bic TEXT DEFAULT '',
  tax_office TEXT DEFAULT '',
  tax_number TEXT DEFAULT '',
  thank_you_text TEXT DEFAULT 'VIELEN DANK FÜR IHREN AUFTRAG!',
  default_tax_rate NUMERIC(5,2) NOT NULL DEFAULT 19.00,
  -- Lines added to every NEW invoice (one per line). {nr} = invoice number, {jahr} = year
  default_invoice_footer TEXT DEFAULT E'Geleisteter Zeitraum: \nAuftrag Nummer= {nr}/{jahr}\nInsgesamt fälliger Betrag für die Zahlungsperiode Ziel in 10 Werktagen',
  default_offer_intro TEXT DEFAULT 'Wir würden den Auftrag für die Wohnungsauflösung in der folgenden Wohnung übernehmen',
  next_invoice_number INTEGER NOT NULL DEFAULT 1,
  next_offer_number INTEGER NOT NULL DEFAULT 1,
  updated_at TIMESTAMPTZ DEFAULT NOW()
);

INSERT INTO public.company_profile (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

CREATE TABLE IF NOT EXISTS public.business_documents (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  doc_type TEXT NOT NULL CHECK (doc_type IN ('rechnung', 'angebot')),
  number INTEGER NOT NULL,
  doc_date DATE NOT NULL DEFAULT CURRENT_DATE,
  -- Recipient block (left, centered): first line bold italic, rest normal
  recipient_title TEXT DEFAULT '',
  recipient_address TEXT DEFAULT '',
  -- "FÜR:" block on invoices (person the work was done for)
  for_text TEXT DEFAULT '',
  -- Invoice rows: [{ "text": "...", "info": "a 40€/h", "amount": 200.0, "bold": false }]
  lines JSONB NOT NULL DEFAULT '[]'::jsonb,
  tax_rate NUMERIC(5,2) NOT NULL DEFAULT 19.00,
  other_amount NUMERIC(10,2),
  -- Offer texts
  intro TEXT DEFAULT '',
  body TEXT DEFAULT '',
  total_text TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'entwurf' CHECK (status IN ('entwurf', 'gesendet', 'bezahlt', 'angenommen', 'abgelehnt', 'storniert')),
  source_offer_id UUID REFERENCES public.business_documents(id) ON DELETE SET NULL,
  created_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ DEFAULT NOW(),
  updated_at TIMESTAMPTZ DEFAULT NOW(),
  UNIQUE (doc_type, number)
);

CREATE INDEX IF NOT EXISTS idx_business_documents_type_date ON public.business_documents (doc_type, doc_date DESC);

-- Atomically hand out the next number (no duplicates even if two people save at once)
CREATE OR REPLACE FUNCTION public.next_business_document_number(p_type TEXT)
RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_nr INTEGER;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM users WHERE id = auth.uid() AND role::text = 'admin') THEN
    RAISE EXCEPTION 'Nur Admins';
  END IF;
  IF p_type = 'rechnung' THEN
    UPDATE company_profile SET next_invoice_number = next_invoice_number + 1 WHERE id = 1
      RETURNING next_invoice_number - 1 INTO v_nr;
  ELSIF p_type = 'angebot' THEN
    UPDATE company_profile SET next_offer_number = next_offer_number + 1 WHERE id = 1
      RETURNING next_offer_number - 1 INTO v_nr;
  ELSE
    RAISE EXCEPTION 'Unbekannter Typ %', p_type;
  END IF;
  RETURN v_nr;
END;
$$;

GRANT EXECUTE ON FUNCTION public.next_business_document_number(TEXT) TO authenticated;

-- RLS: admin only
ALTER TABLE public.company_profile ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.business_documents ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS company_profile_admin ON public.company_profile;
CREATE POLICY company_profile_admin ON public.company_profile FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role::text = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role::text = 'admin'));

DROP POLICY IF EXISTS business_documents_admin ON public.business_documents;
CREATE POLICY business_documents_admin ON public.business_documents FOR ALL TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role::text = 'admin'))
  WITH CHECK (EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role::text = 'admin'));

NOTIFY pgrst, 'reload schema';
