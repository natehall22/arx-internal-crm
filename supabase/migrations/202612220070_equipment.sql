-- Equipment (2026-12-22, Nathan): the company's equipment list, who has each piece now, and service reminders.
-- NOT APPLIED. Additive only: one new table. Behind the company switch `equipment` (lib/org-features.ts, default OFF), so no
-- company sees anything until an owner turns it on. Before this is applied the screen says the database update is missing and the
-- APIs answer 503; nothing else reads the table.
--
-- Rules live in lib/equipment.ts (pure) and lib/equipment-db.ts (the ONE writer, service client, audited in ai_audit_log).
--   holder_user_id NULL       = "In the shop".
--   service_due_on            = the next service day (a set date, or last service + service_every_days).
--   service_task_due_on / _id = the due day a Task (reminders) was already made for: the claim that keeps it to ONE Task per due day.
-- Service role only (RLS on, no policies, no grants), like reminders / reminder_changes: every read and write goes through the
-- server routes, which apply the company scope and the role rules (field roles see only what is assigned to them).
-- Users are deactivated, never deleted: user references are ON DELETE RESTRICT.
-- Rollback: DROP TABLE public.equipment;
CREATE TABLE IF NOT EXISTS public.equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  name text NOT NULL CHECK (char_length(btrim(name)) BETWEEN 1 AND 120),
  kind text NULL CHECK (kind IS NULL OR char_length(kind) <= 60),
  serial text NULL CHECK (serial IS NULL OR char_length(serial) <= 120),
  notes text NULL CHECK (notes IS NULL OR char_length(notes) <= 1000),
  holder_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  service_every_days integer NULL CHECK (service_every_days IS NULL OR service_every_days BETWEEN 1 AND 3650),
  service_due_on date NULL,
  last_serviced_on date NULL,
  service_assignee_user_id uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  service_task_due_on date NULL,
  service_task_id uuid NULL,
  active boolean NOT NULL DEFAULT true,
  created_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS equipment_org ON public.equipment (org_id);
CREATE INDEX IF NOT EXISTS equipment_holder ON public.equipment (org_id, holder_user_id) WHERE active;
CREATE INDEX IF NOT EXISTS equipment_service_due ON public.equipment (org_id, service_due_on) WHERE active AND service_due_on IS NOT NULL;

ALTER TABLE public.equipment ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.equipment FROM anon, authenticated;

COMMENT ON TABLE public.equipment IS 'Company equipment: who has it (NULL = in the shop) and service due dates. Written only by lib/equipment-db.ts.';
