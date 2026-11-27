-- ============================================
-- Migration 001: Work log activities (Schnee / Salz / Splitt)
-- ============================================
-- Run this ONCE in the Supabase SQL Editor BEFORE deploying the frontend
-- that writes the `activities` column.
-- Safe to re-run (idempotent).
-- ============================================

-- 1) New column: which activities were done in this work log entry.
--    Multiple values allowed (e.g. snow cleared AND salt spread).
ALTER TABLE public.work_logs
  ADD COLUMN IF NOT EXISTS activities TEXT[] NOT NULL DEFAULT '{}';

-- Only allow known values
ALTER TABLE public.work_logs
  DROP CONSTRAINT IF EXISTS work_logs_activities_check;
ALTER TABLE public.work_logs
  ADD CONSTRAINT work_logs_activities_check
  CHECK (activities <@ ARRAY['schnee', 'salz', 'splitt']::TEXT[]);

-- 2) Team work log RPC: add p_activities parameter.
--    The signature changes, so the old version must be dropped first
--    (otherwise Postgres keeps two overloads).
DROP FUNCTION IF EXISTS public.create_team_work_logs(UUID, DATE, TIME, TIME, UUID[], TEXT);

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
  FOREACH v_user_id IN ARRAY p_user_ids
  LOOP
    INSERT INTO work_logs (user_id, street_id, date, start_time, end_time, notes, activities)
    VALUES (v_user_id, p_street_id, p_date, p_start_time, p_end_time, p_notes, COALESCE(p_activities, '{}'))
    ON CONFLICT DO NOTHING;
  END LOOP;
END;
$$;

GRANT EXECUTE ON FUNCTION public.create_team_work_logs(UUID, DATE, TIME, TIME, UUID[], TEXT, TEXT[]) TO authenticated;

-- Refresh PostgREST schema cache so the new column/parameter is visible immediately
NOTIFY pgrst, 'reload schema';
