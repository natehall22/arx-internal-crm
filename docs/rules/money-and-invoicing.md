# Money: commission base, collection, sales tax, invoices, payments, QuickBooks

> Read this when you touch: `lib/job-commission-base.ts`, `lib/job-collection.ts`, `lib/sales-tax*.ts`, `lib/invoices.ts`, `lib/invoice-*.ts`, `lib/job-invoice-tax.ts`, `lib/service-billing*.ts`, `lib/hourly-billing*.ts`, `lib/job-payment-record.ts`, `lib/online-payments/`, `lib/stripe/`, `lib/quickbooks/`, `lib/funding/`, `components/funding/`, `app/api/webhooks/stripe`, `/pay/[token]`, `job_payments` / `job_invoices` SQL.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Core rules for this area (moved verbatim from the old CLAUDE.md "Key Rules — Never Violate")

- **Commission/OPP base = signed contract + signed change orders + issued lot-work extras (builder developments, Nathan 2026-11-30), minus SALES TAX only (Nathan's rule, 2026-10-22).** The dealer/lender fee is a profit-side cost and is NEVER deducted from the base. Lot-work extras = ISSUED lot-work invoices before tax (`lot_work_lines`; drafts and void never); they move the base only, never `sale_amount`; re-synced by `syncLotExtrasCommissionBase` when such an invoice is issued or voided (`lib/invoices.ts`), payroll follows through the commission-change lines. Extras only reach the base on a job that HAS a base (priced by a signed contract or a first signed change order); an unpriced lot job has no base, so its extras earn nothing (by design until Nathan decides otherwise). `lib/job-commission-base.ts` is the single source; a test fails if a fee ever reduces it. Its signed change orders come from the view `rpt_signed_change_orders` (migration 202612220700; before it, `job_change_orders` status `completed`, the same rows), the definition Sold (`rpt_sales`) also reads.

- **A lead never rewrites a sold deal's people (2026-12-26).** A lead's setter / closer reaches its deals, their projects and its booked visits only through `lib/lead-credit-sync.ts`: only the person changed in that save, only that field, open deals only. Sold (a completed sale agreement or a live job) = written by `saveDealSaleCredit` alone, by an owner with a reason. A logged visit result credits an open deal unless someone set its credit by hand. `syncCloserAttributionDownstream` takes one deal, never a lead. Guard: `lib/__tests__/lead-credit-sync.test.ts`.
- **Money inputs (2026-10-21, Nathan's call).** (1) Commission base = sale amount = signed contract total + signed change orders; ONE writer, `lib/job-commission-base.ts` (`syncJobSaleAndCommissionBase`), called at contract signing, CO signing, ops job create, repair-contract job create and financial-source. Nobody types it; no dealer-fee deduction; `commission_pre_tax_subtotal` is retired (cleared). (2) "Paid in full / collected" is ONE rule, `lib/job-collection.ts`: payments (non-pending) within $0.05 of `sale_amount`, or a super admin forced it via `POST /api/ops/jobs/[id]/force-paid` (reason required; `close_balance_by/_at` + `payroll_override_audit` 'force_paid_in_full'). A legacy `allow_close_with_balance` with no `close_balance_by` does NOT count. (3) Sale credit (closer = `opportunities.owner_user_id`, setter = `setter_user_id`, self-gen = `is_self_generated`) is confirmed on the contract screen and written only by `lib/deal-sale-credit.ts`; after a sale agreement is signed only a super admin may change it, with a reason ('sale_credit_change' audit). (4) Super admin = owner = `users.is_super_admin`, checked only via `isSuperAdmin()` in `lib/super-admin.ts`; a DB trigger stops anyone but the server setting it.
- **A paid, completed job moves to Collected on the server (2026-12-27)**, ONE function `collectIfPaid` (`lib/job-collect.ts`), called by the payment writer (`recordJobPayment`, webhook included) and when a job becomes Complete (job PATCH, the sub's job PATCH); no page does it. Payments only (a forced close stays `force-paid`); "paid" is checked again after the move and undone if Undo payment landed at the same instant; a sub's list still shows the job (as complete, for the link grace); only a `complete` job moves (never cancelled); a job a person moved out of Collected stays until someone marks it Collected again (read from the job history; Undo payment writes no history line, so paying again collects it). A failure never fails the payment or the completion. Not covered: a job that becomes paid another way (a lower sale amount, a time & materials invoice issued or voided after the money) waits for the next payment or the Mark collected button; jobs already complete and paid were not back-filled.

## Sales tax (2026-11-10)

- **ONE calculation: `lib/sales-tax.ts`** (`computeSalesTax`; `computeDocumentSalesTax` for company defaults). Proposals go through `computeProposalTotals` (`lib/proposal-pricing-visibility.ts`, screen AND server save), invoices through `recalculateInvoiceTotals` → `computeCustomerSalesTax` (`lib/sales-tax-server.ts`) and service plans the same. Never multiply a rate anywhere else.

- **Rounding:** once per document per rate, half-up to the cent; one rate + every line taxable = the original proposal formula (golden: `lib/__tests__/sales-tax.test.ts`, 10 real ARX proposals + 5,000 random).

- **Settings** `orgs.settings.salesTax` = `{ enabled, rates[{id,name,percent,active}], defaultRateIds }`, owners only, ONE writer `saveSalesTaxSettings` (mergeOrgSettings path ['salesTax']; refused until migration 202611110040). **No `salesTax` key = original behaviour** (one typed rate per quote starting at 8.25%, every line taxed; invoices untaxed) — that is ARX today. New companies are seeded set up with no rates. **`enabled: false` = the proposal builder shows nothing about tax** (no picker, Taxable box or tax row; owner 2026-12-23, for a company whose prices already include it): the total is the price as typed, no tax is recorded, so commission is figured on the full total. A quote SENT before the switch keeps its saved rates (`keptTaxRates`: builder, server save and `/q`); an unsent one loses them only after the builder shows the old and new total. `billsTax` decides every "+ tax".

- **Documents keep a snapshot** (`proposals.tax_lines`, `job_invoices.tax_lines`, `[{id,name,percent,amount_cents}]`); `tax_amount` stays the sum, so the commission base (contract + COs − `proposals.tax_amount`) is unchanged. Legacy quotes (no snapshot) stay legacy when edited. Only rate IDS come from the browser; the server recomputes rate quotes.

- **Invoice tax is on top of `sale_amount`** (which is the tax-included contract and never includes invoice tax): contract-balance checks use pre-tax invoiced amounts (`getTotalInvoicedCentsForJob`); paid-in-full adds invoice tax to what must be collected via `evaluateJobCollection({ invoiceTaxCents })`, loaded by `loadInvoiceTaxCentsByJob` (`lib/job-invoice-tax.ts`) — wired into the job page summary, banners, ops board + catch-up chip, ops dashboard, both payroll eligibility paths + waiting text, the payroll worksheet and the profit tracker balance. `invoice-tax-collection.test.ts` fails if any `evaluateJobCollection` call omits it. 0 for ARX.

- **Taxable:** quote line override ?? price-book `is_taxable` ?? true; invoice lines are taxed ONLY when marked (contract/deposit/balance lines are tax-included). Exempt customers (`customers.tax_exempt`, billing staff only, certificate = a customer document) get no tax rows.

## Sales tax leftovers (from Known Redundancy, now KR-36)

**Known Redundancy additions (2026-11-10, sales tax):** (KR-36) ~~The estimates tool~~ **DELETED 2026-12-02 (branch `chore/delete-estimates-tool`, owner-approved; prod had 0 rows in `estimates`, `estimate_lines`, `estimate_line_items`).** Gone: `app/estimates`, `/api/estimates*`, `components/EstimateBuilder.tsx`, `lib/calculations.ts`, `lib/pdf/ProposalPDF.tsx`, `/api/ai/scope`, `/api/ai/sanity-check`, `lib/estimate-line-fields.ts`, `lib/required-adders.ts`, the Estimate types, the Create Estimate / Estimates card on the project page, and the estimate fallback in `SoldScopeCard`. **Tables left for a later drop (owner approval needed): `estimates`, `estimate_lines`, `estimate_line_items`** (and the `production_jobs.accepted_estimate_id` column, now unread). **2026-12-02 (owner): the roof measure "Generate estimate" button now makes a DRAFT QUOTE** (`proposals` + `proposal_line_items`, status draft, owner = the rep, on the deal; shows in Pipeline → Quotes) through THE proposal writer `createProposal` (`lib/proposals/create-proposal.ts`, moved out of `POST /api/proposals/builder` unchanged; the builder POST calls it too — never insert a proposal elsewhere). The drawing is saved first as a `roof_measurements` row through THE measurement writer `saveRoofMeasurement` (`lib/roof-measurement-save.ts`, moved out of `POST /api/measurements` unchanged; same checks as Save: confirmed pitch, reviewed outlines) and its id stored on the quote (`proposals.roof_measurement_id`). Lines = the AI's price-book matches (by offered id, or by name text of 3+ characters matching exactly ONE item; a matched item is priced by the price book in its own unit — an AI unit that differs drops the link, keeps the AI price and is flagged; unmatched and $0 lines are flagged) or the math-only fallback; squares from the drawing (`measured_squares`, `sold_waste_percent`, `sold_squares`, `recommended_order_squares`); tax = company default rates via `proposalSalesTaxFields`, else the builder's starting 8.25% via `legacyProposalMoneyFields` (both `computeProposalTotals`); customer from the deal through `quoteCustomerFromOpportunity` (`lib/proposals/customer-from-opportunity.ts`, shared with the builder screen). One quote per drawing: `proposals.estimate_source_key` (sha-256 of deal + sections + options, unique per org); a second tap opens the existing quote without saving a measurement or calling the AI. **Proposal numbers** come from SQL `next_proposal_number` (per-company counter `proposal_number_counters`, starts at the company's highest P-<n>; `nextProposalNumber` in create-proposal.ts falls back to highest + 1 before the migration); prod had 7 numbers used twice at ARX (2026-12-02), so no unique index. All in migration `202612020120` (NOT applied, additive). **An existing quote shows ONE drawing** in the builder: its own measurement (`loadQuoteMeasurements` in `lib/proposal-builder-measurement.ts`: stored `roof_measurement_id`, else the deal measurement whose squares equal the quote's, else — quote saved without squares — the newest, as before) and its own squares (`proposals.measured_squares` wins, `lib/proposals/builder-squares.ts`) in the banner, "Based on" and cap bundles. A newer completed measurement is only OFFERED ("Newer measurement (X sq) — Use it"); tapping re-bases squares + cap lines (`rebaseCapLines`) in the screen and the next save stores it (PUT validates the id: this company, this deal). Nothing changes without the tap. The response keeps the page's old shape (overhead 0) plus `proposal_url`; the page sends the drawing (`measurements`) and opens the quote in the builder (`?proposal_id&opportunity_id&measurement_id&squares`). The old "linked project required" check is gone. Nothing writes `estimates` / `estimate_lines` now, so the tables can be dropped once the owner approves. `orgs.settings.pricing.default_tax_rate` (ARX = 7) was never read; its box is gone, the value is left in place. Percentage line items lose `price_type` on reload (not stored on `proposal_line_items`; only `unit = 'percent'` survives) — pre-existing.

## Hourly billing — time & materials (2026-11-12)

Switch `hourlyBilling` (`ORG_FEATURE_DEFS`, **default OFF**; lawn_landscape profile ON; ARX unchanged). Migration
`202611120030_hourly_billing.sql` (NOT applied; after 202611110060; DB test `supabase/tests/run-hourly-billing.sh`). Rules
`lib/hourly-billing.ts` (pure, client-safe); DB + **ONE writer** `lib/hourly-billing-db.ts` → SQL `approve_billed_time`;
doors `lib/hourly-billing-access.ts` (bill = money:record; job setup = `jobs:edit`; rules = owners).

- **What is billed by the hour:** a job with `production_jobs.billing_mode = 'time_materials'` (+ `estimated_hours`, labor rate =
  `hourly_rate_item_id`, a price-book item with unit `hour`) — set on the job page "Billing" card (`JobHourlyCard`; "By the
  hour" prefills the estimate + rate from the job's quote hour lines, `is_labor` items first) — or a visit of a plan billed
  `per_hour` (plan price = the hourly labor rate as of the visit's day, `planPriceOn`; Ready to bill lists it as "billed by the
  hour"). "Per hour" is offered / accepted only while the switch is on (`billingBasisChoices`, `hourlyBasisRefusal`).

- **Rules** `orgs.settings.hourlyBilling` (owners, Settings → Hourly billing, `/api/admin/hourly-billing`, mergeOrgSettings path
  ['hourlyBilling']; top-level writes refused, the generic settings save strips it): rounding none | up15 | nearest15 (per
  person, or once for the crew, once per machine); minimum hours per visit (labor total and each machine; never invents labor);
  drive time no | yes (own "Travel time" line at the labor rate, the gap before arriving, `closed_for_travel`) | trip_charge (a
  price-book item, once per day billed); basis person-hours | crew-hours (union of the crew's time); machine hours = the
  operator's hours at that stop (`equipmentFromOperator`, default on) or the machine's own on/off.

- **Day** = one job / visit on the local day a stretch STARTED (`orgs.timezone`, DST-safe): a shift past midnight is one
  billing day (rounding / minimum once); all of a visit's time sits on its first day. Read from `time_entries`
  (removed rows out, each person's breaks out); a running clock = "Still clocked in" (approve only by typing, with a reason).

- **Hours to bill** (Jobs → Schedule → Hours to bill, `components/billing/HoursToBill.tsx`, `/api/ops/hours-to-bill`): per
  customer card, days with what they bill + why (`reasons`), one button "Bill N days · $X" = ONE new draft invoice: a JOB
  invoice for a job (send it from the job), the customer's invoice without a job for a visit (optional email). Tap a day to change
  hours (reason required → `source 'edited'`) or type hours when nobody clocked (`'typed'`, marked on screen). Prices are
  never taken from the browser. Tax: `computeCustomerSalesTax` (the one rule), lines taxable by their price-book item / plan.

- **Idempotent:** `billed_time_days` — at most ONE approved row per job/visit per day (partial unique indexes + checks under
  the same per-company lock as `create_service_invoice`). A visit's lines carry `work_order_id`, so Ready to bill and Hours to
  bill refuse each other's visits. Un-approve (`unapprove_billed_time`) only once its invoice is void, with a reason; history kept.

- **Payroll is never touched:** nothing here writes `time_entries`, `payroll_rep_hours` or `job_cost_lines` (test-locked);
  rounding happens on invoice copies only.

- **Money on a T&M job (coordinator decision 2026-11-12):** paid in full = payments vs the total ISSUED (sent / paid — never
  drafts or void), tax included (`evaluateJobCollection({ timeAndMaterialsInvoicedCents, timeAndMaterialsPending })`; nothing
  invoiced = not paid; a draft invoice or clocked days not approved = "still being billed", never paid, payroll waits) and
  commission base = issued minus tax (`invoicedPreTaxCents`, the one rule, lib/job-invoice-tax.ts) (`syncJobSaleAndCommissionBase` T&M branch; sale amount stays the signed estimate). ONE loader for both:
  `loadJobInvoiceFacts` + `collectionInvoiceFields` (lib/job-invoice-tax.ts; replaced `loadInvoiceTaxCentsByJob`); the guard
  test fails on any `evaluateJobCollection` call without the T&M input. Base re-synced after hours are approved, a job
  invoice is changed / voided / copied / made, and the billing mode changes (`syncTimeAndMaterialsCommissionBase` — no-op for
  fixed-price jobs). Fixed-price jobs (ARX): unchanged. **Paid before more hours were billed (or an invoice voided):** the
  paid week never changes — `syncCommissionChangesForJob` (lib/payroll-commission-change.ts) puts one signed
  `payroll_adjustments` line per paid person (kind `commission_change`, `base_delta`, the math in `reason`) on the next open
  week = change in the PAID-FOR base (issued pre-tax × share of it collected; billed-but-unpaid counts only once paid; a
  void / refund claws back) × that person's PERCENT rate only (`percentRateOfLine`: flat Change-sheet dollars, flat-rate plans
  and volume bonuses never scale; unknown snapshot shape = 0); negatives carry forward like any fix. Writer SQL
  `payroll_add_commission_changes` (per-job lock, refuses a stale "base covered so far" → recompute). Refused during an
  approval (55006) → job marked `commission_change_wait 'approval_running'`, retried by the morning cron and Pay this week;
  pay-week flag off → `'pay_week_off'`, no line, owners see "N commission changes waiting" (Today + morning email;
  docs/payroll-cutover.md step 8). Profit tracker labels T&M revenue "billed so far". Once a job is paid its
  billing mode can't switch. Profit tracker: T&M revenue = issued pre-tax, "Not billed yet" when nothing is issued, status
  from the one paid-in-full rule (fixed-price jobs now also get its $0.05 tolerance there).

- **Guards:** a T&M job gets no deposit / final / "job total" invoice (custom amounts for extras, not capped by the estimate);
  no hand-typed hour lines on its invoices; an invoice carrying approved hours can't be copied; back to "as sold" is refused
  while billed hours sit on a live invoice. Line amounts everywhere = `lineTotalCents` (lib/invoice-lines.ts, integer math =
  Postgres `round(qty * cents)`). Machine hours = union of time (two operators on one tractor bill it once); a visit past
  midnight keeps all its time on its first day. Job card rates need money:record or `reports:financials`.

- **Not built:** per-plan estimated hours. The office biller needs job-board access to open Jobs → Schedule (as Ready to bill).

**Known Redundancy additions (2026-11-12, hourly billing):** (KR-55) `approve_billed_time` / `unapprove_billed_time` are mirrored
in JS inside `lib/__tests__/hourly-billing-db.test.ts` (KR-48 pattern) — a SQL rule change must change there too; the real SQL
runs in `supabase/tests/hourly_billing.test.sql`. (KR-56) `addDaysYmd` exists in both `lib/service-plans.ts` and
`lib/payroll-week-schedule.ts` (pre-existing; this change imports the service-plans one).

## What an invoice owes, job payments on invoices, no double billing, cancelled jobs (2026-12-23, audit H4 / H5 / M6)

- **ONE balance rule for every reader: `lib/invoice-balance.ts`** (`computeInvoiceOwed` pure, `loadInvoiceOwed` / `invoiceOwed`). An OPEN job invoice (sent / partially paid) owes at most what its JOB still owes by the paid-in-full rule (`jobCollections`, lib/job-collection.ts): paid in full or forced → $0; otherwise the job's remaining is shared across its open invoices oldest due first, each capped by its own ledger. Invoices without a job, drafts, paid / void invoices and jobs with no sale amount keep their own ledger (`invoicePaidCents`). Readers: Today unpaid card + All invoices + statement (`loadUnpaidInvoices` / `loadAllInvoices`), the portal, the printed / emailed invoice, reminders, receipts and online-payment notices (`loadInvoiceDocument`), master invoices, the job invoice detail (`getInvoiceWithDetails`), the claim card, the AI invoice tool and the online checkout amount (`payableCents`: a paid customer can't be charged again through an old link). `computeInvoiceBalance` is the invoice's OWN ledger and only sizes a new application; never tell a customer what they owe from it. `loadAppliedCents` lives here (re-exported by service-billing-db).
- **Job payments go onto invoices:** `recordJobPayment` (the one payment writer) calls `applyJobPaymentToOpenInvoices` (lib/invoices.ts) for money in (not pending, not refunds): unapplied cents onto the job's open invoices oldest due first, through SQL `apply_job_payment_to_open_invoices` (migration 202612230010; payment row + invoices locked, idempotent per payment, also run on a repeat of the payment so a retry finishes) → `apply_job_invoice_payment` (status follows, application row = audit, QuickBooks sees the link). Before the migration the same loop runs in the app. Callers that apply to a chosen invoice pass `applyToInvoices: false` (Mark paid on an invoice, online invoice payments). What no open invoice can take stays on the job and the balance rule still counts it (payments before an invoice existed, a payment that clears later, forced paid). A new deposit invoice applies only what each deposit payment has not already put elsewhere. Statement "Payments received" also lists the unapplied part of job payments (`Job <number>`).
- **Existing data:** `supabase/data-fixes/2026-12-23_apply_job_payments_to_paid_job_invoices.sql` (release_backups preview / apply / undo, NOT run): paid-in-full fixed-price jobs only, same order and writer as the code. ARX preview 2026-12-23 (live rows on a local copy): 13 open invoices; 7 become paid, 6 stay open because their job was billed past its contract (INV-…-0010-004, 0012-001, 0016-004, 0016-006, 0044-001, 0051-003) — the owner decides what to void. Undo takes the run id and is safe to run again. DB test `supabase/tests/run-invoice-cover-and-apply.sh`.
- **No double billing (H5):** ONE writer for invoices made from the Create invoice sheet (full, deposit, final, custom): SQL `create_job_invoice_checked` (migration `202612230010`, applied; job row locked) via `createCheckedJobInvoice` in lib/invoices.ts. Refuses `already_invoiced` when live invoices (pre-tax, lot-work extras aside) already cover the sale amount; a full-contract or final invoice bills only what the contract has LEFT (`fillRemaining`: a deposit then Create invoice, or a change order since, bills the difference — never deposit + 100%); `over_contract` when a non-insurance custom amount would pass it (insurance may still bill up to the full contract once, the carrier piece), `deposit_exists` for a second deposit. "Bill again anyway" = a reason (kept on `job_invoices.bill_again_reason` / `bill_again_by` + a `production_job_changes` 'billing' row, field `billed_again`, money-only). `request_key` per sheet opening (`job_invoices.create_key`, unique per job): a double click returns the first invoice. Time & materials / sample-data invoices and the insurance claim card's steps skip the cover check (the claim card keeps its own contract + approved supplements guard with confirmOver; a supplement legitimately bills past the signed amount). Deposit invoices are capped at what the contract has left. Status words: an open invoice owing $0 by the balance rule reads "Paid (job collected)" (`invoiceStatusLabel`, All invoices, job invoice card and detail). Before the migration the same checks run in the app (no lock, no key). JS mirror for jest: `lib/test-helpers/fake-invoice-rpc.ts` (KR-138). Live duplicates left for the owner: 26-0051 `INV-26-26-0051-001` / `-003`, 26-0016 `INV-26-26-0016-004` / `-006`.
- **Cancelled jobs (M6):** the cancel sheet asks "Also void its open invoices" (default on when it has any); the cancel route then runs `voidOpenInvoicesForCancelledJob` (billing access required; THE void path, conditional on the status read; an invoice with money applied or an online payment in flight is kept and listed). Invoice reminders never go out for a cancelled job's invoice (`job_cancelled`, checked at send time).

## Which invoice, who paid, void with money on it, line words (2026-12-28)

- **Two or more open invoices on a job: the person picks** (Add Payment, `components/ops/AddPaymentModal.tsx`). One open invoice = the payment goes there as before. The list is `loadOpenJobInvoices` (`lib/job-open-invoices.ts`: sent, not fully paid by its OWN ledger, because it sizes a payment). `POST /api/ops/jobs/[id]/payments` takes `invoice_ids` ([] = "Not for an invoice yet", stays on the job); without them and with two or more open it answers 409 with the list and saves nothing. A retry of a saved key skips the check. The picks go `recordJobPayment({ applyToInvoiceIds })` → `applyJobPaymentToOpenInvoices(..., invoiceIds)` → the same locked `apply_job_invoice_payment` per invoice, oldest due first among the picked. No migration; never a second payment writer.
- **Who paid** (Record payment on a job invoice): `recordJobInvoicePayment` requires `payer`. It starts from `loadInvoicePayers` (`lib/job-open-invoices.ts`): the insurance step says it (`CLAIM_INVOICE_INFO`), else the customer, except on an INSURANCE job, where an invoice with no step does not say: null, the form starts blank and the server refuses. Add Payment starts the same way, one open invoice included (`default_payer` when none says it). No payer in the request = the invoice's own answer, or refused. Receipts follow the saved payer (customer only). Door collections and master invoices are the customer's. Invoices without a job are not asked (SQL `record_customer_invoice_payment` saves 'other').
- **Voiding a job invoice with money on it keeps the money on the job.** Screen: one dialog, `VoidInvoiceSheet` (title "Void invoice <number>?", reason, "Void invoice"; with money on it the server's sentence appears, "The $X paid stays on this job as a credit. Nothing is refunded and the customer isn't emailed.", and the button becomes "Yes, void invoice"); it can't be closed while a void is on its way (about 40 seconds at most: 30 for the answer, up to 10 for the list), ignores taps for 0.6 s after the money question appears, and when no answer comes the list is read again: void there = done, and the void is sent once more to finish what follows it. A void sent again for an invoice that is already void answers yes. Within an hour of the void it only adds a missing QuickBooks line (one already queued, sent or skipped is left alone), frees the lot lines still on this invoice and clears the draw's mark; after an hour it writes nothing. **It never touches the commission base or pay, lot or hourly:** a person may have corrected them since. So if the server is cut off between the void and the base sync, the base stays too high until the next ordinary sync on that job. On an hourly job that is any payment recorded, hours approved, or any invoice made, changed, sent, voided or copied. On a lot job it is the next invoice sent or voided, a contract or change order signed, or its financial source changed; a payment does not do it. `voidInvoice` first answers `InvoiceMoneyConfirm` (409 + `confirm_release_cents`); the confirmed call sends that amount back and SQL `void_job_invoice_keep_money` (migration `202612290050`, applied 2026-12-29) removes the invoice's `invoice_payments` links and voids it in one transaction (refused when the amount changed). No payment row, job total, commission or QuickBooks payment event changes; the removed links are kept in the job history row (`invoice_money_kept`). On a database without the migration it is refused, naming Undo payment, the owner rule and Stripe. Every void is conditional on the status it read. A FULLY PAID one works the same, only on a fixed-price job with no lot work (`canVoidPaidInvoices` and the SQL: elsewhere commission follows the invoices); an invoice partly paid before an import, one without a job, and one marked paid with no payment row stay refused.
- **QuickBooks follows moved money** (every-invoice mode and by-the-hour jobs): `applyPaymentToInvoice` queues `payment.applied` when QuickBooks already has the payment, and the worker links it to the invoices it is on now (`relinkPayment`, lib/quickbooks/handlers.ts, shared with a sale sent again). A refund of money kept off a voided invoice is "needs you" (`refund_after_void`) unless QuickBooks has that payment on the invoice the refund came off: otherwise it is a customer credit there and a Refund Receipt would count it twice.
- **Money given back is never offered or applied:** `lib/payment-left.ts` (undone = the `undo:<id>` row; refunded / dispute lost = `online_payments`) is read by the invoice's "money already on the job" list, `applyPaymentToInvoice`, the picked apply and `getDepositInfo`. Stripe reversals follow a job payment to every invoice it is on (`syncReversals`), because its money may have been moved.
- **The contract line** when nobody typed one = `lib/invoice-line-words.ts`: quote title (not an untyped "Roofing Proposal" / "Quote"), else the company's trade name, else "Contract"; an insurance job keeps "Insurance Claim Amount". Only when an invoice is made; existing invoices keep their words.

## Invoices, terms, receipts, statements (2026-11-17)

- **All invoices** = Billing → All invoices (`components/billing/AllInvoices.tsx`, shared DataTable). ONE loader, `loadAllInvoices` (`lib/service-billing-db.ts`): open job invoices take `loadUnpaidInvoices`' owed answer, service invoices total − paid; late = a balance past `due_at` (`invoiceDaysOverdue`, `lib/payment-terms.ts`). Filters live once in `lib/invoice-list.ts` and drive both the screen and `/api/invoices/export` (CSV: `money:record` AND `reports:financials` + export, written by the Reports `resultToCsv`). Rows open `InvoiceDetailModal`, not print. The **Unpaid** tab is the same component with `?show=unpaid` (`loadAllInvoices` `unpaidOnly`: read by status, page by page, same 5,000 cap as `loadUnpaidInvoices`, so it agrees with the Unpaid / Overdue tiles, which use the viewer's `recordScopeOf`). When All invoices is capped at its newest 2,000, every older invoice still owing is added. PostgREST answers at most 1,000 rows, so never read invoices with one large `limit`.

- **Payment terms:** company default `orgs.settings.paymentTerms.defaultTerms` (Settings → Payments & tax, owners), per-customer override `customers.payment_terms` (migration 202611300130). The due day is set ONCE in `finalizeAndSendInvoice` = issue day in the company's time zone + terms days (a day already set on the draft wins; a duplicated invoice starts with none). The SQL `record_customer_invoice_payment` still issues a paid-at-the-door draft with `current_date` / due the same day (already paid, so terms don't matter). No late fees: no requirement behind it yet (Tesla step 1), so no dead setting.

- **Receipt rules (2026-11-17 review):** own switch `customerMessages.paymentReceipt` (default OFF, Settings → Customer messages) on top of the feature; homeowner payers only; ONE receipt per door collection split across invoices (`confirmCollection`); job-invoice payments pass `invoiceId`; the first invoice email renders the issue/due day from `issueDatesFor` (deposit invoices always due on receipt); All invoices shows paid totals/history only with `reports:financials`; terms PATCH and statement use `billingRouteAuth`/`canBillService`.

- **Receipts:** `sendPaymentReceipt` (`lib/payment-receipt.ts`) is sent by the payment writers (`recordJobPayment`, `recordCustomerInvoicePayment`) unless the caller passes `sendReceipt:false`; a caller that applies the payment to an invoice or splits one collection (`lib/job-invoice-payment.ts`, `lib/online-payments/record.ts`, `lib/visit-collections-db.ts`) passes false and sends once, after applying. Receipts go only to homeowner payers and need the separate `paymentReceipt` switch (default off); money in only, never a repeat; only when Automatic customer emails (`customerMessages` feature) is on; same sender / opt-out rules as the invoice email.

- **New invoice** (customer page) = `lib/one-off-invoice.ts` → `createServiceInvoiceFromLines`; price-book lines are priced server side from the customer's price list. **Statement** = `lib/customer-statement.ts` (print page + email), built from `loadAllInvoices`.

## Invoices are per company (2026-11-10)

`job_invoices.org_id` (migration `202611100040`, NOT applied) is filled ONLY by trigger `job_invoices_set_org` from the parent job — writers never pass it. `invoice_number` is unique per org (`INV-<YY>-<job_number>-<seq>`, seq per job, skips numbers already used in the org). Every invoice-id read goes through `findOrgInvoice` (`lib/invoices.ts`, scoped via `production_jobs.org_id`, so code works with or without the migration); a lookup by `invoice_number` must also filter on the org (test-enforced, `invoice-org-scope.test.ts`). Items/payments have no org_id — they hang off a checked invoice. **Invoices without a job (2026-11-11)** carry their own org_id and `customer_id`; `findOrgInvoice` finds them through org_id (see "Invoicing recurring service").

## Auto draft invoice when a visit is done (2026-12-01)

Owner setting `orgs.settings.serviceBilling.autoDraftOnDone` (default OFF; no migration). Card "Draft invoice when a visit is done" at Settings → Payments & tax (`AutoDraftInvoiceCard`, `/api/admin/service-billing`, owners, only while `servicePlans` is on; written ONLY by `mergeOrgSettings` path ['serviceBilling'], top-level refused). Reader `lib/service-billing-settings.ts`.

- **One hook:** `applyVisitAction` 'done' (`lib/service-plans-db.ts`, office board AND crew phone link) calls `autoDraftInvoiceForVisit` (`lib/service-billing-db.ts`) AFTER the completion is saved; any error is logged and never blocks or rolls back the completion. It reuses Ready to bill's pieces (`buildBillingUnits` → `groupDraftInvoices` 'visit' → `createServiceInvoiceFromLines`: same price snapshot, tax, customer PO).

- **Only** a plan's own (not follow-on) visit on a `per_visit` plan with a `service_visit_charges` price, not already on a live invoice (the SQL writer refuses a repeat: a double tap or reopen + redo makes no second invoice). Per-month, per-year, per-hour plans stay on Ready to bill / Hours to bill. It NEVER sends, emails or charges autopay: the office sends from All invoices.

- Reopening a visit whose ONLY live invoice is a plain draft (no payments, every line this visit) voids it ("Visit reopened", `voidDraftInvoiceForReopen`) and reopens; any other invoice keeps the refusal. **This applies to ANY single-visit unpaid draft, even one the office made, and even with the setting off.** It is skipped (refusal kept) when the invoice has an unrevoked pay link or an open/processing online payment. The void is one conditional update (`voidInvoice(..., { onlyIfStatus: 'draft' })`, QuickBooks void queued by voidInvoice itself) and `finalizeAndSendInvoice` is conditional on status draft too, so send vs void: first one wins, the other changes nothing (a send that loses throws "no longer a draft"; note `sendCustomerInvoice` emails before it finalizes, so a lost race there can leave an email out without the invoice marked sent). The DB trigger `work_orders_billed_visit_guard` still guards the reopen itself. The "done" message queue is wrapped so its failure never skips the draft.

## Invoicing recurring service — invoices without a job (2026-11-11)

ONE invoice system: `job_invoices` (+ items, `invoice_payments`, `job_payments`). Migration `202611110060_customer_invoices.sql`
(NOT applied; **202611100040 MUST be applied first** — 0060 replaces its trigger and needs `org_id`; then after 202611110030,
202611110040; order also in docs/domain-cutover.md; DB test `supabase/tests/run-customer-invoices.sh` on local PG16).

- **Shape:** `job_invoices.job_id` nullable; a row has a job (exactly as before) OR `customer_id` (+ `property_id`) with its own
  `org_id` (writer sets it; trigger `job_invoices_set_org` checks customer/property are that company's). Kind `'service'`.
  Numbers `INV-<YY>-<5-digit seq per company per year>`. Lines gain `work_order_id` (the visit), `service_date`,
  `service_plan_id` + `billing_month` (a monthly plan's month, 1st), `unit` ('hour' = time & materials: qty hours × rate).

- **ONE writer of billed lines:** SQL `create_service_invoice` (per-company advisory lock; ALL OR NOTHING — if a visit or
  plan-month on it is already on a non-void invoice nothing is written; void frees it). Lines AND totals (tax from
  `computeCustomerSalesTax`, same rule as every invoice) go in the same call via `createServiceInvoiceFromLines`
  (`lib/invoices.ts`) — no $0 invoice can hold visits. Used by billing AND by "Duplicate" of an invoice without a job
  (refused while the original is live: void it first, then copy — the copy keeps the visits). App side
  `lib/service-billing-db.ts` (`loadReadyToBill`, `createServiceInvoices` — recomputes from the DB and bills EXACTLY the
  units / visits the screen previewed (`unitKeys`, `visitIds`; a visit finished since waits for the next run), ≤ 25
  per request), rules
  `lib/service-billing.ts` (units: per-visit plan → each visit at its `service_visit_charges` snapshot = its own price as of
  its slot day; per-month plan → one plan-month at `planPriceOn(plan, 1st)` for any month with a done OR skipped visit (the
  fee follows the plan's billing basis; a paused month has no visits so doesn't bill), its done visits listed at $0;
  per-visit plans bill nothing for skips; yearly / unpriced / follow-on steps not billed here). Grouping: one per customer per month (the current month waits unless included) or
  one per visit. Screen: Jobs → Schedule → **Ready to bill** (`components/billing/ReadyToBill.tsx`).

- **Who:** `lib/service-billing-access.ts` — `servicePlans` switch on + `callerCanAccessJobBilling` (money:record).

- **Tax:** `recalculateInvoiceTotals` (draft edits) taxes an invoice without a job by ITS customer and now throws if its
  total write fails; creation and the preview use the same `computeDocumentSalesTax`. Plan / charge `taxable` → line `taxable`.

- **Customer document:** `lib/invoice-document.ts` is THE invoice model for the print page AND the email
  (`lib/invoice-email.ts`); `findPrintableInvoice` is the id-or-number lookup (both scoped). Only invoices without a job are
  really emailed (`sendCustomerInvoice`: email first, then mark sent); job invoices keep the old "mark sent" stub — the
  original company is unchanged. `renderInvoiceEmail(doc, { payUrl })` is where a card pay link goes.

- **Invoice paper (2026-12-29, Nathan):** `lib/invoice-paper.ts` holds every label and figure (`invoicePaper`, `batchPaper` for a master invoice) and `components/invoices/InvoicePaper.tsx` is the ONE drawing of it for the print pages; the invoice emails (`lib/invoice-paper-email.ts`) and the claim-package PDF (`buildInvoicePdfBuffer`, drawn on the server) lay out the same view. Never a second set of labels or sums. Only the company's own logo and paper color (`paperColorOf`: the button color or look it chose; nothing chosen = near-black, never the default look's gold; the pay page uses it too, so it matches the email's Pay button), all words ink (`paperColors` keeps the panel light), paid = the app's paid green, no thank-you footer. A sheet number shows only from the second sheet on. A draft is headed "Draft invoice" with no How to pay (an email never says draft: sending issues it). Paid shows the day it was paid in full (`lib/invoice-paid-on.ts`) in place of the due day, and nothing when that is not known. The tax row names the taxed amount only when part was taxed and the saved lines prove it (`invoiceTaxRows`), never worked back. Samples: `e2e/invoice-fixtures.ts`, `/dev-harness/invoice-paper?s=`.

- **Line prices on an invoice (2026-12-29, Nathan: "not how we want it unless someone is doing Cost +"):** a fixed-price job's invoice lists the work and the total, never a price per line, unless the owner's one setting "Show line prices to customers" (`showsLinePrices`) is on. ONE rule, `hidesLinePrices` in `lib/invoice-line-prices.ts`. It KEEPS prices for: a job billed by the hour or any hours line, service visits and plan months, a builder's lot work, and an invoice without a job. A master invoice stays one amount per house. Hidden: description, quantity when it is not 1, a credit's amount; plain tax rate (no taxed amount); Subtotal only when there is tax. `loadInvoiceDocument` strips the prices (`withoutLinePrices`), so the print page, email (HTML and text), portal and every later customer reader never hold them; only the insurance carrier's copy asks for them (`linePrices: true`). Staff see the lines on the invoice window; QuickBooks and every money reader use the rows, not this document. The tax amount is still printed, so a reader who divides it by the rate can work out the taxed share.

- **Logo in emails (2026-12-29):** every customer email gets it from `loadEmailLogo` (`lib/email-logo.ts`) and draws it with `emailLogoImg`: PNG or JPG only (by the file's bytes and served type), real width and height inside 240 x 60 (classic Outlook ignores max-width), 1.5 s at most, else the company's name. Never put a logo address straight into an email.

- **Money in:** ONE writer `recordCustomerInvoicePayment` → SQL `record_customer_invoice_payment` (locks the invoice, never over
  the balance, a draft is issued on the spot) = a `job_payments` row with `job_id` NULL + `org_id` + `customer_id` and its
  `invoice_payments` application. The Stripe webhook calls this same function (key `stripe:<payment intent>`, see "Online payments"). Every job reader filters
  `job_payments` by job id (and the SQL views join jobs), so these rows never touch job totals, paid-in-full
  (`lib/job-collection.ts`), payroll or `rpt_payments`. `applyPaymentToInvoice` refuses invoices without a job.
  Paid in full for these invoices = `computeInvoiceBalance(...).is_paid` / status `paid`.

- **A billed visit can't be reopened** (`applyVisitAction` → 409 naming the invoice; DB trigger
  `work_orders_billed_visit_guard` takes the same lock as billing, so they can't cross).

- **An invoice without a job with a payment on it can't be voided** (`voidInvoice` message + DB trigger
  `job_invoices_void_guard`; the payment writer locks the invoice row). Since 202611120020 the guard counts the NET paid
  (refunds are negative applications), so a fully refunded invoice can be voided. Refunds come only from Stripe today.

- **Reports:** `rpt_payments` (redefined in 0060, LEFT JOIN) includes payments without a job under their own company (no
  job number); job payment rows unchanged. `rpt_invoices` (migration 202611140010) is the service-invoice dataset; revenue by month is `rpt_revenue` (see "Gross revenue report").

- **Not built:** auto-invoice when a crew marks a visit done (the office bills from Ready to bill, one tap per visit or a
  batch); yearly-plan billing; the `unpaid-invoices` Today card; QuickBooks for these invoices (the outbox design is per
  job). Hours billing: see "Hourly billing (time & materials)".

- **Visit job costs — deliberately NOT built (2026-11-11):** `job_cost_lines.job_id` stays NOT NULL. Every cost reader is
  job-keyed (`lib/job-cost-ledger.ts`, `rpt_job_costs`, profit tracker, payroll materialization); a visit cost line would
  be invisible to all of them, i.e. a second cost ledger in practice. A visit's real costs are crew time (the time-entry
  source being built on feat/time-tracking: one source for payroll + costing + billing) and per-plan materials — decide the
  visit/plan profit view there, then add `work_order_id` to `job_cost_lines` (nullable job, CHECK one of the two) in one
  change with its reader.

## Online payments — Stripe Connect (2026-11-12)

Switch `onlinePayments` (default OFF). Migration `202611120020_online_payments.sql` (NOT applied; after 0040 → 0060; DB test
`supabase/tests/run-online-payments.sh`). Full design, Stripe doc links and the Stripe-dashboard setup: `docs/online-payments.md`.

- **Each company connects its OWN Stripe account; direct charges** (`Stripe-Account` header) — the money and Stripe's fees are
  the company's. v1 accounts with Standard controller properties, onboarding by Account Link (no OAuth / client id).
  One live `payment_accounts` row per company; never deleted (refunds after a disconnect still resolve).

- **ONE Stripe door** `lib/stripe/api.ts` (fetch, form encoding, pinned API version 2024-06-20, signature check). No SDK.

- **Card data never touches us:** Stripe-hosted Checkout for pay + save card (mode setup). Keep ids + brand/last4/expiry only.
  No surcharge ever. Platform fee = env `STRIPE_APPLICATION_FEE_BPS` (default 0 = not sent).

- **No new money writers.** `lib/online-payments/record.ts` routes Stripe money to the existing ones: job invoice →
  `recordJobPayment` (**`lib/job-payment-record.ts`, server only** — the one job payment writer; "Add payment" uses it too:
  insert + idempotency key + outbox `payment.recorded` + office email) + `applyPaymentToInvoice`; no-job invoice →
  `recordCustomerInvoicePayment` (SQL gained `p_idempotency_key`). Refunds = NEGATIVE payments + negative applications
  (`applyRefundToInvoice`, SQL `record_customer_invoice_refund`), keyed `stripe-refund:<refund id>`, never deletes.
  `invoice_payments.applied_cents` may now be negative (≠ 0). Don't import `lib/job-payment-record.ts` from client code.

- **Webhook** `/api/webhooks/stripe`: signature on the raw body, once per event id (`stripe_webhook_events`), company ONLY from
  `event.account`, object accepted only when its metadata `crm_org_id` is that company; non-CRM Stripe activity skipped.
  Handlers are idempotent; the pay page also records on return.

- **Customer page** `/pay/<token>` (public, hashed tokens in `payment_links`, host-fenced to the company's address).
  Autopay: no-job invoices charge the card on file on Send (`sendCustomerInvoiceOnline`), retries on the morning cron
  (`runAutopayRetries`), one charge per invoice per attempt (unique index + Stripe idempotency key).

- Who: owners connect/disconnect/settings; billing staff (`money:record`) make links and manage cards (`lib/online-payments/access.ts`).

- **Money review (2026-11-12) — rules:** (1) a webhook event is never `done` unless its payment is recorded: a recorder
  holding the lease → 409, any error → 500 (Stripe retries); the recorder is idempotent by PaymentIntent. (2) Autopay: an
  attempt that got no answer stays `open` and is finished with the SAME attempt, amount and idempotency key after asking
  Stripe (search by `online_payment_id` metadata) — never a new charge beside it; the morning cron finishes stale ones.
  (3) Refunds / lost disputes come back off the invoice only as far as THAT payment applied (`refundTakeBack`: an
  overpayment is given back first). (4) Applying a payment to a job invoice is ONE locked SQL step,
  `apply_job_invoice_payment` (never over the payment's rest nor the invoice balance). (5) A job payment and its outbox row
  are ONE SQL transaction, `record_job_payment` (re-queues a missing outbox row on a repeat). (6) Outbox events:
  `payment.recorded`, `payment.refunded`, `payment.disputed` (negative amounts) — never a negative `payment.recorded`.
  (7) Rate limits: `/api/pay/<token>` per address (memory) and per link (SQL `payment_link_take_attempt`, 10 / 15 min);
  staff links ≤ 20 per invoice / customer per hour. (8) A payment in another currency than the company's
  (`settings.onlinePayments.currency`, default usd) is never recorded (needs a look). (9) Stripe's onboarding refresh
  URL is a side-effect-free GET (back to Settings); every staff write refuses a cross-site Origin (`crossSiteWrite`).
  JS mirrors of the new SQL for jest: `lib/test-helpers/fake-payment-rpc.ts` (Known Redundancy KR-68).

- **Second review (2026-11-12):** only "no answer" (network, timeout, Stripe 5xx / 429 / 409 in-progress — `noAnswer`) keeps an
  autopay attempt open; any other Stripe answer (decline, removed card, bad request) fails it normally (customer + office
  told; the retry is a NEW attempt). An attempt charges in its SAVED currency. Reversals are computed from ALL of a payment's
  succeeded refunds + lost disputes at once (order-independent). A lost dispute on a job already collected or in an
  approved payroll week sets `online_payments.reversal_flag` → "Payment reversed — review" on Today (payroll admins) and the
  owner morning email for 14 days. **Not built (decide first):** automatic negative commission lines for a reversal — the
  office uses Payroll → Fix a mistake (`addAdjustment`) today.

**Hourly billing addition (2026-11-12, customer messages branch):** commission change lines that hit an unexpected error
are marked `commission_change_wait 'retry_error'` (`markCommissionChangeRetry`, also when the T&M base sync fails) and retried by
the morning cron (`retryDueCommissionChanges` — re-syncs a T&M job's base first; now runs whatever the hourly switch says) —
never only logged. Today / morning email list them as "could not be written — retried every morning".

## QuickBooks (2026-11-06; connection built 2026-11-13)

**The CRM is not accounting software (Nathan, 2026-11-11):** it sends customers, invoices (incl. service + tax), payments (gross)
and APPROVED vendor bills to the company's own QuickBooks, one way. No ledger, chart-of-accounts, reconciliation,
fee/payout bookkeeping or payroll posting (the payroll provider's own QuickBooks sync books payroll). Design: `docs/quickbooks-sync.md`.
**Bills (Nathan, 2026-12-28, updates the 2026-11-11 "no bill paying" wording):** the CRM may RECORD that a vendor bill was paid (day, how, check
number). It moves no money and keeps no books, and QuickBooks is told nothing about OK to pay, held money or
payments; since 2026-12-29 a bill with a due date sends it. A bill's cost counts once, when it is recorded; paying it adds no cost. Detail: `purchase-orders.md`, Trade bills.

- **Connection (PR 2)** `lib/quickbooks/` (switch `quickbooks`, default OFF; migration `202611130050`, NOT applied): ONE reader/writer
  `connection.ts` for `qb_connections` (tokens sealed with `lib/secret-seal.ts`, env `SECRETS_ENCRYPTION_KEY`, no fallback key);
  ONE Intuit door `api.ts`; refresh with rotation under a lease (`getQuickBooksAccess` — the only way to get a token); `qb_links` is the
  one CRM<->QB map (empty until the worker). Owner-only (`isSuperAdmin`). Connect reuses the Google signed single-use ticket
  (`lib/google-oauth-state.ts`, now with a `purpose` so a ticket can't cross callbacks; `sameOrigin` only for a company with no address):
  start `POST /api/admin/quickbooks`, callback `/api/integrations/quickbooks/callback`, finish `.../finish`. Settings card
  `QuickBooksCard`; Today "QuickBooks needs you" (reconnect). One cron `/api/cron/quickbooks` (keeps tokens warm; PR 4 drains the outbox in it).
  `settings.quickbooks` is written only at path ['quickbooks'] (later PRs).

- **Start date floor (2026-11-13):** the mapping save refuses a start date before `earliestSafeStartDate` (the day after the newest job payment whose QuickBooks event was SKIPPED and that QuickBooks has no link for) — otherwise the sweep would post those jobs' invoices without their payments. History comes in by matching, never by replaying skipped rows. The card tells owners to test with the demo company: once connected, a company can't switch QuickBooks companies.

- Until the worker ships, `integration_outbox` only receives `customer.upserted` (contract signing, `enrichCustomerFromContract`) and
  `payment.recorded` / `payment.refunded` / `payment.disputed` (`recordJobPayment`) — nothing drains it.
  `lib/__tests__/quickbooks-outbox-guard.test.ts` holds that line.

## Pay made outside the CRM (2026-12-16, Nathan)

A job marked "paid outside the CRM" (`production_jobs.payroll_settled_externally_at`, set by data fix; `unsettleJob` brings it back) stops payroll paying it, but nothing recorded how much was paid or to whom, so profit had no commission cost (26-0051: sale $5,145.60, $2,830 sub cost, Nathan + Evan $463.10 each outside → profit $1,389.40). Table `external_pay_records` (migration `202612170010`, NOT applied; additive; also widens the `payroll_override_audit` type list by `external_payment_add` / `external_payment_void`).

- **Shape:** one row per person per job per payment: `amount` numeric(12,2) (≠ 0; negative only for future imports of money paid back), `paid_on` date, `kind` commission | bonus | other, `note`, `source` manual | import, `import_batch_id`, `idempotency_key` (unique per company among non-null keys; doubles as the per-row key of the coming upload). `job_id` and `user_id` may be blank so an unmatched upload line can wait (`payee_name` keeps the name as uploaded); at least one of `user_id` / `payee_name`. Void, never delete: a trigger refuses deletes and every edit except one void (`voided_at` + `voided_by` + `void_reason` together) or matching a blank `job_id` / `user_id` on a live row (the reconciler); job and person must be the row's company. RLS on, no policies; users ON DELETE RESTRICT.
- **ONE writer and reader:** `lib/external-pay-records.ts` (`addExternalPayment`, `voidExternalPayment`, `listExternalPayments`). Owner only (`isSuperAdmin`, via `mayManageExternalPay`; the same gate as unsettle), checked inside the function. Job and person loaded with `orgDb`; another company's id answers 404 like a missing one. Audit row FIRST in `payroll_override_audit`; if the payment write fails the audit row is removed (the `unsettleJob` pattern). A repeat of a saved key answers the saved row (same job / person / amount / day / kind) or 409 (a key reused for other money); two taps at once hit the unique index → 23505 → the saved row. Routes: `GET/POST /api/ops/jobs/[id]/external-payments`, `POST …/[recordId]/void` (cross-site writes refused, `jobHiddenFrom`). Screen: the "Settled outside the CRM" card on the job page lists them, "Add a payment" sheet and Void, for owners only.
- **Profit:** `lib/job-commission-actual.ts` paid = CRM pay lines + applied commission changes (as before) + live outside payments of kind **commission** (bonus / other are recorded but not commission cost). A settled-outside job is never planned: with outside commission recorded → `paid`; with none → source `unrecorded`, `cents: null` ("paid outside the CRM — amount not recorded", no profit figure; goals economics counts it as not priced). A job NOT settled outside with outside commission: added to the planner figure (payroll would still pay it, both are cost). A missing table (before the migration) reads as none recorded; any other read error is `CommissionUnavailableError`.
- **"No commission was paid on this job" (2026-12-28):** a settled-outside reason that is that exact sentence, or starts "No commission -" / "No commission:" (any case, `isNoCommissionReason`; "No commission recorded yet" is not one), is the owner's recorded decision that commission was $0: `loadJobCommissions` answers `paid`, 0, so the job counts in profit. Recorded outside commission and CRM pay still win. ONE writer, `setNoCommission` (lib/external-pay-records.ts; owner only, audited as `settle_externally`, can be taken back: the reason before it returns), from the same card; refused when the job is not settled outside, commission is recorded, or the CRM paid it. It never settles or unsettles a job, so payroll does not change.
- **Never CRM payroll:** pay weeks, pay stubs, the export and `PAY_LINE_SOURCES` / `payroll_week_person_totals` never read it (test-locked in `lib/__tests__/external-pay-records.test.ts`: only the writer and the profit reader mention the table).
- **Review fixes (2026-12-17):** (M1) the list returns what the CRM itself already paid (`loadCrmPaidCents`: pay lines + applied commission changes; the card says "The CRM already paid $X"), and a kind 'commission' add on a job with CRM pay lines is refused (409 `crm_already_paid`, amount in it) unless the request carries `confirmCrmPaid: true` (the sheet asks "Add more anyway?"; an override writes `confirmCrmPaid: true` + `crm_paid_cents` into the audit row's after_value); the check fails closed. (M2) `unsettleJob` refuses (409, amount in the message) while live outside commission is recorded; the Unsettle sheet shows it and disables the button. (L2) `paid_on` may not be after today in the company's time zone (`orgs.timezone` via `orgTimeZone`). (L3) the migration revokes DELETE and TRUNCATE from service_role. (L4) job DELETE refuses a job with any outside pay row (voided too) with a plain 409. (L5) the profit tracker counts "paid outside the CRM — amount not recorded" apart from "not priced". (L7) a failed repeat-key lookup answers 503 with a plain sentence. **Not done (L1):** add / void are audit-then-write in two steps, not one SQL transaction; make them one RPC when the bulk upload lands (an upload must be all-or-nothing anyway).
- **Not built:** the bulk upload + reconcile of this year's outside pay (the shape is ready: `source 'import'`, `import_batch_id`, blank job / person, per-row key); an AI connector tool (would go through the prepare → approve queue: it moves money records); marking a job settled from the screen (still a data fix).

## Own Stripe account, direct mode (2026-12-19, Nathan: temporary, ARX only)
- One company (env `STRIPE_DIRECT_ORG_ID`) may take online payments on its own Stripe account (`STRIPE_DIRECT_SECRET_KEY`, `STRIPE_DIRECT_WEBHOOK_SECRET`) instead of Connect: account id sentinel `'direct'`, no `Stripe-Account` header, no platform fee; webhook events signed with the direct secret resolve only to that company and still need metadata `crm_org_id` = it. Every money writer is unchanged. Missing env = not connected (never a 500). Full rules + Stripe steps: `docs/online-payments.md` → "Own Stripe account".

## Save a card at the door (2026-12-28, Nathan)
- **OFF for every company until an owner turns it on.** Settings → Online payments → "Ask customers to save a card when they sign" (`orgs.settings.onlinePayments.cardAtSigning`, default false, owners only: `PATCH /api/admin/online-payments`, `isSuperAdmin`). Owner decision: payment is after the work and ARX does not need the step; it is kept for trades that do. ONE reader `doorCardsOn` (`lib/online-payments/door-card.ts`: this setting + automatic payments + a ready Stripe account; unreadable = off).
- **OFF = the sale as it always was:** no `saveCard` in any answer, so the iPhone app and the web show the old last screen; the agreement's words and the approval email (with its ordinary automatic-payments link, when those are on) are unchanged; `POST /api/canvass/door-card` refuses to make a link (409) and a link made earlier opens no Stripe page. **ON** adds to the agreement ", or charge the card you saved for it, once, after the work is done" (`withSavedCardTerms`), and the email's link becomes this sale's own. A card a customer already saved is still charged at Done after the setting goes off (they agreed to it), and their page keeps saying so. Nothing is ever charged at the door.
- **What:** right after a door soft wash is signed on the rep's phone (iPhone `SaveCardStep`, web `components/quotes/DoorCardStep.tsx` on `/q/<token>?here=signed`), "Save a card for payment": Show QR code / Skip. No texting of the link (owner): the number on file may not be the person who signed. The customer saves the card on THEIR phone, on the existing save-card page (`payment_links` kind `save_card`, Stripe setup mode). A sale never waits for a card; nothing is queued offline. Replaces the dropped idea of closers taking deposits on a deal.
- **Who:** whoever passes `softWashGate` (setters and canvassers too), ONLY for the sale they made (`proposals.created_by`), found by its signing link, so only while that link lives (24 h from the sale, `SOFT_WASH_HOLD_MS`). Route `GET / POST /api/canvass/door-card`, rules `lib/door-sale-card.ts`; support sessions refused; anyone else's sale answers "not found". Nothing else in payments opens to them; `requireOnlinePaymentsCaller('billing')` is unchanged. The answer is a state (`off | ask | saved | on_file | closed`), never the card's brand or number. The open screen asks every 5 seconds with `check=1` (`doorCardCheck`: only "saved yet?"), 40 a minute a person. One audit row per link (`ai_audit_log` tool `door_sale.card_link`); no row = no QR link.
- **One card, one sale, one amount.** The page says "$300 when your soft wash is done", "Nothing is charged today", and stores exactly that consent. The card row has `autopay: false` and `consent_text` starts with `[door-sale:<quote>:<cents>:<tax|notax>]` (`lib/online-payments/door-card-mark.ts`; the shape may not change). `doorCardPays` (`lib/online-payments/door-card.ts`) is the ONE rule that lets it pay: every line of the invoice is that sale's own visit, the visit is done, the sale is not cancelled, the amount about to be charged is not above what was agreed plus the invoice's tax (tax only if the page said so), and NO card payment on any invoice of this visit ever went through. "Once" is used up by a payment that was later refunded too, and by one still under way or never answered by Stripe on another invoice; a failed attempt does not count. Anything else = no charge, the pay-link email goes as before. Do not turn `autopay` on for such a card.
- **When money moves:** only at Done (or at the next send / the retry days after a decline), through the unchanged `chargeInvoiceAutopay`. Never on saving. No email on the customer: the card is still charged as agreed (`chargeDoorCard`) and the office is told no invoice went out.
- **Taken off file when paid:** once the sale's invoice is paid in full, however it was paid, the card is removed here and at Stripe (`removePaidDoorCard` → `removeThisCard`: exactly the card that was checked, never one saved since; best effort; the "once" rule holds without it). A card saved after Done or after a cancellation is not kept, and after Done the office gets one note.
- **The sale on a link:** a door link's token ends in `-s<quote id>`; only the hash is stored, so changing it breaks the link. The page says the work is done, or that the link is no longer needed, once that is so.
- **Customer already on automatic payments:** no link is made (`on_file`); that card pays the wash as it already did. A door card never replaces it. A door card DOES replace an earlier door card or a card with automatic payments off. With the setting on, the approval email's save-card link for a door sale is this same one-sale link, and it is left out when the card is already saved.
- **Cancelled sale:** see `service-plans-and-visits.md` → Door soft wash money. The card stays on file but can pay nothing; the office can remove it on the customer.
- **App flag:** `saveCard` in `GET /api/canvass/soft-wash` and in the web's in-person sign answer, sent only while `doorCardsOn` (a support session is refused by the step itself). Older apps ignore it; absent = off.
- **For a later "Sell a service":** add its branch in `loadDoorSale`. A real `scope` column (or one row per sale) is needed before one customer can hold cards for two open door sales: today the newest replaces the older, and the older sale falls back to the pay-link email.
- Tests: `door-card.test.ts`, `door-card-step.test.tsx`; phone rules in `ARX Sales/LogicTests`.

## Funding plan: who pays for a job, and in what pieces (2026-12-28)

Switch `fundingPlan` (`ORG_FEATURE_DEFS`, default OFF, needs `projectTools`; home builder profile ON). In Growth for every business type since 2026-12-29: allowed by the plan, off until the owner turns it on in Settings, except for a new home builder. Migrations `202612290100_funding_plan.sql` (needs `202612230010` first) and `202612290110_change_order_days.sql` (both applied 2026-12-29; on a database without them the card, the two change order questions and the invoice column simply do not exist). Rules `lib/funding/plan.ts` (pure); gate, loader and one function per action `lib/funding/plan-db.ts` (`FUNDING_ACTIONS`, `doFundingAction`); change orders `lib/funding/change-orders.ts`; screen `components/funding/` on the job's Money tab; route `/api/ops/jobs/[id]/funding`.

- **Stored:** payers (`job_funding_payers`) and lines (`job_funding_lines`: payer, amount, held, asked / approved day). **Never stored:** billed and paid; they are read from the line's one live invoice (`job_invoices.funding_line_id`, unique while not void) and THE balance rule. A void, an edit or an undone payment shows by itself.
- **Every write is one SQL function that locks the job** and leaves one money-only history line (`production_job_changes` field `funding_plan`). Invoices are made only by `create_job_invoice_checked`, inside those functions. Nothing there writes `sale_amount`, commission, payments or paid-in-full; held money is still owed, so the house is not paid in full until it arrives.
- **Billed + held is always exactly the line.** ONE rounding, half a cent up: `heldFor` = SQL `funding_held_for`. The held amount is fixed when the line is asked for or billed; a new percent counts only for lines not asked for. Held applies to draws, change orders and "other", never to a deposit or the final payment.
- **A line is one invoice.** The bank approves less: the line becomes the approved amount and the rest becomes its own line ("Draw 4 (rest)"), for the bank again or the buyer.
- **Released held money** is a `release` line: never counted as placed (it is already inside its draw), never more than is held.
- **With a plan on,** Full / Deposit / Final and the master invoice refuse (`jobsWithFundingPlan`): they would bill held money early.
- **Money already on the job** is offered before a plan invoice is sent ("Use it for this invoice?"); a person says yes (`applyJobMoney`: issued without an email, then THE apply). Never by itself, and only money from whoever owes that line (`paidBy`): the buyer's never pays the bank's draw.
- **Too much on the plan** (a credit): lower a line, else pull back an asked one, else lower a held money line not billed yet, else release less (`funding_lower_held`, which refuses unless it is still exactly as much over as the person saw). Owed back = billed more than the contract, never held or only-asked money.
- **Who paid:** `loadInvoicePayers` reads the invoice's plan line: bank = `financing` (no homeowner receipt), bank that pays the client = the client, paid short = whoever was marked for the rest.
- **Off the plan stays visible:** "Not placed" (contract less lines), too much on the plan (lower a line, or owed back), an invoice no line holds, a draw voided after its held money was released. All warn; none changes the contract.
- **Who:** `fundingAccess`: billing permission (`money:record`), field roles refused before any grant.
- **Change orders:** added days are printed and part of what is signed; who pays is office only. After signing, `afterChangeOrderSigned` places the amount (only if that change order never had a line). The days are only a suggestion: the Schedule card asks a person to confirm how many work days to add (delays overlap; 0 = leave it), then `confirmAddedDays` moves the steps not started yet, once.
- **Amounts stay apart on a line:** planned (`amount_cents`), asked, approved, held, billed (invoice), received (invoice). The state is only a summary of them. Bank approved less = "Part approved"; invoice paid in part = "Part paid". A paid draw with money still held says "$X held" under "Paid", only while nothing of that payer's held money has been billed back (after that, which draw it came from is not known; the payer and the Held back total say it). The answer sheet asks "Approved, before held back" and shows the invoice amount and what was not approved under the two boxes. Buttons: "+ Add line", "Add to plan".
- **Today** (`lib/funding/today.ts`, queue `draws-waiting`): draws asked for 4 days or more ago with no answer, and approved money with no sent invoice. Billing people only.
- **Billed to the bank, not the client** (`lib/funding/invoice-payer.ts`, THE one answer to who owes a plan invoice): when a bank or an investor pays us directly, its invoice says Bill To the bank (contact, loan number, then the client and the house), is emailed to the bank's contact, and is refused to the client's own address. The client never meets it: not in the portal list, not by its web address, no pay link (an old one opens nothing), no late reminder, no receipt, not on the statement, not on the crew's collect-at-the-door list. The portal also shows no "left to pay" for a house part paid by others, until it is paid in full. Office lists still show it, with the bank named. `billTo.reference` set = not the client.
- The client owes it (as always) when the payer is the buyer or when the bank pays the client.
- **The rest of a short draw:** once the client is marked, they see and are sent ONLY "Rest of Draw 1, $3,000" (`restDocument`, `clientViewOf`): never the draw, the held money or what the bank paid. Our own printed copy stays as billed (`office: true`). The mark counts only while money is on the invoice (`owingPayerId`, the one rule for screen and server), and it comes off when the bank's money is undone or the invoice is voided (`clearShortMark`), so the office is asked again.
- `clearShortMark` is the LAST step of a void, an undo or a refund, runs only when money really moved, and never throws. No funding read may ever stop a money step.
- **A funding read that fails** (`orNone`, lib/funding/invoice-payer.ts): a company whose settings read fine with the plan off carries on as if there were no plan; plan on, or settings unreadable, throws and the client is shown nothing. Tests: `money-e2e/e-funding-outage.money.test.ts`.
- Money the client paid on what is (again) the bank's invoice stays on their statement, under the job number. Only the client's own payments on a draw they are marked for = "Nobody else has paid on this draw. Check who paid."
- Decided from the invoice's own plan line, never from the feature switch: turning the switch off, or a plan that cannot be read, does not show the client the bank's draws.
- On a house a bank or investor pays part of, the client's statement lists only the client's own money, and Customers / Customer File count only the client's own open invoices as owing.
- Accepted: a Stripe page the client opened BEFORE the bank was put on the invoice still takes the payment for up to an hour. The office put the bank on it meanwhile, the money lands on the job like any payment and shows on the invoice, and closing that page would need a second Stripe path for a case that takes both people in the same hour.
- A new reader or sender that shows a client an invoice asks `outsidePayers` / `outsidePayerOf` first. They throw when it cannot be read: show or send nothing.
- **Draw request** (`/ops/jobs/[id]/draw/[lineId]`; rules `lib/funding/draw-request.ts`, reads `draw-request-db.ts`): the page to print for a bank or investor line: this draw, the ones asked for before it, held to date, signed change orders, inspections (the permit list), lien waivers and photos since the last draw. Same gate as the plan. It stores nothing, sends nothing and does not mark the line as asked. What is missing is listed for us only (never printed) and never blocks; proof that cannot be read is said, never shown as none.
- Job photos open through `/api/ops/jobs/[id]/photos/[photoId]/download` (`drawPhotoHref`), never `filesObjectHref`: they are in another bucket. A supplier's receipt or bill is never on the page.
- **Signed** lien waiver = a completed signing form with "lien" (as its own word) and "waiver" in its title (`isLienWaiver`). A file with both words, or the one marked on a vendor bill, is only "check that it is signed": it stays off the paper until the office taps it in and never clears the warning.
- The Paid column is the bank's own money, never the client's. Proof (photos, waivers, inspections) runs from the draw before to the day the next one was asked for; money is as of today and says so. The held percent prints only when it really gives the held amount.
- **Not built:** spec homes (`own_money` payer exists, never invoiced).
- Tests: `money-e2e/d-funding.money.test.ts` (real database), `lib/__tests__/funding-plan.test.ts`, `funding-card.test.tsx`, `e2e/funding.spec.ts`.
