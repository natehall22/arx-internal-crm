# Imports (Jobber, signed documents)

> Read this when you touch: `lib/jobber-import/`, `lib/signed-import/`, `app/admin/import/*`, `app/api/admin/import/*`, `import_runs`.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Move signed documents (2026-11-11)

Settings → Move signed documents (`/admin/import/signed-documents`, owners only). `lib/signed-import/*`, routes under
`/api/admin/import/signed-docs`, migration `202611190010` (NOT applied). Docs: `docs/signed-documents-import.md`.

- **Reuses the Jobber import's tables, run helpers and matcher** (`import_runs.source = 'signed_docs'`; `matchExistingCustomer`,
  `matchFileNames`). Never a second matcher; customers are never created. Jobber's `listRuns/loadRun/openRun/startUndo` take a source.

- **ZIPs open in the browser** (fflate streaming, real byte counts, never trust headers); PDFs go straight to storage; the server re-hashes.

- **An imported document is read-only and never re-rendered.** `documents.sha256 / import_source / import_envelope_id` are
  immutable (trigger); duplicates are skipped by (org, sha256). Unmatched = `customer_id NULL` (the "Waiting for a customer" list).

- Known Redundancy (KR-54): customer rows are loaded for matching in `lib/signed-import/db.ts` beside the Jobber loaders
  (`loadCustomerNames`); one loader when either is next touched.

## Move from Jobber (2026-11-12)

Settings → Move from Jobber (`/admin/import/jobber`, owners only, `lib/jobber-import/access.ts`). Full write-up with Jobber
citations: `docs/jobber-import.md`. Migration `202611120040_jobber_import.sql` (NOT applied; after 0010/0020/0030/0060).

- **Pure:** `columns.ts` (file kinds, header aliases, mapping screen choices — add a new Jobber spelling there), `values.ts`
  (money, dates in the account's day/month order, line items "(qty, $total)", J-ID), `schedule.ts` (recurring job →
  seasons from Visits), `plan.ts` (the Check: items + counts + duplicates + problems per row), `files-match.ts`.
  **Server:** `db.ts` only (runs, files, check, `importBatch`, `undoBatch`, `recordDocuments`, `loadJobberHistory`).

- **Writers it uses (no second writer):** plans `createImportedServicePlan` (service-plans-db: PAUSED, no visits, or ended),
  properties `insertImportedProperty` (properties-db), invoices `insertImportedInvoice` (lib/invoices.ts), custom fields
  `saveDefinitionChange`, customer identity `matchExistingCustomer` (lib/customers.ts — the same rule as
  `findExistingCustomer`; change both together), files `uploadCustomerDocument` (lib/customer-document-upload.ts, now also
  the Documents card's upload).

- **Rows keep Jobber's id** (`import_source='jobber'`, `import_source_id`, unique per company) on customers, properties,
  service_plans, job_invoices, pricebook_items, custom_field_definitions. Re-runs update only rows still equal to what the
  last import wrote; linked customers of yours only get blanks filled.

- **No payment is ever made up.** Imported invoices carry Jobber's status/balance; money paid in Jobber =
  `job_invoices.paid_outside_cents` (imported rows only, CHECK). Every balance = total − payments − paid_outside:
  `invoicePaidCents` (lib/invoice-lines.ts) in `computeInvoiceBalance`, `getInvoiceWithDetails`, the invoice document and
  the Customer File invoices card; SQL `record_customer_invoice_payment` + `job_invoices_void_guard` (+ `voidInvoice`).
  New balance readers must use `invoicePaidCents`.

- **Undo** = SQL `import_undo_row` / `import_revert_row` (row still holds what was written, and no foreign key points at it —
  read from the catalog); newest import only. Quotes / one-off jobs are history on the run (`kind 'history'`), shown on the
  customer page "From Jobber" card (owners / managers / ops, never pricing-barred or field roles).

- **Lawn additions (2026-12-04):** visit-frequency column before the guess; crew = exactly one active crew name; price
  basis from billing type + billing frequency (unclear → blank, listed first); completed visits are NEVER made as visits
  (invoicing bills every completed service visit) — the last visit day is a `history` item; client notes stay a customer
  field (threads are deal-only); pilot of 20 clients + "Run all clients now" (same files, no duplicates); reconciliation
  table after Import; autopay customers get the existing save-card link. Card / bank numbers are emptied at upload
  (`scrubCardData`) and never mapped. Detail: `docs/jobber-import.md`.
