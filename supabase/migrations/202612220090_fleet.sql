-- Fleet & equipment (2026-12-22, Nathan): vehicles, trailers, machines and tools in the ONE equipment list, plus one log table.
-- NOT APPLIED. Needs 202612220070_equipment.sql first. Additive only: nullable columns on equipment and one new table.
-- Behind the company switch `equipment` (default OFF). Before this is applied the Equipment screen keeps working as it does today
-- and the fleet parts (kind fields, crews, logs, problems) are hidden with a plain message; the crew page shows no fleet card.
--
-- Status is never typed by anyone (owner rule): it is worked out from these facts (lib/equipment.ts `fleetStatus`):
--   an open problem that says "can't use it" → Out of service; an open problem → Needs attention; service / registration /
--   insurance date, miles or hours reached → Service due; the assigned crew or person clocked in on a job today → Out on jobs;
--   assigned → Assigned; else In the shop.
-- Service role only (RLS on, no policies, no grants), like equipment / reminders. Every write goes through lib/equipment-db.ts or
-- lib/equipment-logs-db.ts (company-scoped, permission-checked, audited in ai_audit_log).
-- Rollback: DROP TABLE public.equipment_logs; ALTER TABLE public.equipment DROP COLUMN asset_kind, ... (every column added below).

ALTER TABLE public.equipment
  ADD COLUMN IF NOT EXISTS asset_kind text NULL CHECK (asset_kind IS NULL OR asset_kind IN ('vehicle', 'trailer', 'machine', 'tool')),
  ADD COLUMN IF NOT EXISTS plate text NULL CHECK (plate IS NULL OR char_length(plate) <= 20),
  ADD COLUMN IF NOT EXISTS vin text NULL CHECK (vin IS NULL OR char_length(vin) <= 40),
  ADD COLUMN IF NOT EXISTS registration_expires_on date NULL,
  ADD COLUMN IF NOT EXISTS insurance_expires_on date NULL,
  ADD COLUMN IF NOT EXISTS odometer integer NULL CHECK (odometer IS NULL OR odometer BETWEEN 0 AND 9999999),
  ADD COLUMN IF NOT EXISTS hour_meter numeric(9, 1) NULL CHECK (hour_meter IS NULL OR hour_meter >= 0),
  ADD COLUMN IF NOT EXISTS service_every_miles integer NULL CHECK (service_every_miles IS NULL OR service_every_miles BETWEEN 1 AND 1000000),
  ADD COLUMN IF NOT EXISTS service_every_hours integer NULL CHECK (service_every_hours IS NULL OR service_every_hours BETWEEN 1 AND 100000),
  ADD COLUMN IF NOT EXISTS last_service_odometer integer NULL CHECK (last_service_odometer IS NULL OR last_service_odometer >= 0),
  ADD COLUMN IF NOT EXISTS last_service_hours numeric(9, 1) NULL CHECK (last_service_hours IS NULL OR last_service_hours >= 0),
  -- The crew it is assigned to (the crews the schedule and the crew phone links use). A crew removed → back to unassigned.
  ADD COLUMN IF NOT EXISTS crew_sub_id uuid NULL REFERENCES public.sub_contractors(id) ON DELETE SET NULL,
  -- Task claims (one Task per piece, due item and due day / meter mark; same pattern as service_task_due_on).
  -- A machine's entry in the machine list (truck-sheet machines: hour-billed price-book items) so the crew page can match what a
  -- day's stops need against what the crew has.
  ADD COLUMN IF NOT EXISTS machine_item_id uuid NULL REFERENCES public.pricebook_items(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS service_task_key text NULL,
  ADD COLUMN IF NOT EXISTS registration_task_due_on date NULL,
  ADD COLUMN IF NOT EXISTS insurance_task_due_on date NULL;

CREATE INDEX IF NOT EXISTS equipment_crew ON public.equipment (org_id, crew_sub_id) WHERE active AND crew_sub_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.equipment_logs (
  -- The id may come from the phone (the crew outbox tap id), so a resend never makes a second row.
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  org_id uuid NOT NULL REFERENCES public.orgs(id) ON DELETE CASCADE,
  equipment_id uuid NOT NULL REFERENCES public.equipment(id) ON DELETE CASCADE,
  -- No money here on purpose (owner, 2026-12-22): no cost, vendor or receipt. Costs live in the company's accounting tool.
  kind text NOT NULL CHECK (kind IN ('service', 'repair', 'inspection', 'problem')),
  logged_on date NOT NULL,
  -- The odometer (miles) or hour meter (hours) at the time, when given.
  meter numeric(10, 1) NULL CHECK (meter IS NULL OR meter >= 0),
  note text NULL CHECK (note IS NULL OR char_length(note) <= 1000),
  -- A problem's evidence picture (one; files bucket, <org>/equipment/<piece>/<log id>.jpg). Never a receipt.
  photo_path text NULL CHECK (photo_path IS NULL OR char_length(photo_path) <= 300),
  -- A problem: can it still be used? false = Out of service until a repair closes it.
  can_use boolean NULL,
  resolved_at timestamptz NULL,
  resolved_by_log_id uuid NULL REFERENCES public.equipment_logs(id) ON DELETE SET NULL,
  task_id uuid NULL,
  -- Who: a signed-in person, or a crew through its phone link (no login).
  created_by uuid NULL REFERENCES public.users(id) ON DELETE RESTRICT,
  crew_sub_id uuid NULL REFERENCES public.sub_contractors(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (kind = 'problem' OR (can_use IS NULL AND resolved_at IS NULL AND photo_path IS NULL))
);

CREATE INDEX IF NOT EXISTS equipment_logs_piece ON public.equipment_logs (org_id, equipment_id, logged_on DESC);
CREATE INDEX IF NOT EXISTS equipment_logs_crew_day ON public.equipment_logs (org_id, crew_sub_id, logged_on) WHERE crew_sub_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS equipment_logs_open_problems ON public.equipment_logs (org_id, equipment_id) WHERE kind = 'problem' AND resolved_at IS NULL;

ALTER TABLE public.equipment_logs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.equipment_logs FROM anon, authenticated;

COMMENT ON TABLE public.equipment_logs IS 'Fleet & equipment history: service, repair, inspection, problem (no money). Written only by lib/equipment-logs-db.ts.';
