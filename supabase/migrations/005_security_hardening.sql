-- ============================================
-- Migration 005: Security hardening + remove role 'gast'
-- ============================================
-- Run this ONCE in the Supabase SQL Editor.
-- Safe to re-run (idempotent).
--
-- What it does:
--   1) Removes the role 'gast'. Only 'admin' and 'mitarbeiter' remain.
--      Existing 'gast' rows in public.users are deleted (they had no access
--      to the app anyway). Their login (auth.users) is NOT deleted here;
--      without a users row such a login can no longer read anything.
--   2) Reading data now requires being a team member (admin or mitarbeiter).
--      Before: every logged-in account could read everything, including
--      accounts created via public sign-up.
--      Billing data (customers, pricing, invoices, templates, snapshots) is
--      admin-only.
--   3) Database functions (RPCs) now check who calls them.
--   4) Functions are no longer callable by not-logged-in visitors (anon).
--
-- AFTER running this: turn OFF "Allow new users to sign up" in
-- Supabase -> Authentication -> Sign In / Providers, and deploy the
-- Edge Function supabase/functions/admin-users (see its README section).
-- ============================================


-- --------------------------------------------
-- 1) Helper functions
-- --------------------------------------------

CREATE OR REPLACE FUNCTION public.get_user_role(user_id UUID)
RETURNS TEXT
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT role::text FROM public.users WHERE id = user_id;
$$;

-- true when the current login is admin or mitarbeiter
CREATE OR REPLACE FUNCTION public.is_staff()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role::text IN ('admin', 'mitarbeiter')
  );
$$;

-- true when the current login is admin
CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS BOOLEAN
LANGUAGE sql
SECURITY DEFINER
STABLE
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.users
    WHERE id = auth.uid() AND role::text = 'admin'
  );
$$;

REVOKE ALL ON FUNCTION public.get_user_role(UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_staff() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.is_admin() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_user_role(UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_staff() TO authenticated;
GRANT EXECUTE ON FUNCTION public.is_admin() TO authenticated;


-- --------------------------------------------
-- 2) Remove role 'gast'
-- --------------------------------------------

-- Shows who gets removed (visible in the SQL editor result)
SELECT id, name, email FROM public.users WHERE role::text = 'gast';

DELETE FROM public.users WHERE role::text = 'gast';

-- No default role any more: every new user must get an explicit role
ALTER TABLE public.users ALTER COLUMN role DROP DEFAULT;

-- Replace the role check (works for TEXT and ENUM role columns)
DO $$
DECLARE
  con RECORD;
BEGIN
  FOR con IN
    SELECT conname FROM pg_constraint
    WHERE conrelid = 'public.users'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.users DROP CONSTRAINT %I', con.conname);
  END LOOP;
END $$;

ALTER TABLE public.users
  ADD CONSTRAINT users_role_check CHECK (role::text IN ('admin', 'mitarbeiter'));


-- --------------------------------------------
-- 3) Read access: team members only (admin-only for billing)
-- --------------------------------------------
-- Drops every SELECT policy on these tables (names in the live DB may differ)
-- and every FOR ALL policy that is open to everyone (USING true) for
-- logged-in users, then creates the new ones.

DO $$
DECLARE
  pol RECORD;
BEGIN
  FOR pol IN
    SELECT tablename, policyname FROM pg_policies
    WHERE schemaname = 'public'
      AND tablename IN (
        'users', 'cities', 'areas', 'streets', 'daily_street_status',
        'street_status_entries', 'work_logs', 'user_permissions', 'reports',
        'customers', 'pricing', 'invoice_templates', 'invoices',
        'invoice_items', 'snapshots'
      )
      AND (
        cmd = 'SELECT'
        OR (cmd = 'ALL' AND qual = 'true' AND NOT ('service_role' = ANY(roles)))
      )
  LOOP
    EXECUTE format('DROP POLICY %I ON public.%I', pol.policyname, pol.tablename);
  END LOOP;
END $$;

-- Team members (admin + mitarbeiter)
CREATE POLICY users_select_staff ON public.users
  FOR SELECT TO authenticated USING (public.is_staff() OR id = auth.uid());
CREATE POLICY cities_select_staff ON public.cities
  FOR SELECT TO authenticated USING (public.is_staff());
CREATE POLICY areas_select_staff ON public.areas
  FOR SELECT TO authenticated USING (public.is_staff());
CREATE POLICY streets_select_staff ON public.streets
  FOR SELECT TO authenticated USING (public.is_staff());
CREATE POLICY daily_street_status_select_staff ON public.daily_street_status
  FOR SELECT TO authenticated USING (public.is_staff());
CREATE POLICY street_status_entries_select_staff ON public.street_status_entries
  FOR SELECT TO authenticated USING (public.is_staff());
CREATE POLICY user_permissions_select_staff ON public.user_permissions
  FOR SELECT TO authenticated USING (public.is_staff());
CREATE POLICY reports_select_staff ON public.reports
  FOR SELECT TO authenticated USING (public.is_staff());

-- Work logs: own entries, admin sees all
CREATE POLICY work_logs_select_own_or_admin ON public.work_logs
  FOR SELECT TO authenticated
  USING ((user_id = auth.uid() AND public.is_staff()) OR public.is_admin());

-- Billing: admin only
CREATE POLICY customers_select_admin ON public.customers
  FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY pricing_select_admin ON public.pricing
  FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY invoice_templates_select_admin ON public.invoice_templates
  FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY invoices_select_admin ON public.invoices
  FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY invoice_items_select_admin ON public.invoice_items
  FOR SELECT TO authenticated USING (public.is_admin());
CREATE POLICY snapshots_select_admin ON public.snapshots
  FOR SELECT TO authenticated USING (public.is_admin());

-- Writing own work logs also requires being a team member
DROP POLICY IF EXISTS work_logs_insert_own ON public.work_logs;
CREATE POLICY work_logs_insert_own ON public.work_logs
  FOR INSERT TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.is_staff());

DROP POLICY IF EXISTS work_logs_update_own ON public.work_logs;
CREATE POLICY work_logs_update_own ON public.work_logs
  FOR UPDATE TO authenticated
  USING (user_id = auth.uid() AND public.is_staff())
  WITH CHECK (user_id = auth.uid() AND public.is_staff());


-- --------------------------------------------
-- 4) RPCs with permission checks
-- --------------------------------------------

-- Team work logs: caller must be a team member, and every user in the
-- list must be a team member as well.
CREATE OR REPLACE FUNCTION public.create_team_work_logs(
  p_street_id UUID,
  p_date DATE,
  p_start_time TIME,
  p_end_time TIME,
  p_user_ids UUID[],
  p_notes TEXT DEFAULT NULL,
  p_activities TEXT[] DEFAULT '{}'
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_user_id UUID;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Keine Berechtigung' USING ERRCODE = '42501';
  END IF;

  IF EXISTS (
    SELECT 1 FROM unnest(p_user_ids) AS uid
    WHERE NOT EXISTS (
      SELECT 1 FROM users u
      WHERE u.id = uid AND u.role::text IN ('admin', 'mitarbeiter')
    )
  ) THEN
    RAISE EXCEPTION 'Unbekannter Mitarbeiter in der Liste' USING ERRCODE = '42501';
  END IF;

  FOREACH v_user_id IN ARRAY p_user_ids
  LOOP
    INSERT INTO work_logs (user_id, street_id, date, start_time, end_time, notes, activities)
    VALUES (v_user_id, p_street_id, p_date, p_start_time, p_end_time, p_notes, COALESCE(p_activities, '{}'))
    ON CONFLICT DO NOTHING;
  END LOOP;
END;
$$;

-- New round: caller must be a team member. changed_by is always the caller.
CREATE OR REPLACE FUNCTION public.start_new_round(
  p_street_id UUID,
  p_date DATE,
  p_user_id UUID
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_current_round INTEGER;
  v_new_round INTEGER;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Keine Berechtigung' USING ERRCODE = '42501';
  END IF;

  SELECT COALESCE(MAX(round_number), 0) INTO v_current_round
  FROM street_status_entries
  WHERE street_id = p_street_id AND date = p_date;

  v_new_round := v_current_round + 1;

  INSERT INTO street_status_entries (
    street_id, date, round_number, status, changed_by
  ) VALUES (
    p_street_id, p_date, v_new_round, 'offen', auth.uid()
  );

  UPDATE daily_street_status
  SET status = 'offen',
      current_round = v_new_round,
      total_rounds = v_new_round,
      started_at = NULL,
      finished_at = NULL,
      assigned_users = '{}',
      changed_by = auth.uid(),
      updated_at = NOW()
  WHERE street_id = p_street_id AND date = p_date;

  RETURN v_new_round;
END;
$$;

-- Sync after deleting work logs: caller must be a team member.
-- (First created by scripts/add-team-work-log-function.sql.)
CREATE OR REPLACE FUNCTION public.sync_street_status_after_delete(
  p_street_id UUID,
  p_date DATE
)
RETURNS void
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_remaining_user_ids UUID[];
  v_status_id UUID;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Keine Berechtigung' USING ERRCODE = '42501';
  END IF;

  SELECT ARRAY_AGG(DISTINCT user_id) INTO v_remaining_user_ids
  FROM work_logs
  WHERE street_id = p_street_id AND date = p_date AND user_id IS NOT NULL;

  SELECT id INTO v_status_id
  FROM daily_street_status
  WHERE street_id = p_street_id AND date = p_date;

  IF v_status_id IS NULL THEN
    RETURN;
  END IF;

  IF v_remaining_user_ids IS NULL OR array_length(v_remaining_user_ids, 1) IS NULL THEN
    UPDATE daily_street_status
    SET status = 'offen',
        assigned_users = '{}',
        started_at = NULL,
        finished_at = NULL,
        current_round = 1
    WHERE id = v_status_id;

    DELETE FROM street_status_entries
    WHERE street_id = p_street_id AND date = p_date;
  ELSE
    UPDATE daily_street_status
    SET assigned_users = v_remaining_user_ids
    WHERE id = v_status_id;

    UPDATE street_status_entries
    SET assigned_users = (
      SELECT COALESCE(ARRAY_AGG(uid), '{}')
      FROM unnest(assigned_users) AS uid
      WHERE uid = ANY(v_remaining_user_ids)
    )
    WHERE street_id = p_street_id AND date = p_date;
  END IF;
END;
$$;

-- Backup helper: admin only (the backup script uses the service role)
CREATE OR REPLACE FUNCTION public.get_public_tables()
RETURNS TABLE(table_name TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF auth.role() <> 'service_role' AND NOT public.is_admin() THEN
    RAISE EXCEPTION 'Keine Berechtigung' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT tablename::TEXT FROM pg_tables
    WHERE schemaname = 'public' ORDER BY tablename;
END;
$$;

-- Not callable without login
REVOKE ALL ON FUNCTION public.create_team_work_logs(UUID, DATE, TIME, TIME, UUID[], TEXT, TEXT[]) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.start_new_round(UUID, DATE, UUID) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.sync_street_status_after_delete(UUID, DATE) FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.get_public_tables() FROM PUBLIC, anon;
REVOKE ALL ON FUNCTION public.next_business_document_number(TEXT) FROM PUBLIC, anon;

GRANT EXECUTE ON FUNCTION public.create_team_work_logs(UUID, DATE, TIME, TIME, UUID[], TEXT, TEXT[]) TO authenticated;
GRANT EXECUTE ON FUNCTION public.start_new_round(UUID, DATE, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.sync_street_status_after_delete(UUID, DATE) TO authenticated;
GRANT EXECUTE ON FUNCTION public.get_public_tables() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.next_business_document_number(TEXT) TO authenticated;

NOTIFY pgrst, 'reload schema';


-- --------------------------------------------
-- 5) Check: policies that still allow everyone to read.
--    Should return NO rows for 'authenticated' / 'public'.
-- --------------------------------------------
SELECT tablename, policyname, cmd, roles, qual
FROM pg_policies
WHERE schemaname = 'public'
  AND qual = 'true'
  AND NOT ('service_role' = ANY(roles))
ORDER BY tablename, policyname;
