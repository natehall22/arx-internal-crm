# Purchase orders and supplier ordering

> Read this when you touch: `lib/purchase-orders*.ts`, `lib/pdf/purchase-order.ts`, `lib/suppliers/`, `supplier_orders`, `vendors`, `/po/[token]`, ABC Supply.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Supplier ordering by API (ABC Supply) — 2026-10-23

Built on the single send door in `lib/suppliers/send-order.ts`; **OFF by default** (env `SUPPLIER_API_ORDERING`, `orgs.supplier_api_ordering_enabled`, per-supplier switch), sandbox first, second owner approves orders over the limit or of unknown size, one attempt and never an auto-retry, only first orders (no API revise/cancel), append-only `supplier_api_events`. **Never call ABC's Pricing API or compare ABC prices with other suppliers — their Terms forbid it** (test-enforced). Setup and gaps: `docs/abc-supply-connector.md`.

## Purchase orders (2026-11-12) — one PO system, roofing materials are one kind

General POs to any vendor/sub for any trade, on a job or a service visit (`work_orders`). They are the SAME rows as the roofing material order: `supplier_orders.kind` = `materials` (the old flow, unchanged, golden-tested in `purchase-orders-roofing-golden.test.ts`) or `general`. Every materials reader (`lib/supplier-orders.ts`, `job-catch-up-db.ts`, the `received` route) filters to `kind = 'materials'`; `vendor_type = 'sub'` vendors are never offered as material suppliers. Migration `202611120090_purchase_orders.sql` (NOT applied; additive).

- **Vendors = the existing `vendors` table** (Settings → Vendors): `vendor_type` supplier | sub | both, email, phone, contact, default `trades`, optional `sub_contractor_id`. Creation stays owner-only.

- **Rules/DB/PDF:** pure `lib/purchase-orders.ts` (money in integer cents, `derivePoStatus`), server `lib/purchase-orders-db.ts`, PDF `lib/pdf/purchase-order.ts` (the roofing PDF renderer is untouched). PO number = `<job or visit number>-<letter>` (same scheme as materials). One PO per vendor per job/visit.

- **Status** draft → sent → acknowledged → partially_received → received → billed (+ cancelled) is DERIVED and written only by `refreshPoStatus`.

- **Sending** goes through the same door as supplier orders (`sendOrderToSupplier`, allow-listed in `supplier-send-door.test.ts`): preview token must match what the person saw, explicit confirm for a re-send, one in flight per PO, PDF stored, a failure marks nothing sent. Vendors on the supplier API are refused here (email only). "I sent it myself" records a manual send. Nothing automatic ever sends.

- **Vendor confirm link** `/po/<token>` (public, `lib/public-paths.ts`): random token, only its SHA-256 is stored, 90 days, rotated per send, reset on revision, rate-limited; it can only mark "I have this order".

- **Vendor bills** (`purchase_order_bills`) write the job cost ledger ONLY through `addJobCostLine` (`lib/job-cost-ledger.ts`, source `vendor_bill`, unique `purchase_order_bill_id` = no doubling; born unapproved, not in the commission base). A bill over the PO total, or money already typed on the job for that vendor, asks first. Bill-sourced lines cannot be edited or deleted from the cost-lines routes; void the bill on the order (`voidPoBill` archives that cost line with the same soft delete the cost list uses, status `archived` + `deleted_at`). Each bill sheet sends a `clientKey`, so a double tap records once; the over-the-order check is repeated after the insert. A visit with no job records the bill on the PO only (`job_cost_lines.job_id` stays NOT NULL).

- **Gaps:** bill file upload is job POs only (reuses cost-attachments); no budget/cost-code system beyond `cost_type`; vendor logo is not on the PO PDF.

## Nail lines on the materials order (2026-12-09, Nathan)

`coil_nails` (Roofing nails, coil) and `cap_nails` (Button cap nails) are normal Order lines in `buildMaterialsOrderList`: boxes = ceil(sold squares incl. waste ÷ squares per box), qty "N box(es)", math in the detail. Rates are `orgs.settings.materialsOrder.{coilNailSqPerBox,capNailSqPerBox}` (defaults 20 / 15), read by `resolveMaterialsCoverageOverrides`, written only by the `materials_coverage` save in `/api/admin/settings` through `mergeOrgSettings` at path `['materialsOrder']`. A sent PO whose lines now include these shows "Changed since sent" (line hash differs); nothing is re-sent automatically. ABC API sends need an item-map row for each new line key.
