/**
 * What an `rpt_sales` row is (pure; no imports, so the report catalog and the server readers share it).
 *
 * "Sold" includes signed change orders (owner, Nathan 2026-12-22; migration 202612220700_rpt_sales_change_orders): each signed
 * change order is its own row with agreement_type 'change_order', carrying the signed DELTA (positive or negative) on the day it
 * was signed, credited to the deal's closer / setter. Such a row adds dollars to every Sold total and never adds a sale to any
 * count (sales, rankings by count, goals in sales, close rate, contests, heats). Before the migration the view has none.
 */
export const CHANGE_ORDER_SALE_TYPE = 'change_order'

/** A signed change order's row: dollars only, never a sale. */
export function isChangeOrderSaleRow(r: { agreement_type?: unknown }): boolean {
  return r.agreement_type === CHANGE_ORDER_SALE_TYPE
}
