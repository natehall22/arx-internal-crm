-- Sisu photos (2026-12-31): one photo per person and one per prize, in a PRIVATE bucket.
-- ADDITIVE. APPLIED 2027-01-02 (owner approved). Until it runs the app shows no photos and an upload answers "not turned on yet".
-- It changes no existing row and no existing file. Needs 202612160100_sisu_contests.sql (sisu_store_items).
-- Undo: supabase/rollbacks/202612311100_sisu_photos_rollback.sql
BEGIN;
SET LOCAL lock_timeout = '5s';

-- The object's path in the private bucket, never a URL: '<org>/people/<user>-<stamp>.jpg', '<org>/prizes/<item>-<stamp>.jpg'.
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS sisu_photo_path text NULL;
ALTER TABLE public.sisu_store_items ADD COLUMN IF NOT EXISTS photo_path text NULL;

-- Not public, and NO storage policy on purpose: only the server (service role) reads, writes or lists it. The app's own routes check
-- sign-in and company, then send the picture. The server writes small JPEGs only.
INSERT INTO storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
VALUES ('sisu-photos', 'sisu-photos', false, 5242880, ARRAY['image/jpeg'])
ON CONFLICT (id) DO NOTHING;

-- Stop here if the bucket was already there and public, or if any storage rule for signed-in or signed-out people names it or names no
-- bucket at all (such a rule would open every bucket).
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM storage.buckets WHERE id = 'sisu-photos' AND public) THEN
    RAISE EXCEPTION 'Bucket sisu-photos is public. Nothing was changed.';
  END IF;
  IF EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = 'storage' AND tablename = 'objects' AND permissive = 'PERMISSIVE' AND NOT (roles <@ ARRAY['service_role']::name[])
      AND (coalesce(qual, '') || coalesce(with_check, '') LIKE '%sisu-photos%' OR coalesce(qual, '') || coalesce(with_check, '') NOT LIKE '%bucket_id%')
  ) THEN
    RAISE EXCEPTION 'A storage rule would open the sisu-photos bucket. Nothing was changed.';
  END IF;
END $$;
COMMIT;
