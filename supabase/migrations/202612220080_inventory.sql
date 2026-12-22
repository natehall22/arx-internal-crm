-- Inventory (2026-12-22, Nathan): items kept in stock with a manual on-hand count, a low-stock level and an optional usual vendor.
-- NOT APPLIED. Additive only: two new tables. Behind the company switch `inventory` (lib/org-features.ts, default OFF). Before this
-- is applied the screen says the database update is missing and the APIs answer 503.
--
-- Counts are typed by people only (no automatic use from jobs). Every count change keeps a history row (who, when, old -> new),
-- written by lib/inventory-db.ts, the ONE writer. Low stock -> a DRAFT purchase order through the existing PO writer
-- (savePoDraft); nothing here is sent. No cost columns (no money in this module).
-- Service role only (RLS on, no policies, no grants), like reminders: every read and write goes through the server routes.
-- Rollback: DROP TABLE public.inventory_count_changes; DROP TABLE public.inventory_items;
CREATE TABLE IF NOT EXISTS public.inventory_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  unit text NOT NULL DEFAULT 'each' CHECK (char_length(btrim(unit)) BETWEEN 1 AND 20),
  on_hand numeric(12, 2) NOT NULL DEFAULT 0 CHECK (on_hand >= 0),
  low_at numeric(12, 2) NULL CHECK (low_at IS NULL OR low_at >= 0),
  reorder_qty numeric(12, 2) NULL CHECK (reorder_qty IS NULL OR reorder_qty > 0),
  default_vendor_id uuid NULL REFERENCES public.vendors(id) ON DELETE SET NULL,
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  active boolean NOT NULL DEFAULT true,
  created_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS inventory_items_org ON public.inventory_items (org_id);

CREATE TABLE IF NOT EXISTS public.inventory_count_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES public.inventory_items(id) ON DELETE CASCADE,
  changed_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  old_count numeric(12, 2) NOT NULL,
  new_count numeric(12, 2) NOT NULL,
  note text NULL CHECK (note IS NULL OR char_length(note) <= 200),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS inventory_count_changes_org ON public.inventory_count_changes (org_id);
CREATE INDEX IF NOT EXISTS inventory_count_changes_item ON public.inventory_count_changes (item_id, created_at DESC);

ALTER TABLE public.inventory_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.inventory_count_changes ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.inventory_items FROM anon, authenticated;
REVOKE ALL ON public.inventory_count_changes FROM anon, authenticated;

COMMENT ON TABLE public.inventory_items IS 'Stock items with a manual count and low-stock level. Written only by lib/inventory-db.ts.';
COMMENT ON TABLE public.inventory_count_changes IS 'Every count change on an inventory item: who, when, old -> new. Append-only, written by lib/inventory-db.ts.';
