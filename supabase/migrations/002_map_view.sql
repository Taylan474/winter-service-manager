-- ============================================
-- Migration 002: Map view (Kartenansicht)
-- ============================================
-- Run this ONCE in the Supabase SQL Editor BEFORE deploying the frontend
-- that contains the map view. Safe to re-run (idempotent).
-- Existing app versions keep working (only new nullable columns).
-- ============================================

-- 1) Position + map note per location ("street" row = one Ort / Hauseingang)
ALTER TABLE public.streets ADD COLUMN IF NOT EXISTS lat DOUBLE PRECISION;
ALTER TABLE public.streets ADD COLUMN IF NOT EXISTS lng DOUBLE PRECISION;
-- Short hint shown on the map, e.g. "nur Salz", "nur Müllhaus"
ALTER TABLE public.streets ADD COLUMN IF NOT EXISTS map_note TEXT;

ALTER TABLE public.streets DROP CONSTRAINT IF EXISTS streets_lat_lng_check;
ALTER TABLE public.streets ADD CONSTRAINT streets_lat_lng_check CHECK (
  (lat IS NULL AND lng IS NULL)
  OR (lat BETWEEN -90 AND 90 AND lng BETWEEN -180 AND 180)
);

-- 2) Which cities appear in the map view + default map center.
--    A city is shown on the map when map_lat/map_lng are set.
ALTER TABLE public.cities ADD COLUMN IF NOT EXISTS map_lat DOUBLE PRECISION;
ALTER TABLE public.cities ADD COLUMN IF NOT EXISTS map_lng DOUBLE PRECISION;

-- Hof (Saale) and Selbitz (Oberfranken). Münchberg / Naila stay off the map.
UPDATE public.cities SET map_lat = 50.3135, map_lng = 11.9128 WHERE trim(name) = 'Hof';
UPDATE public.cities SET map_lat = 50.3170, map_lng = 11.7510 WHERE trim(name) = 'Selbitz';

-- Refresh PostgREST schema cache so the new columns are visible immediately
NOTIFY pgrst, 'reload schema';
