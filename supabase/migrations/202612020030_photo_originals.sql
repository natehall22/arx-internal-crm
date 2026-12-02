-- APPLY BEFORE THE CODE (additive and nullable: safe on its own; without it photos save with no link to their original).
-- Claim evidence: an insurance job's photo keeps its ORIGINAL file (no resize, EXIF intact) beside the normal display copy.
-- photos.storage_path stays the display copy (every screen, thumbnail, the portal and the claim package read it);
-- original_path points at the original (same path when the original was small enough to be the display copy).
alter table photos add column if not exists original_path text;
