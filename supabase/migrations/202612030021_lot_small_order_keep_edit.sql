-- A lot's automatic small-order charge can have its amount changed by staff (money access + a reason). The sync must not put the price
-- book's amount back over that edit. This is a NEW function (lot_small_order_sync_v2): production already has 202612030011's
-- lot_small_order_sync, which restores the price book amount on every call, so it is left exactly as it is and the app calls v2.
-- Until THIS migration is applied the app falls back to its two-step sync, which keeps an edit (so edits are safe either way; v2 adds the
-- per-lot advisory lock). Apply BEFORE deploying the code that calls v2 if you want the locked version from the first minute.
-- v2 = the 0011 function with ONE change, in the UPDATE of an existing, un-invoiced charge: an edited one (reason set and amount different
-- from the price book's) keeps its amount; the price book's amount, label and tax still follow the item.
-- Additive (a new function). Apply after 202612030011. Rollback: DROP FUNCTION public.lot_small_order_sync_v2(uuid, uuid, uuid, numeric, integer, text, boolean, uuid).

SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.lot_small_order_sync_v2(
  p_org uuid, p_job uuid, p_item uuid,
  p_below numeric, p_price_cents integer, p_label text, p_taxable boolean, p_user uuid
) RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_total numeric;
  v_auto uuid;
  v_auto_invoice uuid;
  v_date date;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM production_jobs WHERE id = p_job AND org_id = p_org) THEN
    RAISE EXCEPTION 'lot_small_order_sync_v2: job is not in this company' USING ERRCODE = '42501';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pricebook_items WHERE id = p_item AND org_id = p_org) THEN
    RAISE EXCEPTION 'lot_small_order_sync_v2: item is not in this company' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_advisory_xact_lock(hashtextextended('lot_small_order:' || p_job::text || ':' || p_item::text, 0));

  SELECT COALESCE(SUM(qty), 0) INTO v_total FROM lot_work_lines
   WHERE org_id = p_org AND job_id = p_job AND item_id = p_item AND removed_at IS NULL AND auto_kind IS NULL;
  SELECT id, invoice_id INTO v_auto, v_auto_invoice FROM lot_work_lines
   WHERE org_id = p_org AND job_id = p_job AND item_id = p_item AND removed_at IS NULL AND auto_kind = 'small_order'
   ORDER BY created_at, id LIMIT 1;

  IF p_below IS NULL OR p_price_cents IS NULL OR v_total <= 0 OR v_total >= p_below THEN
    IF v_auto IS NOT NULL AND v_auto_invoice IS NULL THEN
      UPDATE lot_work_lines SET removed_at = now(), updated_at = now() WHERE id = v_auto AND invoice_id IS NULL AND removed_at IS NULL;
      RETURN 'removed';
    END IF;
    RETURN 'none';
  END IF;

  IF v_auto IS NULL THEN
    SELECT COALESCE(MIN(line_date), current_date) INTO v_date FROM lot_work_lines
     WHERE org_id = p_org AND job_id = p_job AND item_id = p_item AND removed_at IS NULL AND auto_kind IS NULL;
    INSERT INTO lot_work_lines (org_id, job_id, item_id, description, unit, qty, unit_price_cents, list_price_cents, taxable, line_date, added_by, auto_kind)
    VALUES (p_org, p_job, p_item, left(COALESCE(NULLIF(btrim(p_label), ''), 'Small order charge'), 200), 'each', 1, p_price_cents, p_price_cents, COALESCE(p_taxable, false), v_date, p_user, 'small_order');
    RETURN 'added';
  END IF;
  IF v_auto_invoice IS NULL THEN
    UPDATE lot_work_lines SET
      unit_price_cents = CASE WHEN price_reason IS NOT NULL AND list_price_cents IS NOT NULL AND unit_price_cents <> list_price_cents THEN unit_price_cents ELSE p_price_cents END,
      list_price_cents = p_price_cents,
      description = left(COALESCE(NULLIF(btrim(p_label), ''), 'Small order charge'), 200), taxable = COALESCE(p_taxable, false), updated_at = now()
     WHERE id = v_auto AND invoice_id IS NULL AND removed_at IS NULL;
    RETURN 'updated';
  END IF;
  RETURN 'billed';
END;
$$;

REVOKE ALL ON FUNCTION public.lot_small_order_sync_v2(uuid, uuid, uuid, numeric, integer, text, boolean, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.lot_small_order_sync_v2(uuid, uuid, uuid, numeric, integer, text, boolean, uuid) TO service_role;
