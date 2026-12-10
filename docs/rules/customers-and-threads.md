# Customers, threads, properties, reminders and search

> Read this when you touch: `lib/threads/`, `activities`, the Customer File (`app/c/`, `lib/customer-file/`), `lib/properties*.ts`, `lib/custom-fields.ts`, customer documents, private notes, `lib/reminders.ts`, `lib/global-search*.ts`, `lib/customer-last-contact.ts`, `components/customer-file/`.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Private notes (2026-12-01, Nathan's decision 2026-11-23) — thread audience `private`

A company can hide a note on a deal / job thread from everyone except owners, the writer and the people the owner lists on that note. Migration `202612010010_private_notes.sql` (NOT applied; apply BEFORE the code, the thread reader selects `activities.visible_user_ids`). A company that never writes one is unchanged.

- **Read rule (ONE, `canReadMessage` in `lib/threads/visibility.ts`; `MessageGate` gained `visible_user_ids` + `user_id`):** owner-like viewers, the listed users and the writer read it; nobody else, whatever their role or job-board permission. A listed field role reads it (the owner's explicit pick beats the field-role deny); it ignores deal ownership and the pricing flag; `canReadRowOnDeal` answers it the same with no deal. A caller that does not select the two columns leaves a private row owner-only (fails closed).

- **SQL mirror:** `arx_private.message_visible_to` has a 7-argument form (`p_allowed`, `p_author`) holding the whole rule; every branch is byte-identical to 202611120060 plus one private line (parity-tested in `lib/__tests__/private-notes.test.ts`). The old 5-argument form delegates with no list (owners only). The activities read policy, `search_messages` and `search_work` pass `visible_user_ids, user_id`. `customer_last_contact` is untouched: it reads call/text/email/visit rows only and `postMessage` refuses a private contact. Audience check widened additively; CHECK keeps the list to private rows.

- **Write rule:** `writableAudiences` offers `private` to owner-like viewers only. `postMessage` (the one write path) takes `visibleUserIds`, requires every id to be an ACTIVE user of the writer's company (400 otherwise, max 50), drops the writer, stores the list, never sets `production_job_id`. A reply to a private note is private with the parent's readers; a non-owner cannot reply (403). A private note is never the default audience, never reclassified to or from another audience (`canReclassify`), never a logged contact.

- **Notifications / mentions:** only people who can read it are notified; an unlisted @mention gets NO ping (not even the content-free one). Waiting / bell redaction (`redactThreadNotifications`) re-checks with the row's list.

- **Deploy order (review fix):** every reader that selects `visible_user_ids` goes through `selectWithVisibleCol` (`lib/threads/private-columns.ts`): on a missing-column error it re-runs the select without it (private rows then read as owners-only), so a mis-ordered deploy breaks nothing and `postMessage` never fails after writing. Migration is re-runnable (CHECKs added NOT VALID then validated).

- **Replies / notices:** a reply to a private note ALWAYS takes the parent's reader list (the draft's is ignored); the reply composer's @-picker offers that list. Bell, push and email for a private note say only "<writer> left you a private note on <deal>" plus the link, never the text. A private note does not count as "someone worked this lead" in the untouched-lead reminder (it is an internal aside, not a follow-up).

- **Field roles listed by an owner read the note (owner's explicit choice, by design): do not re-flag in reviews.**

- **Never leaves the CRM:** the portal reader (audience customer / origin only) and crew link reader (audience crew only) are allow-lists and never match it; `loadJobNotes` reads production/crew only; the job catch-up summary and the AI connector `get_thread` skip private notes even for an owner.

- **UI:** `ThreadPanel` composer: owners see a "Private" audience; choosing it shows a people picker (`GET /api/threads/<deal>/mentionable?pick=1`, owners only, every active person of the company) and sends `visibleUserIds`. The @ picker for a private note offers owners + the picked people only (`&visible=`). Readers see a lock badge "Private — you, owners, <names>" (names from `privateNames` in the messages payload).

- **Not built / open:** mobile e2e case for the picker; a DB test against real Postgres for the 7-argument evaluator; no "add reader later" action (write a new note); the old non-thread job-page note box still writes production only.

## Customer File + Job Threads (Phase C, 2026-10) — rules

- Deal conversations are rows in `activities` with an `audience` (team | sales | production | crew) and `restricted_pricing`.
  **ONE read path** (`lib/threads/get-thread.ts`, rules in `lib/threads/visibility.ts`) and **ONE write path** (`lib/threads/post-message.ts`);
  RLS (`message_visible_to`, migration 202610270010) mirrors the read rule for browser clients. Any page that reads `activities` with the
  service client must pass rows through `visibleActivities` (`lib/threads/legacy-feed.ts`) — the service client skips RLS.
  Unknown roles (sub, custom-only) read nothing; setters/closers see team/sales only on deals they set/own/are the appointment closer for.

- Job notes (`production_job_notes`) are no longer written: use `writeJobNote` / `loadJobNotes` (`lib/threads/job-notes.ts`).

- The customer row is created when a deal is created (`customerIdForLead`), not at signing; signing only enriches it
  (`enrichCustomerFromContract`) and is the one moment QuickBooks hears about a customer.

- Customer File lives at `/c/[customer]/d/[deal]/[tab]`; old record URLs redirect only when env `CUSTOMER_FILE_REDIRECTS` is `all` or a role list.

- Lists use the shared DataTable (`components/ui/data-table.tsx`): filters + built-in views + saved views; big lists use server mode.

## Properties, customer documents, custom fields (Phase 2, 2026-11-11)

- **Properties** (`properties`, migration 202611110010, NOT applied): a customer has many; `property_id` (nullable) on opportunities, production_jobs, work_orders, **documents** (the live file table — the legacy `files` table has 1 row and is not extended). "Same address" is ONE SQL rule, `property_address_key()`, unique per (org, customer). New rows get `property_id` from the BEFORE INSERT/UPDATE OF customer_id trigger `property_fill_row` (never raises; a row moved to another customer is re-homed). The app never resolves an address from `property_id` for existing flows. App writer: `lib/properties-db.ts` only; rules `lib/properties.ts`; who: `lib/customer-file/customer-access.ts` (customer-level twin of `canOpenDeal`; access notes hidden from field roles). Existing rows: `supabase/data-fixes/2026-11-11_backfill_properties.sql` (preview/apply/undo). UI shows only an "Add another property" link for a plain one-home customer (`propertiesDisplayMode`).

- **Customer documents** = `documents` rows with `job_id` NULL + `customer_id` (+ `property_id`), path `buildCustomerDocumentStoragePath`, routes `/api/customers/[id]/documents` (register / finalize / download). Upload controls use `FileDropZone` (components/ui) — drag and drop + picker.

- **Custom fields** (`custom_field_definitions` + jsonb `custom_fields` on customers / properties / production_jobs keyed by definition id; migration 202611110020, NOT applied). ONE validator `validateValuePatch` (lib/custom-fields.ts), ONE writer `saveCustomFieldValues` → SQL `set_custom_field_values` (atomic merge), ONE definitions writer `saveDefinitionChange` (owners, Settings → Custom fields). Type never changes; fields are turned off, never deleted. A value sent back unchanged is kept without re-validation; forms send only changed fields. Field roles see customer/property values only for fields with `visible_to_field` (`definitionsForViewer` / `valuesForViewer`); generic customer responses strip `custom_fields` (`withoutCustomFields`). Not in report explore yet.

## Reminder to visit (2026-12-01)

"Make a visit" on a reminder about a customer or property. NO migration, NO new visit creator: it opens the existing one-off visit sheet (`components/service-plans/OneOffVisit.tsx`, `prefill` prop) and saves through `POST /api/ops/visits` (`createOneOffVisit`, `one_off_key` keeps a double tap to one visit).

- **Button rule (pure):** `reminderCanBecomeVisit` (`lib/service-plans.ts`): customer or property reminder, never a job or partner one, and only when the company has `servicePlans` on AND the viewer may edit visits (`resolveServicePlanAccess().edit`). Shown on Today "My reminders" / "Everyone's reminders" (`QueueItem.visit`, set by `loadRemindersQueue(..., { canMakeVisit })`; a property-only reminder gets its customer from the property) and in the Remind sheet (`GET /api/reminders` returns `canMakeVisit`). ARX (servicePlans off, reminders off) sees nothing new.

- **Prefill:** customer, property (else the customer's first property, pick if several), day = `visitDateForReminder` (reminder day; today in the company zone when past; clamped to the 6-week window), the reminder text is shown above the sheet for the office person and is NOT copied into the crew note (office text may be internal). The sheet's day checks use the company day passed from the server (`today`), not the phone's. A reminder that names a property locks the visit to it (server check too).

- **Done on save:** the sheet sends `reminder_id`; the route first runs `checkReminderForVisit` (this company's row, the person may finish it, not a job/partner reminder, about this customer; else 404/400 and NO visit is made), then marks it done through `setReminderDone` after the visit is saved (`reminderDone` in the answer). A reminder that is already done is refused (409) unless the request's `one_off_key` belongs to an existing visit of that customer (a retry: same visit back, `alreadyDone` so the reminder is never rewritten).

- Mobile case: `e2e/mobile.spec.ts` "remind sheet" (written; browsers were not installed in the build session, so it was not run).

## Finder, reminders, last contact, route order (2026-11-30, Precision Maintenance request)

Migrations `202611300190` (search), `…191` (reminders), `…192` (last contact), `…193` (visit stop order) — additive, NOT applied; apply BEFORE the code (the code tolerates the search / last-contact functions being absent).

- **Keyword search (Cmd-K).** `search_all` is untouched (ARX results identical). New `search_work` (SECURITY DEFINER, service role) adds jobs whose trade label, sold line items, work orders or job NOTES match, and customers whose service plan name matches; each hit says why (`matched: Line: Sprinkler repair`). Notes go through `arx_private.message_visible_to` (the thread-search evaluator), so a restricted Production / pricing note never surfaces for someone who may not read it. At most 5 per kind; merged by `runSearch(…, viewerId)` in `lib/global-search.ts`, and ONLY for companies with `servicePlans` or `projectTools` on (`app/api/search/route.ts` passes no viewer otherwise, so every other company's Cmd-K is identical to before). A trade-label match scores 0.55, below every text match; a note hit shows a snippet around the matched word (the AI connector does not pass a viewer, so it gets no keyword hits). Legacy `production_job_notes` rows are not searched.

- **Reminders** (switch `reminders`, default OFF; turn on at Settings → Features — industry profiles were not changed). ONE module `lib/reminders.ts` (create / done / list / the two bells); table `reminders` is service-role only; `due_on` is the company's calendar day; each bell's notification is inserted FIRST (unique index `notifications_reminder_once`, migration `…191`) and the claim column (`assigned_notified_at`, `due_notified_at`) set second, so a failed insert retries; the due bell is sent by the morning-update cron and says "overdue" (never "due today") for a reminder due on an earlier day. The person making a reminder must be able to open the record (`viewerMaySee`: job board for a job, `resolveCustomerAccess` for a customer / property, partners are company-wide) else 404; ids must be UUIDs else 400; the creator, assignee or office can mark it Done. A person sees reminders assigned to or made by them; owner / admin / operations (`canSeeAllReminders`) see everyone's. Today shows "My reminders" (due today + overdue; later days collapsed under "Upcoming (N)"; + "Everyone's reminders" for office) through `loadRemindersQueue` in `lib/today.ts`. "Remind…" (`components/reminders/RemindButton.tsx`) is on the job page customer row, the Customer File header and the referral partner page. A reminder stores only the text its writer typed plus ids — never a customer's name, phone or address.

- **Last contact.** `lib/customer-last-contact.ts` + SQL `customer_last_contact` (newest HUMAN-logged call / text / email / visit per customer — origin human or none, so automated mail never counts; LATERAL newest-first LIMIT 1 per customer stopping at the first row the viewer may read; owner / admin skip the visibility check). Shown only when `servicePlans` or `projectTools` is on (Customer File header line, sortable Customers column). Referral-partner touches are NOT merged: a customer has no link to a partner, and a deal's `referral_partner_id` means "referred by". Add a real link, then extend the SQL function.

- **Route order.** `lib/route-order.ts` (nearest neighbour + 2-opt, straight-line miles, free; reuses `distanceMetersR6371`) and `lib/crew-route.ts` (`POST /api/ops/visits/order`): "Best order" per crew per day on the Visits board, drag / up-down arrange + Save order, miles before / after. **The stop number is per VISIT** (`work_orders.stop_order`, nullable, migration `…193`): the whole day is written in ONE statement (`set_visit_stop_order`, no plan edit, no history row), a visit with no number falls back to its plan's `route_position` (still the default for newly generated visits), and a visit moved to another day or crew loses its number (`visitPatch`). Apply `…193` BEFORE the code (move / reassign write the column). The start is the company address from the org row, geocoded once per server (cached; no start = the best first stop). The crew phone page's Directions link now opens Google Maps through this stop and the remaining stops (Maps takes 9).

## Add property in the customer header; lots dialog; "No longer serviced" (2026-11-30, owner request)

- **"+ Add property" lives beside the address** on the Customer File (deal header `FileHeader` and the no-deal page's contact card), shown on page load even while Overview is closed. The PropertyActionsSlot portal is deleted. The layout (`app/c/[customerId]/d/[dealId]/layout.tsx`) and the no-deal page mount `HeaderAddActions` (`CustomerRecords.tsx`), which is `PropertiesCard` in its `headerOnly` face: the 44px secondary button (people who may edit), an "N properties" link with 2+ active, and the ONE add dialog. Same rules (`canEdit`, `ready`, `propertiesDisplayMode`; none = nothing). Not for a builder customer (Add lots leads there). The body card gets `headerAdd`: it drops its own "+ Add property" button / "+ Add another property" link ("Add lots" stays) and refreshes the page after a change so the header count stays right. Other pages (opportunity page) keep the old link.

- **"New deal" in the same header row (2026-12-10, owner request):** the one deal creator (`CreateAddOnOpportunityButton`, POST `/api/customers/[id]/add-on-opportunity`, label was "New Add-On Opportunity") is mounted beside "+ Add property" by `HeaderAddActions` (layout and no-deal page), 44px, primary; it is gone from the Account card (Link existing project and New work order stay). Shown to `mayStartDeal` (`lib/customer-file/abilities.ts`, ONE rule for both pages: company-wide viewers, the Account card's old audience, who may edit the customer; never a field role or a rep-like role); the route still checks customer-edit and a rep's own records. The header reads only `loadHeaderExtras` (access, properties, property fields, development names; in parallel with the builder read), never the Overview's full `loadCustomerExtrasOnce`. On a services company "Quote a package" shows from the org features and the packages are fetched only when it is tapped. A failed property read on the tap shows "Couldn't load properties. Try again." (never the plain confirm). The "N properties" link is a `next/link` to `/overview#properties`; `ScrollToSection` honours a #hash that exists on the page. A builder gets it too (no property button). With 2+ active properties it asks "Which property?" first with nothing preselected and Create deal disabled until a house is picked (sends `propertyId`); with 0-1 it is the plain confirm and the server takes the address from the latest deal. The list is read fresh at the tap, so a property just added is offered. Tests: `__tests__/package-quote-sheet.test.tsx`, `e2e/mobile.spec.ts` (`header-add-property`).

- **Add lots sheet** used to reset and stay open: saving made the card switch layouts (link -> full card), which remounted the sheet. Now a fully saved list toasts ("4 lots added to X and 4 jobs"), closes and refreshes; a partial failure keeps the sheet on its result (the list refreshes when it closes). A ref blocks a double tap; the server skips lots already on file, so a re-run adds nothing twice.

- **Wording:** property off/on = "No longer serviced" / "Serviced again" (button, toast, tag, "Show properties no longer serviced (N)"). A lot with only the made-up address ("Lot 1, Cherry Oaks") shows its label once (`propertyRowLines`).

- No migration. Tests: `lib/__tests__/properties.test.ts`, `e2e/mobile.spec.ts` (customer-page-with-deal / -no-deal `header-add-property`, `lots-link` `add-lots-closes`).

## Builder customers get the lots path up front (2026-12-04, Nathan)
- ONE rule, `isBuilderCustomer` (`lib/builder-customer.ts`): category `new_build` only (the slug; a renamed label still counts) and only while property tools are on. Having a lot never flips the layout. The category is the only store: no builder flag. `loadBuilderState` checks the category BEFORE any read, so non-builders (and roofing) pay nothing.
- Builder file: Add lots (`BuilderActions`, the existing `AddLotsSheet`), Send agreement for developments with no agreement (`developmentAgreementHref`, the ONE link; same `maySendForms` gate via `lots.canSendAgreement`), a lot-steps line, the Developments & lots card first on Overview, and a category chip. Read-only viewers get the line and chip, no buttons.
- A builder's deal that has its own pipeline (a quote, a signed contract or a job) keeps its stepper, next step and "Now:" line; Add lots is the second button. Only a deal with none of those shows the lots path, with Start quote under More.
