# Customer messages, morning email and storm hits

> Read this when you touch: `lib/customer-messages*.ts`, `lib/customer-email-layout.ts`, `lib/customer-message-channels.ts`, `/m/[token]`, the morning update email, `lib/today.ts` queues, `/api/cron/storm-opportunity-alerts`, `lib/sms/`.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Automatic customer messages (2026-11-12)

Switch `customerMessages` (`ORG_FEATURE_DEFS`, **default OFF**; lawn_landscape profile ON) AND each message turned on by an
owner at Settings → Customer messages (`/admin/customer-messages`, `/api/admin/customer-messages`; nothing stored = every
message OFF) — ARX is unchanged unless both. Migration `202611120050_customer_messages.sql` (NOT applied; after 202611120030).

- **Messages:** visit reminder (N days before, one email per customer per visit DAY whatever the visits/properties; date,
  company-wide arrival window text, what = plan name (+ step label), the company's gate/pets note — never the gate code), "on
  the way" (crew taps "On my way" on `/crew/day/<token>`, route `.../visits/[id]/on-the-way`; sent at once, even in quiet
  hours), "done" (queued by `applyVisitAction` → `queueVisitDone` only for a visit done on the day it sits; sent 15 min later
  by the cron so a reopen cancels it; optional photos link), quote follow-up (days after sent, the ONE waiting rule
  `listUnsignedProposals` in lib/today.ts; button = the pending contract's signing link if one exists), invoice reminder (days
  from `due_at`, else the sent day; pay link when online payments are ready; an autopay customer is held while an automatic
  charge has no result — open/processing — and hears after a failed one). Invoice reminders never go for a cancelled job's
  invoice, and the balance is THE balance rule, lib/invoice-balance.ts, so a job paid on the job page is never dunned
  (2026-12-23).

- **Rules** `lib/customer-messages.ts` (pure: settings, keys, timing, words for email AND sms text). **Layout** for any
  branded one-button customer email: `lib/customer-email-layout.ts` (`renderCustomerEmail`; footer = company name, postal
  address as a maps link, tap-to-call phone, website, unsubscribe) — the home for Known Redundancy KR-67. **Channels**
  `lib/customer-message-channels.ts` (email via SMTP + List-Unsubscribe / one-click; `sms` slot defined, `available()`
  false — wire a provider there, nothing else changes).

- **ONE sender** `lib/customer-messages-db.ts`: cron `/api/cron/customer-messages` every 15 min (`loadCronOrgs`, company
  time zone, quiet hours `quietStart`→`quietEnd`, default 8 PM–8 AM). Every message = one `customer_messages` row keyed
  `(org_id, message_key)` — the insert IS the claim; `deliver` claims (queued|failed → sending, conditional), RE-CHECKS
  the facts (visit still that day and open, quote still waiting, invoice still open, not opted out / suppressed), sends,
  records sent / skipped(reason) / cancelled(reason) / failed (≤ 3 tries, 30 min then 2 h). A row stuck in `sending` > 15
  min is closed failed and never retried (it may have gone out). Steps due only within 3 days of their day (an old quote /
  invoice when the switch is turned on gets nothing). Caps: 100 sends per company per run, 4 per address per 24 h.

- **Review rules (2026-11-12):** every builder re-checks at send time that its message is still ON (else cancelled
  'turned_off') and still inside its late window (else skipped 'too_late'). **Identity:** From = the company's own name +
  email (`orgs.name/email`), Reply-To the same, postal address `orgs.address` — read by `companyIdentity` straight from the
  row, never `resolveOrgBrand`'s legacy fallback; any of the three blank → nothing is sent, due rows become `blocked`
  (re-tried hourly, sent once fixed if still in their window), Settings lists the fix and owners get "Customer emails are
  stopped" on Today (`loadCustomerMessagesBlockedQueue`). The SMTP account must be allowed to send as that address.
  **Claim + daily cap are ONE SQL step** `customer_message_claim` (per (company, address) advisory lock; counts sent,
  sending and failed-with-tries-left rows by the address recorded at claim). **Timeouts / dropped connections = unknown**:
  retried only after 6 h, with the same Message-ID (`<cm-<row id>@<company host>>`) and the same links (link token =
  HMAC of the row id, env `CUSTOMER_MESSAGE_LINK_SECRET` else the service key). JS mirror of the claim: in
  `lib/__tests__/customer-messages-db.test.ts` (KR-48 pattern).

- **Opt-outs:** office "Don't email this customer" (`customers.messages_off_at/by`, Customer File → Automatic emails card,
  `/api/customers/[id]/messages`, anyone who may edit the customer); unsubscribe link `/m/<token>?stop=1` + one-click POST
  `/api/m/<token>/unsubscribe` (public, host-fenced, hashed per-message token) → `customer_message_suppressions`
  (`suppressAddress` is the ONE writer — a provider's bounce/complaint webhook must call it) + the customer flag; turning
  back on needs "the customer asked". A 5xx on the recipient at send time suppresses as bounced. **Not visible over plain
  SMTP:** later bounces (DSN mail) and spam complaints — needs a provider with webhooks.

- **A visit's own arrival window (2026-12-22):** the reminder and "on the way" read it through `loadVisitTimes` (display only; before migration 202612220210 none). One shared window replaces the company-wide `visitWindow` text; mixed or different windows on one day → per-stop "Arrives" rows only (the company-wide text is dropped so it can never contradict a row); "on the way" adds an "Arrival window" row and a line in the text only while the window is still ahead. No window = the old wording, byte for byte.

- `/m/<token>` (public) also shows a "done" visit's photos (signed 1 h URLs) for 90 days.

## Morning update and storm hits

- **Morning update "Today" + per-person focus (2026-11-05).** The owner morning email opens with "Today", built from the SAME queue loaders as the `/today` screen (`lib/today.ts`) — never a second query set. Each recipient is Everything (owner exceptions) or Crews only (crews this week + jobs to schedule, and "Needs you" narrowed to the no-dollar ops rows), set per person on Admin → Email Blasts (`email_blasts.morning_update.user_focus`, only 'crews' stored). Email rows show job/proposal numbers, never customer names or addresses (`QueueItem.ref/note`) — the storm-hits call list below is the one exception. "Waiting for a signature" is ONE rule, `loadUnsignedProposals`: status 'sent', deal not won/lost, aged by `sent_at ?? pdf_generated_at ?? created_at` (the builder never wrote `sent_at` before this date; it now stamps it on first save as sent).

- **Storm hits → owner morning email, not a separate email (2026-11-06, Nathan).** The storm-alert cron (`/api/cron/storm-opportunity-alerts`) still matches storms to open deals, writes `storm_opportunity_alerts`, notes the deal and routes it to the inside-sales storm queue — **keep that queue**. Its own digest email is DELETED (it never sent once: 0 of 126 alerts emailed; `email_sent_at` is no longer written). Instead `loadStormHitsQueue` (`lib/today.ts`) reads those rows (last 3 days, open deals and sold customers — lost drop off, one line per deal, biggest hit) and the morning email's **Everything** version leads "Today" with it as a call list: customer name + tap-to-call phone (the one queue allowed to carry customer details; never addresses). Crews-only never loads it, and it is NOT on the `/today` screen (every admin sees that; ops don't need it). Inside sales currently has nobody watching (call-center rep gone). **Next step decided, not built:** storm hits go to the rep who was working the account, so no one person is spammed — confirm which field means "working the account" (closer `owner_user_id` vs `assigned_user_id`) before building. Timing: the storm cron runs at 09:15 UTC (4:15am EST / 5:15am EDT) — after weather-refresh (09:00 UTC) and before the 5:30am ET email in both seasons (it was 10:00 UTC, which missed the email all summer). Spotter reports can lag a day, and radar hail swaths (`weather-mrms-ingest.yml`, scheduled 10:00 UTC, observed landing ~noon ET) cover the previous day, so a storm usually reaches the list the morning after it lands. The list also marks deals the cron did NOT route because a rep is already working them (`routed = false`). **Sold customers are included (Nathan, 2026-11-07):** `won` deals are matched too (`isStormCustomer`), with no inspection-history requirement (9 of 47 sold deals had none). They get a deal note only — written as `type 'note'`, `origin 'system'`, `audience 'sales'` with service wording (`buildStormCustomerNote`), never `status_change`, because job catch-up counts status changes as job movement — and are never routed, reassigned, reopened, or pinged to inside sales — and show on the list as "customer" (some sold jobs are not installed yet). A close on the calendar never hides a customer. Known gap: a won deal whose job was cancelled would still list (0 such today; the opportunity↔job link has two answers, Known Redundancy KR-10b).
- **Texted card link after a door sale (2026-12-28):** `sendPayLinkText` with `saleId` instead of an invoice (kind `pay_link`, no new kind): same consent, opt-out, hours, caps and 3 an hour, per sale; the sale is re-checked just before it goes. A door customer with no OK to text on record is refused in plain words and the QR code is used.
