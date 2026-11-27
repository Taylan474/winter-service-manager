-- ============================================
-- Migration 003: Guests may no longer change street status history
-- ============================================
-- Before: every logged-in user (incl. role 'gast') could insert/update/DELETE
-- rows in street_status_entries. Now: read = all logged-in users,
-- write = admin + mitarbeiter, delete = admin only.
-- Safe to re-run. Works regardless of the existing policy names.
-- ============================================

ALTER TABLE public.street_status_entries ENABLE ROW LEVEL SECURITY;

-- Drop ALL existing policies on the table (names may differ in the live DB)
DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'street_status_entries'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.street_status_entries', pol.policyname);
  END LOOP;
END $$;

CREATE POLICY "street_status_entries_select"
  ON public.street_status_entries FOR SELECT TO authenticated
  USING (true);

CREATE POLICY "street_status_entries_insert_worker"
  ON public.street_status_entries FOR INSERT TO authenticated
  WITH CHECK (EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role::text IN ('admin', 'mitarbeiter')));

CREATE POLICY "street_status_entries_update_worker"
  ON public.street_status_entries FOR UPDATE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role::text IN ('admin', 'mitarbeiter')))
  WITH CHECK (EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role::text IN ('admin', 'mitarbeiter')));

CREATE POLICY "street_status_entries_delete_admin"
  ON public.street_status_entries FOR DELETE TO authenticated
  USING (EXISTS (SELECT 1 FROM public.users WHERE id = auth.uid() AND role::text = 'admin'));

-- Server-side functions (service role) keep full access
CREATE POLICY "street_status_entries_service"
  ON public.street_status_entries FOR ALL TO service_role
  USING (true) WITH CHECK (true);

-- Check: should list exactly these 5 policies
SELECT policyname, cmd FROM pg_policies WHERE tablename = 'street_status_entries' ORDER BY policyname;
