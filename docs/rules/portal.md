# Customer portal

> Read this when you touch: `app/portal/`, `lib/portal/`, `app/api/portal/`, `lib/customer-visit-photos.ts`, `lib/threads/portal-thread.ts`.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Customer portal (2026-11-12)

Switch `customerPortal` (`ORG_FEATURE_DEFS`, **default OFF**; lawn_landscape + home_builder profiles ON; ARX unchanged). Migration
`202611120060_customer_portal.sql` (NOT applied; after 202611100040 + 202611120020). Lives only on a company's own address
(`<company>.<base>/portal`; `portalOrgForRequest` = host fence `org`, anything else 404). Customers are NOT users: no second auth
system — a portal session is a row (`portal_sessions`) tied to ONE customer of ONE company.

- **Sign-in:** the customer types email or phone → `requestLoginLink` emails a one-time link to the address ALREADY ON FILE (never to
  the typed one); the answer + timing are the same for a match or a stranger. The link opens `/portal/enter` which does NOT use the
  link — only the "Open my account" POST (`/api/portal/enter`) does (mail scanners can't burn it). Tokens: 256-bit, only SHA-256 stored,
  link 20 min single-use (SQL `portal_consume_login_token`), session 14 days, cookie `portal_session` host-only httpOnly (never `Domain`).
  A link made for another company's address is refused and not burned. ONE door: `getPortalSession` (`lib/portal/server.ts`):
  checks host company, switch, customer still exists.

- **Only the emailed sign-in link makes a session.** Pay, signing and report links are all forwardable, so none of them opens the portal
  (a pay / signing link reaches only its own record on its own page; there is no `/api/portal/open`). A session also ends when the customer's
  email on file changes (`portal_sessions.email_key` is compared on every read; a link mailed to the old address is dead too) and by
  staff "Sign out of portal" on the Customer File (`revokeCustomerPortalAccess`, `POST /api/customers/[id]/portal-signout`, owners / managers / ops).
  Cookie is `__Host-portal_session` in production.

- **Everything a customer sees comes from `lib/portal/data.ts`**: every query `orgDb` + the customer id (or ids loaded for that customer in
  the same function), columns named (no `*`, never notes / costs / access notes / crew / pricing rules), view types only.
  Every id from a request (invoice, document, photo) goes through `findPortalInvoice` / `findPortalFile`. Break-in suite sweeps the
  routes; `lib/__tests__/customer-portal.test.ts` proves customer A2 can't reach A1 (same company) or B1 (another company).

- **Invoice balances (2026-12-23):** the portal invoice list reads THE balance rule (`loadInvoiceOwed`, lib/invoice-balance.ts): a job invoice on a job paid in full shows paid / $0 even when the job payments were never applied to it.
- **No new money path:** Pay = `POST /api/portal/invoices/<id>/pay` hands back a normal `/pay/<token>` link (`createPaymentLink`) and the
  existing Stripe checkout does the rest. Card: autopay OFF / remove / "add a card" (the existing save-card page — turning ON needs the
  customer's consent there). Contracts: signing = the existing `/contracts/sign/<token>` page; signed copy = `/api/files/signed/contract/<token>`.

- **Sharing is opt-in, documents only:** `documents.shared_with_customer` (default false), ONE writer `setSharedWithCustomer`
  (`lib/portal/sharing.ts`, `PATCH /api/portal-sharing`); "Show to customer" is on Customer documents and on each job Files row (owner / job
  board only). **Photos have no switch:** ONE rule, `lib/customer-visit-photos.ts` — a customer sees pictures from their OWN service visits
  (`customerVisitIds`); the `/m/<token>` "done" page (`messagePhotos`) and the portal both call it. Job photos are never shown.
- **Never a supplier cost file (Nathan, 2026-12-29):** a receipt or bill on a job cost can't be shared, and the portal leaves it out even when an old row is marked shared. Rule and readers: `access-and-permissions.md`, Supplier cost files.
- **A new version of a shared document stays shared (2026-12-22, Nathan; Drawings).** Replace Version copies `shared_with_customer`
  to the new row (`createReplacementDocumentVersion` in `lib/files/documents.ts`, read by `loadReplaceSource` in both replace routes;
  the column is named on the insert only when true, so it works before the portal migration). The old version is `superseded` and the
  portal lists `status = 'active'` only, so the customer sees the current version once. This is the one carry; the sharing writer is unchanged.

- **Messages are the thread, not a second store.** The customer's message = `postCustomerMessage` (`lib/threads/post-message.ts`): an
  `activities` row, `origin 'customer_portal'`, audience `team`, type `text` (job catch-up reads it as the customer's contact). Staff reply
  with the new audience **`customer`** ("To customer" on the thread composer; non-field roles only; reads like `team` for staff in
  `visibility.ts` and SQL `message_visible_to`); a reply to a customer's portal / text message or to a "To customer" message STARTS as "To customer" (`customerReplyStart`, one rule for composer and `postMessage`; only where `writableAudiences` offers it, so never field roles or a company with portal, customer emails and texting all off; staff can switch to Team; the composer says plainly who sees it and portal messages carry a "From customer portal" tag);
  the thread route then emails it via `sendCustomerReply` (company From; skipped for
  opted-out / suppressed addresses; the portal shows it either way). That email goes only with `customerMessages` ON and at least one automatic email type on; otherwise the reply is portal only. The portal reads ONLY its own customer's rows with audience `customer` or
  origin `customer_portal`, through the allow-list reader `lib/threads/portal-thread.ts` — never the staff visibility rules. The company is
  also emailed on a new customer message.

- **Limits (shared SQL counters `portal_take_attempt`, fail closed):** link requests 10 / 15 min per address, 3 / hour per identifier,
  5 / hour per customer; 30 sign-in taps / 15 min per address; 600 requests / 10 min per session; 10 messages / hour; pay links 20 / hour.
  **Audit:** `portal_login_events` (requested, sent, no match, blocked, login, failed, logout, staff sign-out) — only hashed address
  keys, never a token or raw email.

- **Roofing / job-based customers (2026-11-15; migration `202611150010`, NOT applied).** ROOFING STAYS OFF: `customerPortal` is still off for the roofing profile; the owner switches it on and ARX pilots with a handful. **Invite only** (`orgs.settings.customerPortal.inviteOnly`, default ON for the roofing profile, OFF for lawn/builder; owners edit it at Settings → Customer portal, `/admin/customer-portal`): only customers with `customers.portal_invited_at` get a sign-in link (an uninvited one looks like a stranger) or keep a session (`getPortalSession` re-checks, fails closed). Staff: Customer File → "Invite to portal" (`POST /api/customers/[id]/portal-invite` → `lib/portal/invite.ts`; emails the same one-time link to the address on file, 3 / hour per customer) and "Remove access" (`DELETE`: invitation + sessions + links).
  - **Job progress card** (`lib/portal/job-stages.ts` pure + `lib/portal/job-progress.ts`): Signed → Materials ordered → `<install> scheduled` → `<installed>` → Complete. NO status column: it reads `production_jobs.status`, the materials answer (`loadJobMaterialsState`, supplier orders), the trades' booked days (`syncJobScheduleFromTrades` already wrote the job's schedule; trades come from `work_orders`) and `evaluateJobCollection` (paid in full). Words: `install` / `installed` terms of the industry profile (same as the Customer File stepper). Cancelled **and** on-hold jobs show only the address and "Questions about this project? Contact us" — never a status word or a reason. **Upcoming visits** also lists the job's booked install days (2026-12-09, Nathan; this reverses the earlier rule that the card alone owned install days): `PortalJobInstall.visit` is set only for today-or-later, from the same `installWhen` result as the card, so the words are identical ("Week of ..." until the day is close). `visit.ymd` is what the customer is told (the exact day, or the Monday for a "Week of" row; the exact day of a week-only row never reaches the client). Merged with service visits and sorted by that date; trade name + address. A time window (`scheduled_time_start`/`_end`) shows only on an exact-day row and only while `SHOW_INSTALL_TIME_WINDOW` (`job-progress.ts`) is true; Nathan (2026-12-09): off — crew times vary, customers see the day only. Cancelled / on-hold jobs have none.
  - **Install dates:** one line per active trade (`tradeLabel`), "Week of <Monday>" until within `exactDateDays` (company setting, default 3, 0–14), then the exact day; computed on every load so an ops reschedule shows itself; a past day shows nothing.
  - **Job photos hidden by default** (`lib/customer-visit-photos.ts` `loadCustomerJobPhotos`, the one rule for list and download): a photo shows only when staff ticked it (`photos.shared_with_customer`) or the job's "Show crew photos to customer" is on (`production_jobs.portal_show_crew_photos`, one tap on Final Photos) AND it is one of the four walk-around angles on a trade. Staff switches: `PATCH /api/portal-sharing` `{photoId,shared}` / `{jobId,crewPhotos}` (owner / job board).
  - **Paperwork:** signed contract (existing), signed change orders (`/api/files/signed/change-order/<token>`), inspection reports with status `sent` (`/r/<token>`), documents only when ticked. Insurance / claim documents are ordinary documents: hidden until individually shared. Money: balance from `evaluateJobCollection`; financed jobs show "Financed through <lender>" (the signed contract's `finance_company` on this customer's own deal) and NO balance or loan terms; pay = the existing invoice Pay button (only when the job has an open invoice). Never selected: costs, commission, dealer fee, internal notes, crew names, access notes.
  - **Checkups card:** open `job_checkups` (due / booked) as "Checkup" / "Check-in call" with the month or the booked day — no result, notes or assignee. An ARX Care plan is a normal service plan (existing "Your service plan" card).

- **Pre-launch, texting (counsel):** quote follow-up texts count as marketing (written consent needed); the website checkbox wording `v1-2026-11` (`lib/sms/consent-text.ts`) needs counsel review before any company turns `texting` on.

- **Pre-launch (not blocking the prototype):** SMS sign-in (email only now), a staff view of `portal_login_events`, change-order signing
  inside the portal.
- **Membership packages (2026-12-05):** the "Your service plan" line for a package is its included services (`planScheduleText` with `loadPlanIncluded`; an unreadable list shows no line, never a wrong one), and once the company day is past the plan's `term_end_date`, "Membership · month to month since <date>" (`monthToMonthSince`). Detail: service-plans-and-visits.md, "Package renewal".

- **Stale agreements (2026-12-09):** `hideStaleContracts` (`lib/portal/contract-display.ts`, display only; staff see everything): an unsigned agreement whose link expired is hidden when it is $0, or when a signed one for the SAME DEAL (never by address: a gutter and a roof agreement at one address are different deals) was made on or after it. A NULL price counts as $0, so it is hidden only once the link has expired (a live one still shows). An expired one with nothing signed after it still shows ("contact us"). Open question for staff: nothing prompts them to void a superseded agreement.
- **Header (2026-12-09):** `components/CompanyMark.tsx` is the ONE logo-or-name rule for portal, pay, selections and quote pages: a logo shows alone (name in its alt text), the name is text only when there is no logo.
- **Message notice (2026-12-09, Nathan):** `notifyCompanyOfPortalMessage` (portal message, quote change request, inbound text) emails the company inbox AND the customer's owner = the owner of the deal the Customer File opens on (`pickDefaultDealRow`: active deal, else newest; the "closer" line on the Sales tab). Owner must be an active user of the company with an email and NOT a field role (canvasser, setter, inside sales ...: `canBeInspector` in `lib/checkups.ts`, the one rule; the mail's reply-to is the customer) (`resolveCompanyRecipient`; its admin fallback is refused: no owner = inbox only). Separate sends, same address once, one failure never blocks the other.
