-- Retire a price list instead of deleting it. ADDITIVE and nullable: NULL = in use (every list today).
-- A retired list is hidden from the "new quote" picker and from the customer list picker; customers and quotes that already
-- point at it keep it, and old quotes / invoices are untouched. Restoring clears the column.
-- The code reads this column tolerantly (missing column = no list is retired), so deploy order does not matter.
ALTER TABLE public.pricebooks ADD COLUMN IF NOT EXISTS retired_at timestamptz NULL;
COMMENT ON COLUMN public.pricebooks.retired_at IS 'Set when the list is retired (hidden from new quotes); NULL = in use. lib/price-list-admin.ts.';
