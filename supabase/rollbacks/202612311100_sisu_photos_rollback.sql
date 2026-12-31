-- Undo 202612311100_sisu_photos.sql. The app works without it (no photos, uploads answer "not turned on yet").
-- The photos added since then stop showing. Their FILES are not deleted here: Supabase refuses to delete a bucket or its files from SQL.
-- Afterwards empty and delete the private bucket `sisu-photos` in Supabase > Storage. It stays private until then.
BEGIN;
SET LOCAL lock_timeout = '5s';
ALTER TABLE public.users DROP COLUMN IF EXISTS sisu_photo_path;
ALTER TABLE public.sisu_store_items DROP COLUMN IF EXISTS photo_path;
COMMIT;
