-- "Sign in order" default on a saved form (2026-12-21, Nathan; reverses the 2026-11-11 "all at once, no order picker" decision).
-- Additive and nullable only. NOT applied by the builder.
--
--   signing_order  'serial' = the form opens with "Sign in order" switched on; 'parallel' or NULL = everyone at once (as before)
-- Written only by the saved-form routes (POST /api/signing/templates, PATCH /api/signing/templates/<id>), in the same write as the form; read by GET /api/signing/templates/<id> and POST /api/signing/requests.
-- The order a request was actually sent with stays on signature_requests.signing_order (already there since 202611200020).
--
-- Deploy: apply any time (before or after the code). Before it is applied a saved form keeps saving and sending as everyone at once;
-- saving a form with "Sign in order" on is refused with nothing written.
-- Rollback: ALTER TABLE public.signature_templates DROP COLUMN signing_order;

BEGIN;

ALTER TABLE public.signature_templates
  ADD COLUMN IF NOT EXISTS signing_order text NULL CHECK (signing_order IS NULL OR signing_order IN ('parallel', 'serial'));

COMMIT;
