# Service plans, visits, checkups and the truck sheet

> Read this when you touch: `lib/service-plans*.ts`, service-visit `work_orders`, `/crew/day/[token]`, `lib/checkups*.ts`, `lib/customer-contact.ts`, the Visits board, the truck sheet.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Customer checkups + one-tap contact logging (2026-11-09, Nathan)

- **Checkups** (`job_checkups`, migration 202611100030; ONE module `lib/checkups.ts`, schedule/settings `lib/checkups-settings.ts`): after an install (`completed_at`, Eastern day; status complete/collected, never cancelled) — inspections at the org's months (default 6 and 12), then a call/text every N months (default 12). OFF per org until Settings → Customer checkups turns it on; one assignee (a user id in `orgs.settings`, never a name). Rows are created lazily, 30 days before due, by `ensureCheckups` (every org, each morning-update cron tick before any email, whether or not email is on; plus `/ops/checkups` page load); a new assignee in Settings takes over all open rows; `job_checkups` has RLS with no policies (service role only); a job brought in late gets only its newest missed checkup; a second job at the same home within 180 days rides on the first job's schedule. Never deleted — declined / couldn't reach are statuses; an inspection is only done with green/yellow/red. Shown on Jobs → Checkups, a Checkups card on the Customer File overview (job-board viewers only), and "Customer checkups due" in the owner morning email (job number + facts, no names). A booked visit is a date on the checkup, NOT a `scheduled_appointments` row (107 readers treat every appointment as sales). The clock is `completed_at`, else the scheduled install day for a job moved straight to collected (`installInstantOf`); checkups never write `completed_at` (payroll eligibility reads it).

- **Logging a contact is `postMessage` with `draft.contact = { kind, outcome }`** (`lib/customer-contact.ts` is the one kind/outcome list; stored as `activities.type` = kind + `activities.contact_outcome`). Forced to team/production audience so job catch-up's "last customer contact" sees it. The shared `components/customer/ContactActions.tsx` (Call / Text / Email / + Log contact) asks "How did it go?" after the phone/SMS/mail app opens — used on the job page customer row, the Customer File header and Checkups. Don't add another contact writer.

- **Not built yet:** yellow/red results don't create a repair opportunity (there are already four opportunity creators — Known Redundancy (KR-23); add it through one creator). ARX Care members aren't excluded (the plan isn't in the CRM). Storm-hit calls and checkup calls can land on the same customer the same week.

## Crew lists and one-off visits (from Known Redundancy, now KR-37/38)

**Known Redundancy additions (2026-11-17, crews):** (KR-37) Two crew lists. `sub_contractors` (Settings → Subcontractors, incl. "Our own crew") is the real one: plans, visits, project trade work orders, the time clock (`crew_members`) and the crew phone links all read it. The legacy `crews` table (`/admin/crews`, `production_jobs.assigned_crew`, the production calendar and ops dashboard crew card) is roofing-only and stays for the original company because its job board still assigns installs to it. Every other industry profile hides the screen (`settingsHidden`) and `/admin/crews` redirects to `/admin/subs`; the Finish setup "Add a crew" row counts `sub_contractors`. Retire `crews` when the roofing board moves onto trades. (KR-38) A one-off visit is a plan flagged `service_plans.one_off` (migration 202611300010, also `one_off_key` for double-submit safety), not a second kind of visit; it is skipped by the Recurring tag, the dashboard plan counts, the Customer File plan list (shown under "Upcoming one-off visits") and the portal plan list (its visit still shows). **Rollback hazard:** the `quarterly` / `yearly` frequencies are stored in `seasons` jsonb. Code from before 2026-11-17 does not know them and treats such a season as no visits; roll back only after changing those plans to a known frequency. Apply the migration before the code.

## Service plans + visits (Phase 2, 2026-11-11)

Recurring work at one property (lawn care weekly in season; a roof & gutter care subscription with an inspector's
follow-on visit). Feature switch `servicePlans` — the first **default-OFF** switch (`defaultOn: false` in
`ORG_FEATURE_DEFS`; only an explicit `true` turns it on; any company, roofing included, may turn it on). Migration
`202611110030_service_plans.sql` (NOT applied; apply after 202611110010; DB test `supabase/tests/run-service-plans.sh`).
**Nothing about a plan is in code (Nathan, 2026-11-11: "what fits now might not later").**

- **Plan templates** (`service_plan_templates`, owners at Settings → Plan templates, `components/service-plans/ServicePlanTemplatesCard.tsx`,
  `/api/admin/service-plan-templates`): name, trade, seasons, billing basis (visit / month / year), tax flag, **price rules**
  (`pricing` = questions asked about a home + tiers with conditions on them + allow custom price — generic, no roofing
  fields) and **follow-on steps** (`steps` = label, days after, a person or a crew, result options; green / yellow / red is
  only the default, `DEFAULT_STEP_RESULTS` from `lib/health-result.ts`). `version` bumps on each save. Starters
  (`lib/service-plan-starters.ts`, prices blank) only prefill the editor or a seed file (`servicePlanTemplates` in
  `npm run seed:company`, a starter + `tierPrices` or a full template) — after that the company's row is the only source.

- **A plan copies its template at sale** (`template_id`, `template_version`, its own seasons / pricing / steps / billing / tax).
  Editing a template never changes a sold plan; an owner pushes a new version on purpose (`applyTemplateToPlans`, preview
  first; a plan whose tier no longer fits keeps its price as custom and is listed; each plan saves on its own and
  failures are listed, the rest still apply). Every plan field stays editable on the plan.

- **Rules** `lib/service-plans.ts` (client-safe, pure): seasons (`MM-DD`, may wrap the year, no overlaps) with frequencies
  (weekly / every 2 / every 4 weeks from the plan's anchor weekday / monthly = first <weekday> / none); `planVisitDates`
  deterministic for any window; only clock input is "today" in `orgs.timezone`. `resolvePlanPricing` / `tierCheck` (a tier
  only for a home inside every rule; custom only when allowed). `previewVisitEffect` = what a change would do.

- **ONE writer** `lib/service-plans-db.ts`. Visits are `work_orders` (`work_order_type='service_visit'`, `visit_step`
  'service' or a step key, `step_result`, `service_plan_id`, `service_planned_date` = slot, `scheduled_date` = where it sits,
  `trade` set so browser RLS can't write them, `job_id` NULL) — never `scheduled_appointments`. **ONE generator**
  `ensureServiceVisits`: today → 42 days, idempotent on `(org_id, service_plan_id, service_planned_date, visit_step)`;
  morning cron (switch on only), Visits loads, every plan save; auto-resumes / auto-ends plans (both in history).
  Inserts go through SQL `service_plan_add_visits` (per-plan `pg_advisory_xact_lock`, refuses with -1 if the plan changed
  since it was read) — a board load racing a save can't re-add a removed visit.

- **Edits: preview, then save** (`updateServicePlan` with `preview: true` writes nothing and returns changed fields + visits
  removed / added / updated). Only UNSTARTED FUTURE service visits change; done / skipped / cancelled and anything today or
  earlier never do; a crew picked by hand stays; a trade change refreshes them. The save is ONE transaction, SQL
  `service_plan_save` (same lock; `updated_at` = `clock_timestamp()` is the version, stale → 40001): plan patch + visits
  removed (cancelled if they have a photo) + refreshed + charges. Seasons are sorted before compare; a true no-op is
  "Nothing changed". **History**: `service_plan_changes` (same `{field,label,old,new}` shape as
  `supplier_audit_log`; `lib/change-log.ts` is the one `FieldChange`/`describeChange`/`diffFields`), with `visit_effect`;
  plan History button, template "Plans & history".

- **Statuses** scheduled → completed | skipped (`skip_reason`) | cancelled. A step visit with result options is done only with
  one of the plan's options; done starts the plan's NEXT step (`followUpVisitFields`, chained).

- **Bulk shift** (`bulkShiftVisits`): a day range, all / one crew / unassigned, ±1–30 days; slots kept.

- **"New price starts on"** (plan edit + template push): `previous_price` + `price_starts_on` on the plan; a slot before
  that day keeps the old price (`planPriceOn` / `visitPrice(plan, slotDay)` — the ONE price rule for charges, generator,
  refresh and preview). No date = the new price from the next visit (schedule cleared).

- **Desire paths (2026-11-11):** ONE plan form `components/service-plans/PlanForm.tsx` (Customer File card and "New
  customer + plan"): a new plan from a plan type shows plan type / starts / crew (+ price if it needs an answer) and one
  summary line with "Change". "New customer + plan" (`NewCustomerPlan.tsx`, `POST /api/service-plans` →
  `createCustomerWithPlan`: `upsertCustomer` matching rule, property, plan; plan checked before anyone is created) on the
  Visits board and the customers list. Editor options come from ONE loader (`lib/service-plans-options.ts`). Rain day:
  From/Through default tomorrow, Next day / Day after / Pick a day. Crew page: one tap on a skip reason skips, with a
  6-second Undo (sent at once if the page is hidden); Done offers "Add a photo?". Crew links: Copy + Text (crew phone).

- **Screens:** Customer File → Service plans card (start from a template; edit everything; preview; history); Jobs → Schedule →
  **Visits** tab (paged 300 at a time with a total and "Load more"; photo/charge lookups in chunks of 200 ids); crew phone page `/crew/day/<token>` (token in service-role `crew_day_links`, one per crew, **expires after 30
  days** or when replaced or the switch is off; the open page re-checks `/api/crew/day/<token>/status` on focus / return / every
  5 min and wipes addresses and gate codes when dead; gate codes only on visits still to do). Today + morning email
  "Today's visits" / "Visits skipped this week" when on.

- **Access** `lib/service-plans-access.ts`: view = job board; edit = `jobs:edit`; prices = edit or job financials; templates = owners. **Amended 2026-12-03 (Nathan):** templates and packages are edited (and pushed with Update plans) by admins (`users.role` 'admin'/'owner') and owners (`isSuperAdmin`) via `canManageTemplates`, NOT everyone with `jobs:edit` (`servicePlanRouteAuth('templates')`, Settings cards `access: 'superuser'`).

- **Visit photos**: `photos` with `job_id` NULL + `work_order_id`, via `registerVisitPhotoUpload` / `finalizeVisitPhotoUpload`.

- **Visit prices are not on `work_orders`** (field/sub roles read that table): `service_visit_charges` (price + taxable
  snapshot per visit, RLS on, no policies, no grants — service role only). Invoicing reads them through
  `loadCompletedServiceVisits` (see "Invoicing recurring service").

- **Work order numbers** come from `work_order_number_counters` (per company, seeded once from the highest `WO-n`; no
  table scan); `WO-00001`…`WO-99999`, then `WO-100000` (widened, never truncated).

- **Readers that must not count visits** exclude `work_order_type = SERVICE_VISIT_TYPE` (Today crews, ops dashboard open WOs,
  sub portal list + complete). `/work-orders` already lists `trade IS NULL` only.

**Known Redundancy additions (2026-11-11, service plans):** (KR-45) "The migration isn't applied yet" is detected four ways
(`isPropertiesNotReadyError`, `isMissingTableError` in org-trades, `isServicePlansNotReadyError`, and `isMissingColumn` on
the company-links branch) — one helper in `lib/supabase/errors.ts`. (KR-46) **Customer checkups should become one kind of
service plan** (Nathan, 2026-11-11): `job_checkups` (month offsets after an install) and service-plan inspection visits
now share the result vocabulary (`lib/health-result.ts`) and the lazy-generator pattern; folding needs a frequency
"every N months from an anchor date" and a `production_job_id` anchor on the plan. Do not migrate checkups until then.
(KR-47) Browser register → upload → finalize is now 5 copies (KR-43 + `lib/visit-photo-upload.ts`, which at least reuses
`UploadSteps`); crew visit uploads are not on the offline queue yet (`lib/job-photo-queue.ts` keys by job).
(KR-48) The two service-plan RPCs are mirrored in JS for jest (`lib/test-helpers/fake-service-plan-rpc.ts`) — like KR-16's
payroll mirror, a rule changed in the SQL must change there too; `supabase/tests/service_plans.test.sql` runs the real SQL.

## Truck sheet — the crew day sheet gets a load list, machines and an office note (2026-11-24; `servicePlans` only)

Migration `202612010060_truck_sheet.sql` (NOT applied; apply BEFORE the code — reads are tolerant of the columns / table being absent, SAVES say "needs a database update"). **No second sheet:** the existing "Today's sheet" PDF (`lib/crew-day-sheet.ts` builds, `lib/pdf/crew-day-sheet.ts` draws; crew link `/api/crew/day/<token>/sheet` and Visits board "Print sheet" `/api/ops/visits/sheet`) was extended. Rules in `lib/truck-sheet.ts` (pure), DB in `lib/truck-sheet-db.ts`.

- **Stops** = the crew's still-to-do visits + its project stops (`loadCrewProjectStops`, install work orders), ONE order (`sortStops`: `work_orders.stop_order`, else the plan's `route_position`, unnumbered last, visits before job stops on a tie) and ONE stop number, `stopNumbers` (`lib/truck-sheet.ts`): a stop's own number, else its place in the day's non-cancelled visit list as loaded — used by the sheet AND the crew phone page (`CrewDayList`, computed once from the loaded list, so done / rolled-away stops keep their number); a job stop keeps its saved number, else continues after the highest visit number. Two stops can share a number if the office saved the same one twice (same on paper and phone). Gate / access notes only on visits and only as the crew page shows them (job stops carry none). First name only. The one money line is still "Customer owes" (unchanged); no load line or item ever carries a price (test-locked).

- **Load list.** Visit stop = the plan's quote line (`service_plans.quote_line_id` → `proposal_line_items`: name, unit, quantity per visit); job stop = the job's sold line items through `buildJobSoldScope` (the one resolver). **Loadable rule (`isLoadable`), decided by the line's own snapshotted price-book category and unit:** not a service unit (`visit`, `month`, `year`, `hour`, `job`, `percent`), category not labor / permit / discount / credit / tax / fee / disposal / dump / haul / clean-up / service, name not starting labor / permit / discount / credit / tax / fee, quantity > 0. So a recurring line sold "per visit" is the service, not something to load. Totals combine the same item + unit (`combineLoad`, `dayLoad`). A job whose sold scope cannot be read prints "Load list could not be read", never an empty list. Lists over 60 (day) / 30 (stop) end with "… and N more".

- **Beds** (`areaMeasure` on): per stop the NEWEST `area_measurements` row of the stop's property (`loadAreaMeasurements(..., limit 1)`), mulch cu yd and pine straw bales AS STORED (`totals.materials`; an older row without totals is worked out with the row's saved settings, else the company's). Always shown per stop (information) labeled "Beds (from yard measure, est.)" when a measure with beds exists. **The day's "Bed materials to load" total counts only stops that are bed work** (`isBedWork`: the plan / step / quote line / sold-line name or category mentions mulch, pine straw or "bed install"; checklist words never count, so "Mow, Edge, Blow, Beds" is not bed work), each PROPERTY once — a mowing visit at a measured home does not add mulch to the truck.

- **Machines.** `service_plans.equipment_item_ids uuid[]` (default for its visits) and `work_orders.equipment_item_ids` (one visit's own list; NULL = the plan's, `[]` = none) — price-book items with unit `hour`, ONE rule `isMachineItem` (on, unit `hour`, not `is_labor`; NOTE the time clock's machine list now also drops labor items billed by the hour) shared by the time clock's `loadEquipmentChoices` and `machinesRefusal` (every id must be this company's machine; ids already on the plan / visit are kept even if later turned off). The plan's default machines apply to its SERVICE visits only (`SERVICE_STEP`), not follow-on step visits. A machine save that fails AFTER the plan transaction warns and carries on (`warning` on the response; visits topped up, history written without the machines line); `createServicePlan` saves machines after the insert, never in the insert. `resolveEquipment` = visit list else plan list. Day total = distinct machines. Plan form (`MachinePicker`; sent only when touched) saves through `updateServicePlan` BESIDE the plan transaction (like `service_lines`; history line "Machines" with names; a machines-only edit runs no visit change). Visit: Visits board → More → Machines (`/api/ops/visits/[id]/equipment`, a still-to-do service visit only). Not in `SERVICE_PLAN_COLUMNS` on purpose (every plan reader would break before the migration); read with `loadPlanEquipment` / `loadVisitEquipment`.

- **Office note.** `crew_day_notes (org_id, sub_id, day)` unique, ≤ 1000 chars, service role only, written by `saveCrewDayNote` (one row per crew + day; a second save replaces it, blank clears it) from Visits board → "Note for the crew" (`/api/ops/visits/crew-note`, `jobs:edit`). **Crew-visible by design** (input labeled "Note for the crew (they will see this)"): top of the sheet and the crew phone page, read by the link's own crew id and today's day, never a request value.

- **Units:** `normalizeUnit` treats yd / yard / cu yd / cubic yards as one unit when totalling; roofing `square` is loadable as the price book's own unit and is left as is.

- **Deploy:** needs `…193` (`work_orders.stop_order`, Precision scheduling) applied first — it is — plus `202612010060`.

- **Not built:** machines on JOB stops cannot be set yet (only service visits have the picker; job stops use the visit-level list if present); notes are never pruned; the time clock's `equipment_start` still checks only `active`; machine totals do not feed the time clock or billing; a per-crew work week or holiday list; load items from a recurring quote line sold per visit (by the rule above).


## Annual membership packages (2026-12-03, Precision Maintenance)
A package is a plan TEMPLATE that carries `included_services` (`[{ key, name, item_id, per_year, months[1..12] }]`) and a `term_months`; billing is per month at ONE flat price (the template's single price tier `monthly`, no second price field). No second plan system: sold, scheduled, billed and edited as any plan. Migration `202612050010_annual_packages.sql` (additive, NOT applied; `service_plan_templates.included_services/term_months`, `service_plans.included_services`). The app reads/writes these columns APART from `TEMPLATE_COLUMNS` / `SERVICE_PLAN_COLUMNS` (`loadPlanIncluded`, `attachTemplateExtras`, `savePackageFields`), so a company without the migration never sees an error; saving a package then answers 503 "Packages turn on once the database update for them is applied" (`packagesReady` probe). Ordinary templates/plans never touch the columns (test-locked).
- **ONE schedule rule: `lib/service-packages.ts`.** `planVisitDates` uses `servicesDueOn` when the plan has services (seasons are a placeholder `none` season). N a year spread over the ticked months by cumulative rounding (sums to exactly N), then across that month's plan-weekday dates; a date with several services due is ONE visit, so the visit key stays (plan, planned date, 'service') and the SQL generator, unique index, charges and billing are unchanged. The visit's services are derived from its planned date (`servicesOnVisit`, no stored label): checklist lines, the board / crew page / truck sheet name (`nameWithServices`). Calendar-year counts; max one visit a week per service (`n <= 4 x months`).
- **Sale / push:** `templatePlanValues` copies the list (only a package template carries it); `prepareNewPlan` records the term's last day (`termEndDate`) in `service_plans.term_end_date` and leaves `end_date` empty (renewal, below) unless the form names an end date; the list is saved beside the `service_plan_save` transaction like `service_lines`, before the generator runs. Update plans works as for any template.
- **Billing:** the existing per-month path: one flat plan-month line, included visits at $0. Known: a month with no done or skipped visit bills nothing (existing rule).
- **UI:** Settings > Jobs & plans > Membership packages (`PackagesCard`) lists cards; `/admin/packages/[id]` (`PackageEditor`, `new` = create) edits with the "+ Add service" sheet and a visits-by-month preview. The old Plan templates card hides packages.
- **Not built:** renewal reminders, seasonal custom-priced bundles (quote templates later), term reserve.

### Annual packages: review rules (2026-12-03)
- **Flat fee follows the calendar, not visits.** `memberMonths` (lib/service-packages.ts): the START month (the month containing the start date) bills in full, then each following month, for `term_months` payments in all (Mar 15 start, 12 months = Mar through Feb; `termEndDate` = last day of start month + months - 1). The start month counts as covered from the start date. An ended plan bills the months it covered. `loadReadyToBill` (`loadMemberMonths`) and `planContractValue` use it for packages only; other plans keep the visit rule.
- `service_plan_save` (migration 202612050010) carries `included_services`, so a plan edit is one transaction.
- Pauses: a month whose 1st falls inside a pause (history rows paused / resumed / auto_resumed, `pausePeriodsFromChanges`, read as the company-local day) is not billed; other months of a paused plan still are (a plan paused now with no open pause in its history bills nothing). Same rule in `planContractValue`.
- **Fail closed:** if a package plan's services cannot be read the plan is flagged `included_unreadable`: the generator skips it, edits and Done answer 503 (never treated as "no services").
- Settings: package and plan-template cards use `canPlanTemplates` (admin / owner / super admin); the nightly schedule card is super admin only.

### Change package (2026-12-03)
- Customer File plan card → "Change package" on a sold package plan (upgrade and downgrade are the same flow). Gate = the plan edit gate (`jobs:edit`), `POST /api/service-plans/[id]/change-package`; the one function is `changePackage` (`lib/service-package-change.ts`), which is ONE `updateServicePlan` save (preview first; one locked transaction; one history row "Package changed Bronze → Gold from Jun 2027"). Not a new sale.
- Effective month: default next month; this month only if its member month is not billed (`loadBilled.planMonths`); never a past month; not after the term. The END DATE stays (the term does not restart). A later package change or a future-dated price change already on the plan refuses (409).
- Price: reuses `previous_price` / `price_starts_on` (`planPriceOn`): months before the effective month bill the old price, from it the new one (the membership month line already prices each month by `planPriceOn`).
- Services: `IncludedService` on a PLAN may carry `from` / `until` (never on a template; `cleanIncludedServices(raw, allowRange)`). Change package ends the old entries at the 1st of the effective month and adds the new package's from it (`switchIncluded`), so visits before it keep what they were and only unstarted visits on/after it regenerate. The new package's monthly pattern applies from that month (a service whose months already passed that year is not made up). A template push to a changed plan keeps the stopped entries (`refreshCurrentIncluded`). `template_id` / `template_version` / name follow the new package (`service_plan_save` now writes `template_id`).
- Commission: nothing special. The original seller keeps the sale; it is not a new sale, so a flat_per_sale plan does not pay again, and recurring commission (not built) keeps its frozen-once-paid rule.
- Stored list rule (same on write and read, `cleanIncludedServices`): the cap of 30 counts entries IN FORCE (no `until`); stopped entries ride along under a hard ceiling of 120 and `switchIncluded` prunes those stopped on/before today on every write. `readIncludedServices` returns `null` for a stored list that fails the rule: plans get `included_unreadable` (generator skips, edits/Done refuse), Ready to bill shows its "could not read" error, a template throws — never "no services". `changePackage` defaults `expectedUpdatedAt` to the version it read.

### Plan / package photo (2026-12-05, Precision Maintenance)
- **One optional photo per plan template / package** (`service_plan_templates.image_url`, migration `202612050030`, NOT applied; additive). It is NOT a saved template field: it has its own route `/api/admin/service-plan-templates/[id]/image` (`servicePlanRouteAuth('templates')`, admin / owner only, never a field role), does not bump `version`, and sold plans read their template's photo live (portal) — no copy on the plan. The editor sends the save version it holds (`expectedUpdatedAt`); a template that moved on answers 409 ("Someone just changed this"), and only a successful change makes the editor adopt the returned `updated_at` (never reload version-with-stale-draft). The Settings GET returns `photos: false` while the column is missing and the editors then hide the photo control.
- **ONE photo store** for it and for price-book items: `lib/entity-photo.ts` (`savePhoto` / `removePhoto` / `loadPhotoUrls`, public bucket `pricebook-item-images`). Every upload is a NEW object `<org>/plan-<id>-<stamp>.<ext>` (items `<org>/<itemId>-<stamp>.<ext>`); the row switches with a conditional update (still the old `image_url`, and the held `updated_at`), a lost race deletes our own new object and answers 409, and the old object is deleted only AFTER a successful switch and only if it is under that row's own name; remove = row first, then file. Old `<org>/<id>.<ext>` URLs keep working. ONE browser control `components/ui/photo-field.tsx` (picker + drag and drop; the type is checked after `shrinkFileForUpload`, so HEIC converts first); ONE display `PhotoBanner` (16:9, object-cover, alt = name). Reads are display-only and never throw: a missing column or a failed read = no photo.
- **Where it shows:** Settings plan-template rows and Membership package cards, the package editor (Photo card), the customer quote page `/q` (a recurring line = its template's photo as a banner inside the tappable label; a one-time line = its price-book item's photo as a 64px thumbnail; only lines of THAT quote, `loadQuotePhotos`, called by the page only, never by approval) and the portal "Your service plan". The roofing proposal path is unchanged.
- **The bucket is public AND listable (pre-launch, needs Nathan's click):** anyone holding a photo URL can load it, and the bucket's SELECT policy (`pricebook_item_images_public_read`, 202609040001, no `TO` role) also lets anyone with the project's public key LIST every company's photos. Customer pages only hand out URLs of rows on the customer's own quote / plans, but the listing is open. Dropping that policy (public buckets serve object URLs without it) changes a storage policy, so it waits for Nathan to apply it in Supabase; nothing in the code relies on it.
- **Package cards (2026-12-05):** Settings → Membership packages are side-by-side cards (photo, name, big `$/mo`, term, description, `includedSummary` line, **Quote** + **Edit**; same height, one column on a phone). **Quote** opens the existing "New customer" sheet (`NewCustomerPlan`: who and where, then lead -> deal -> quote builder; a quote with no deal can never be sent or approved, so there is NO deal-less entry) and carries `plan_template` to the builder (`quoteBuilderHref`, one URL helper). The builder (`startingPlan` / `withStartingLine`, `lib/quotes/package-quote.ts`) puts that plan on a NEW quote as a recurring line at once (price = the template's, start = `planStartDefault`: a week out in the company zone), shown from step 1; only plans the builder itself offers count. The button gate is `packageQuotable` (the builder's `templateOfferedOnQuote` + switches + a price). The package editor orders Package → Photo → Included services → Schedule (visits by month) → Plans already sold. A template photo change must carry `expectedUpdatedAt` (400 without it). Buttons use the kit's one static `brand-*` accent: there are no per-company UI brand colors yet (`getDocumentBrand` has name, phone, email, logo only).

### Package renewal: month to month after the term (2026-12-05, Nathan)
- **A package does not end with its term.** It continues month to month at the same price until cancelled. ONE rule change, in `prepareNewPlan`: a package sale no longer sets `end_date = termEndDate(...)`; it writes `service_plans.term_end_date` (the term's last day; no template term = 12 months, the same term the quote shows) and leaves `end_date` empty, so billing (`memberMonths`, Ready to bill, `planContractValue`) and visits (`planVisitDates`, the generator) simply carry on. No renewal row, no second plan, so a month is never billed twice. An end date the office types still ends the plan (the old behaviour, per plan; no company setting).
- **Nothing that ended restarts.** The code never clears an `end_date`: plans sold from this deploy on get `term_end_date` and no end date; a plan that already has an `end_date` (or status ended) keeps it and ends as before. Migration 202612050010 IS applied in production (checked 2026-12-05: `included_services` / `term_months` exist), so package plans sold before this deploy carry `end_date` = their term end. Moving the ones STILL RUNNING onto the new rule is a separate, owner-run data fix, `supabase/data-fixes/2026-12-05_package_plans_continue.sql` (preview / apply / undo in `release_backups`; only active or paused package plans whose end date is today or later AND equals the old sale rule's term end; ended plans and office-typed end dates are never touched). Apply and undo each write a `service_plan_changes` row ('updated', same shape as the app's writer); undo also cancels (never deletes) the plan's unstarted service visits planned after the restored end date and keeps their ids in the backup row, and a re-apply puts exactly those back. Not run: preview it after 202612050040 is applied.
- Migration `202612050040_package_term_end.sql` (additive, nullable, NOT applied): apply with/after 202612050010. Before it is applied a package still sells and still continues (the insert retries without `term_end_date` only on a missing-column error); only the portal line is missing for that plan. Billing and visits never read the column; `loadPlanTermEnds` (display only, missing column = none) feeds the portal's "Membership · month to month since <1st of the month after the term>" (`monthToMonthSince`, company day).
- Customer wording (quote, approval PDF, confirmation email, from `packageTermsLine`): "12-month membership, billed monthly. Continues month to month after that until cancelled." No wording about cancelling early, either way.
- **TODO (owner decision):** the early-cancel policy for a package (cancel inside the term: allowed? fee? refund of the start month?). Until Nathan decides, nothing in code or customer text says either way.

### Package quote flow (2026-12-05, Precision Maintenance audit)
- **A package-only quote is approvable.** `loadQuoteContext` passes the template's `included_services`, `term_months` and `taxable` into `recurringFacts`; for a package (`isPackageTemplate`: per month + included services) `packageFacts` makes the estimate = term member months x monthly price through `memberMonths` (the billing rule; start = max(line start, today), the same start the approval's plan gets). The send gate (`/api/proposals/[id]/quote-link`) refuses a quote with no one-time total whose recurring estimate is $0, the same rule approval applies.
- **What the customer reads** (`/q`, the approval snapshot -> PDF and confirmation email): detail "$169 per month (+ tax) · Mowing 28× · Aeration 1× · 12 months, Jan 2027 – Dec 2027" (counts = the visits the plan makes in the term, `servicesDueOn`; a service with none is left out) and `packageTermsLine` (no "Cancel anytime"). The package's description is copied onto its quote line (`packageQuoteLine`); an ordinary template's description is never copied (it may be office notes). Ordinary plan lines are unchanged.
- **"+ tax"** when the template is `taxable` (the flag service billing reads): `/q` detail, the package card, the builder strip.
- **Start default:** a package starts on the 1st of the first month at least 7 days after the company's today (`packageStartDefault`, via `planStartDefault(..., 'package')`); a plain plan a week out. The builder gets both (`planStartDefault`, `packageStartDefault`) and uses them for `?plan_template=` and the step-6 picker (`startDefaultFor`). The strip shows "first payment: <Month Year>" (the start month bills in full).
- **ONE package card: `components/service-plans/PackageTile.tsx`** (data only from `packageTileOf`; price through `formatMoney`). Used by Settings → Packages, the builder's step-6 Recurring service (packages as cards with "Add to quote"; the plan dropdown lists only ordinary plans), the New customer sheet and the Customer File's "Quote a package".
- **Who may pick a package to quote:** `GET /api/quote-packages` (reader only): field roles refused first (`resolveIsFieldRole`: setter, canvasser, inside sales, call center, field tech, by slug or custom-role name), then ALL of `quoteHrefFor`'s rule (`mayQuote`: Sales tab via `tabsFor`, not pricing-barred, not setter-like) + plans and online quote approval on + not priced from a roof + `packageQuotable`. Everyone else, and ARX, gets an empty list (the client hook `useQuotePackages` does not even ask a roofing company).
- **New customer sheet:** reps see the package cards; one chosen (or `planTemplate` from a package card) = quote mode: title "Quote: Gold ($169/mo)", Start a quote is the filled button, Start a plan is hidden.
- **Existing customers:** "Quote a package" sits beside "New Add-On Opportunity" (`CreateAddOnOpportunityButton`, both the Customer File Account card and the old customer page): pick a card -> the same `POST /api/customers/[id]/add-on-opportunity` (now also returns `address_text`; works with no earlier deal) -> `quoteBuilderHref({..., planTemplate})`. A ref guard stops a double tap making two deals.
- **Schedule line:** `planScheduleText` (lib/service-plans.ts) = the package's included services (in force today for a sold plan) or the season schedule; the builder's plan list and the portal use it, so a package never reads "No visits scheduled".
- **Term total, not first season:** a package line's estimate is labelled as a term total everywhere it prints: approval PDF (`recurringValueLines`: "12-month membership: 12 × $169/mo = $2,028 + tax"; plain plans keep the first-season sentence unchanged), the staff quote card (`recurringIsTerm`, from the snapshot's `recurring[].package`), and the report (`rpt_recurring_sales.agreement_type` = 'Membership, term total', migration `202612050041`, NOT applied, same columns; catalog / template wording).
- **Builder preview:** a quote with only recurring lines shows "$169/mo" (per line) as Project Total instead of $0.

