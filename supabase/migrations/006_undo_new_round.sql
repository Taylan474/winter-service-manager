-- ============================================
-- Migration 006: Undo "Neue Runde"
-- ============================================
-- Run this ONCE in the Supabase SQL Editor. Safe to re-run.
--
-- If "Neue Runde" was started by mistake, this puts the street back to the
-- previous round (e.g. back to "erledigt" with its times and team).
-- Only allowed while the new round has not been worked on yet
-- (status still "offen"). Work logs are not touched.
-- ============================================

CREATE OR REPLACE FUNCTION public.undo_new_round(
  p_street_id UUID,
  p_date DATE
) RETURNS INTEGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_round INTEGER;
  v_status TEXT;
  v_prev RECORD;
BEGIN
  IF NOT public.is_staff() THEN
    RAISE EXCEPTION 'Keine Berechtigung' USING ERRCODE = '42501';
  END IF;

  SELECT current_round, status::text INTO v_round, v_status
  FROM daily_street_status
  WHERE street_id = p_street_id AND date = p_date
  FOR UPDATE;

  IF v_round IS NULL OR v_round <= 1 THEN
    RAISE EXCEPTION 'Keine Runde zum Rückgängigmachen';
  END IF;

  IF v_status <> 'offen' THEN
    RAISE EXCEPTION 'Die neue Runde wurde schon bearbeitet';
  END IF;

  SELECT * INTO v_prev
  FROM street_status_entries
  WHERE street_id = p_street_id AND date = p_date AND round_number = v_round - 1;

  DELETE FROM street_status_entries
  WHERE street_id = p_street_id AND date = p_date AND round_number = v_round;

  UPDATE daily_street_status
  SET status = COALESCE(v_prev.status, 'erledigt'),
      started_at = v_prev.started_at,
      finished_at = v_prev.finished_at,
      assigned_users = COALESCE(v_prev.assigned_users, '{}'),
      current_round = v_round - 1,
      total_rounds = v_round - 1,
      changed_by = auth.uid(),
      updated_at = NOW()
  WHERE street_id = p_street_id AND date = p_date;

  RETURN v_round - 1;
END;
$$;

REVOKE ALL ON FUNCTION public.undo_new_round(UUID, DATE) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.undo_new_round(UUID, DATE) TO authenticated;

NOTIFY pgrst, 'reload schema';
