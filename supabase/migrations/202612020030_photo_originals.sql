-- Claim evidence: an insurance job's photo keeps its ORIGINAL file (no resize, EXIF intact) beside the normal display copy.
-- photos.storage_path stays the display copy (every screen, thumbnail, the portal and the claim package read it);
-- original_path points at the original (same path when the original was small enough to be the display copy).
-- Additive and nullable; the code saves photos without it until this is applied.
alter table photos add column if not exists original_path text;
