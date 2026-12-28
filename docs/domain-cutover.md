# Moving the CRM to arxcapitol.com

Old address: `arx-internal-crm.vercel.app`. New: `arxhome.arxcapitol.com` (the company address; the bare `arxcapitol.com` is refused once `APP_BASE_DOMAIN` is set), later `<company>.arxcapitol.com` per company.

**Addresses (Nathan, 2026-11-12):** ARX Roofing is `arxhome.arxcapitol.com` (`orgs.subdomain = 'arxhome'`). `arx.arxcapitol.com` is reserved for managing CRM customers (migration 202611230090 + `RESERVED_SUBDOMAINS`).
The old address keeps **serving** for the whole overlap. Since 2026-12-28 its sign-in page and most staff pages redirect to the company's address (below).

## What the code does now (branch `feat/app-domain-cutover`)
- Every link (customer, staff email, crew invite, OAuth callback, copied links) comes from ONE helper, `getAppUrl(org?)` in
  `lib/app-url.ts`: the company's own address when one is passed (`org.appUrl` — nothing stores it yet), else
  `NEXT_PUBLIC_APP_URL`. **There is no fallback host.** Missing/malformed = logged error; routes whose whole job is a link
  (contract create/send, change order "send to customer", report email, review link, employee agreement, admin password
  reset) refuse with a 500 *before* writing anything; flows where the link is extra (signing confirmations, sale alert,
  notifications) finish and leave the link out. `/api/health` is unchanged.
- The hardcode ratchet has a `host` group: no `vercel.app` / `arxcapitol.com` literal may be added to app code.
- `/canvass` on any address that is not `NEXT_PUBLIC_APP_URL`'s host (not localhost, not a Vercel preview) shows
  "We've moved": it sends the knock queue (localStorage), job photos (`arx-job-photos`) and report photos
  (`arx-report-pending`) saved on that phone — they belong to the old address and can't be read from the new one — and
  only when the count is zero shows "Tap to continue at arxcapitol.com" (same path). `/canvass` never redirects by itself.
  "Continue anyway" appears (naming what stays behind on the old address) when the only things left cannot be sent
  from there — knocks the server refused with a permanent 4xx (kept, marked "needs attention"), or photo storage that
  can't be read — or after 3 tries online. Crew links on the Crews list, the signing page's download link and morning
  email links degrade (no link / relative link) instead of failing when the address is missing.
- `/api/*`, `/r`, `/crew`, signing pages and every other customer page never redirect: they keep working on the old address.
  Staff pages do ("Staff pages redirect from the old address" below).
- Logout clears the real session cookie (single and chunked) and redirects relatively, so it stays on whichever host it
  was opened on. Sessions are per host: **everyone signs in once on the new address.**
- iOS reads its server from build setting `CRM_BASE_URL` (Info.plist `CRMBaseURL`), currently the old address.
- Weather worker scripts require `WEATHER_SWATHS_INGEST_URL`; there is no default host.

## Config checklist (outside the repo)
**Never point `NEXT_PUBLIC_APP_URL` or the iOS `CRM_BASE_URL` at the bare domain `arxcapitol.com`.** Once `APP_BASE_DOMAIN` is
set the bare domain is refused (no company), and links built from it would die. Go straight from the legacy host
(`arx-internal-crm.vercel.app`) to the company address `https://arxhome.arxcapitol.com` (needs the web name `arxhome`, migrations
202611100070 / 202611100095). The code refuses the bare domain (`lib/__tests__/company-host.test.ts`).
| # | Where | Change | Keep old during overlap? |
|---|---|---|---|
| 1 | GitHub repo variables | `WEATHER_SWATHS_INGEST_URL` = `https://arxhome.arxcapitol.com/api/cron/weather-swaths-ingest`, `LIDAR_INGEST_URL` = `https://arxhome.arxcapitol.com/api/cron/lidar-ingest`. **Check both are set before merging** — the weather worker no longer has a default. | n/a |
| 2 | Vercel → Domains | Add `arxcapitol.com` (and `www` → apex). Later `*.arxcapitol.com` (wildcard needs Vercel nameservers). Leave `arx-internal-crm.vercel.app` attached with **no redirect in Vercel** (the app itself redirects staff pages; a Vercel-level one would break `/canvass`, `/api/*` and the iPhone app). | yes |
| 3 | Vercel → Settings → Environment Variables | `NEXT_PUBLIC_APP_URL=https://arxhome.arxcapitol.com` for Production **and** Preview (no value = links fail loudly there). Redeploy: NEXT_PUBLIC values are baked in at build. Keep "Automatically expose System Environment Variables" ON (the hand-off skips previews via `NEXT_PUBLIC_VERCEL_ENV`). | n/a |
| 4 | Vercel env | `GOOGLE_REDIRECT_URI` = `https://arxhome.arxcapitol.com/api/auth/google/callback`, or delete it (it is then derived from the app address). | n/a |
| 5 | Google Cloud → OAuth client | Add redirect URI `https://arxhome.arxcapitol.com/api/auth/google/callback` (keep the old one). OAuth consent screen → Authorized domains: add `arxcapitol.com`; update home/privacy links. Stored refresh tokens keep working. | yes |
| 6 | Supabase → Auth → URL configuration | Site URL `https://arxhome.arxcapitol.com`. Redirect URLs: add `https://arxhome.arxcapitol.com/reset-password` and `https://*.arxcapitol.com/reset-password`; keep the old host's entry. Check email templates that use `{{ .SiteURL }}`. | yes |
| 7 | Google Cloud → Maps JS key | HTTP referrers: add `https://arxhome.arxcapitol.com/*` and `https://*.arxcapitol.com/*`. | yes |
| 8 | Website (arxroofing.com Vercel project) | `NEXT_PUBLIC_CRM_PUBLIC_ESTIMATE_URL` → `https://arxhome.arxcapitol.com` (instant estimate). | old keeps working |
| 9 | Lead sources (Zapier/Facebook/forms) | Re-point any `…/api/webhooks/leads?token=…` URL to the new host (Admin → Campaigns now shows the new address). | yes |
| 10 | iOS (Xcode) | Build setting `CRM_BASE_URL` → `https://arxhome.arxcapitol.com`, ship via TestFlight/App Store. Old builds keep calling the old host. | yes |
| 11 | Intuit developer app "ARX" → Settings → Redirect URIs, then Vercel env | Add `https://arxhome.arxcapitol.com/api/integrations/quickbooks/callback` (keep the vercel.app one), then set `INTUIT_REDIRECT_URI` to it and redeploy. Connected QuickBooks companies keep working (tokens are not tied to the address). | yes |
| 12 | AI apps (Claude / ChatGPT) | Each person re-adds the connector with `https://arxhome.arxcapitol.com/mcp` (Settings → Connect your AI shows it). Old connections stop when the vercel.app address does. | n/a |

## Cutover order
1. GitHub variables (#1) — they work on either host.
2. Domain live in Vercel (#2); confirm `https://arxhome.arxcapitol.com/api/health` answers.
3. Allow-lists (#5, #6, #7) — before any link points at the new host.
4. Set `NEXT_PUBLIC_APP_URL` / `GOOGLE_REDIRECT_URI` (#3, #4) and deploy this branch.
5. Smoke test on the new host: sign in, admin password reset email, Google Calendar connect, assign a crew (invite crew link),
   create + sign a contract, share a report `/r` link, review link, canvass knock offline → online. On the old host: `/canvass`
   shows "We've moved", the link appears only after the queue empties; `/api/*`, `/r`, `/crew` still answer.
6. Website + webhooks (#8, #9), then iOS (#10).
7. Tell reps: open the canvass app once on the old icon, wait for "Everything is sent", tap through, sign in, add the new
   address to the home screen, delete the old icon.

## How long the old address keeps serving
At least **60 days**, and until all of these are true:
- Vercel logs show no `/canvass` page loads on the old host for 14 days (every rep has handed off).
- No iOS build with the old `CRM_BASE_URL` is still in use.
- 30 days past the last crew day of any invite created before step 4 (crew links in old invites point at the old host).
- No external caller still posts to the old host (webhooks, GitHub workflows — check function logs).

## Staff pages redirect from the old address (built 2026-12-28, Nathan)
`lib/old-address.ts` decides, `middleware.ts` answers a **307, no-store** to the same path and query. "Old address" is
`handoffTarget` (`lib/host-handoff.ts`), the one definition the "We've moved" notice uses: never localhost, a preview, a company
address, the configured address itself, or with `NEXT_PUBLIC_APP_URL` missing, malformed or on the bare product domain.
- **Moves:** `/login` and staff pages, only when a person opens the page (GET/HEAD navigation; no data fetch, prefetch, frame,
  server action or file). Moving around inside an already open old tab does not move it; the next full page load does.
- **Stays:** `/api/*`, everything in `lib/public-paths.ts` except `/login`, and `KEPT_ON_OLD_ADDRESS` in `lib/old-address.ts`
  (each with its reason): the door-knocking app, pages that keep unsent work on the device, the proposal page the iPhone app
  opens, AI app sign-in and approve links, secret links, support. `/login?next=<a page that stays>` stays too. A query that may
  hold a secret (`token`, `code`, …) stays. A support session is never redirected.
- **A new page that keeps unsent work on the device must be added to that list** (`lib/__tests__/old-address.test.ts` fails otherwise).
- **Whose address:** signed out → `NEXT_PUBLIC_APP_URL`. Signed in → the person's own company address, looked up only at that
  moment (Supabase checks the session first). No web name, or the lookup fails → the old address serves them as before.
- **Signed out and from another company:** they land on the configured company's sign-in, which refuses them with the same
  words as a wrong password. They need their own company's address. Nothing names their
  company. Each try counts as a failed sign-in (`lib/login-throttle.ts`), so ten in 15 minutes pause that account's sign-in from there.
- **Left behind:** clock taps made with no signal on Today or the dashboard (company time clock on) wait on the phone at the old
  address and Today no longer opens there. They send when the same person opens a job page (`/ops/jobs/<id>`) or,
  for a crew lead, My day (`/my-day`) on the old address.
- **Signing out with something unsent** goes to `/login?next=<a page that sends it>` (`signInAfterSignOut`, `lib/sign-out.ts`), so the next
  sign-in is on this address too.
- **Off switch:** Vercel env `OLD_ADDRESS_REDIRECT=off`, then redeploy.
- Cookies do not follow a redirect to another host: anyone redirected signs in once on the new address.

## Later redirects: not built
- **`/canvass`** and the other kept pages: only once the first condition above holds.
- **GET customer links** (`/r/…`, `/crew/…`, `/contracts/sign/…`, `/change-orders/sign/…`, `/api/files/signed/…`): may 308
  once the overlap ends — customers' old emails keep working through the redirect. Keep the old domain attached forever
  for this; never let it lapse.
- **`/api/*` last, or never**: a 308 on a POST drops the `Authorization` header in many clients when the host changes
  (Python `requests`, some mobile stacks), and old iOS builds call it directly. Only after every API caller is on the new host.

## Before setting `APP_BASE_DOMAIN` (company addresses on)
- **Every active company needs a web name first** (`orgs.subdomain`; ARX e.g. `arx`). Apply migrations 202611100070 and
  202611100095, then `update public.orgs set subdomain = '<name>' where id = '<org id>'` for each company with an active user.
- A company with no web name still gets links on the legacy `NEXT_PUBLIC_APP_URL` address, with a warning in the logs
  ("has no web name"). If `NEXT_PUBLIC_APP_URL` is itself under `APP_BASE_DOMAIN` (the bare domain or a company address),
  that company gets **no link at all** (contract/report/review/reset sends refuse with "app address is not configured";
  optional links are left out), because those addresses refuse it. So: keep `NEXT_PUBLIC_APP_URL` on the legacy host
  until every company has a web name.
- Check: `select id, name from orgs o where subdomain is null and exists (select 1 from users u where u.org_id = o.id and u.active)` returns nothing.

## Renaming a company's web address
Change `orgs.subdomain`. The old name is kept automatically (`org_subdomain_aliases`, migration 202611100095) and
every request on it gets a 308 to the same path on the new address, so links already sent (reports `/r`, crew `/crew`,
signing pages, review links, staff emails) keep working. New links use the new name. A former name can never be taken
by another company; the same company may take it back. Staff sign in again on the new address (cookies are per host).
Supabase/Google allow-lists use the wildcard, so nothing else changes.

## Per-company addresses (later)
`getAppUrl(org)` already takes the company: when a company's own address is stored, pass it as `org.appUrl` and every
link follows. Host → company routing (which company a request is for) is a separate task. Each new company host also
needs entries #5–#7 (the wildcards above cover them).

## Database migrations — apply order (invoices)
- `202611100040_job_invoices_org_scope.sql` MUST be applied before `202611110060_customer_invoices.sql`. 0060 replaces the
  org trigger 0040 creates and relies on `job_invoices.org_id`; applied alone it fails.
- Full order for invoicing recurring service: 202611100040 → 202611110010 (properties) → 202611110030 (service plans) →
  202611110040 (sales tax) → 202611110060 (invoices without a job). Then the code. DB test:
  `supabase/tests/run-customer-invoices.sh` (throwaway local Postgres only).
- Online payments: `202611120020_online_payments.sql` after 202611110060 (and 122_job_payments_idempotency). Setup:
  `docs/online-payments.md`. DB test: `supabase/tests/run-online-payments.sh`.
- Move from Jobber: `202611120040_jobber_import.sql` AFTER 202611110010, 202611110020 (custom fields), 202611110030,
  202611110060 AND 202611120020 (online payments) — it replaces 0020's `record_customer_invoice_payment` (8 args),
  `record_customer_invoice_refund` and `job_invoices_void_guard` with copies that also count `paid_outside_cents`.
  Re-applying 0060 or 0020 after it would drop that; apply in order. DB test:
  `supabase/tests/run-jobber-import.sh`.
- Move signed documents: `202611190010_signed_documents_import.sql` AFTER 202611120040 (Jobber import: it widens that
  migration's `import_runs` source check and one-open-run index) and 202611110010. Additive; docs: `docs/signed-documents-import.md`.
- Hourly billing: `202611120030_hourly_billing.sql` after 202611110060 (it writes `job_invoice_items.unit` / `work_order_id`
  and the per-hour plan basis on 202611110030's tables); also needs 202611100090 for price-book items priced "per hour".
  Then the code. DB test: `supabase/tests/run-hourly-billing.sh`.

## Full migration apply order (integration/multi-company, rounds 5-6)
**Phase 1 — before the code, in this order** (each file's header has its own detail):
202610280010, 202611030010, 202611030020, 202611050010, 202611060010 (the generic settings merge), 202611060020,
202611060030, 202611100030, 202611100040 (before 0060 below), 202611100070 (company web address) and 202611100095 (old
addresses; needs 0070) and 202611100080 (Google connect on a company address) — **all three before setting
`APP_BASE_DOMAIN`**, 202611100090 (hourly / monthly / per-visit units; before 202611120030), 202611110010, 202611110020,
202611110030, 202611110040, 202611110060, 202611110070, 202611120010, 202611120020 (online payments), 202611120030 (hourly
billing), 202611120040 (Jobber import), 202611120050 (customer messages), 202611120060 (portal), 202611120080 (project
tools), 202611120090 (purchase orders), 202611130010, 202611130020 (AI connector), 202611130050 (QuickBooks),
202611130070 (quote approval), **202611210010 then 202611210020 (QuickBooks sync columns, then the outbox lock-down: both BEFORE the code; the second drops the org-wide outbox policies, which let any signed-in member read payment events)**, 202611140010 (rpt_invoices), 202611140070 (payroll advances / approval links), 202611150010
(portal roofing), 202611150070 (AI connector writes), 202611160010 / 202611160020 / 202611160030 (signing safety, below),
202611170010 (texting; after 120050 and 120060). Then the signing-safety backfill (below).
**Phase 2 — deploy the code.**
**Phase 3 — only after the code is live:** 202611160040 (drops the contracts' `signing_token` default — the code that was
live before still relies on it), 202611100050 (drops every storage policy on `files`; needs the files-bucket phase-2 code),
then 202611020020 → 202611020010 (files bucket private; read both headers first), 202611100010 (drops the old brand
merge), and 202611100020 one release after the code ships.
All numbers are unique.

## Database migrations — apply order (signing safety, PR0)
- `202611160010` (drops the anon policies; prod already closed) → `202611160020` (evidence columns, token-hash columns,
  contracts' `signing_token` loses NOT NULL; its default STAYS until `202611160040`, applied after the code is live) → `202611160030` (signing recovery columns). **All three BEFORE the code**: the sign routes write `customer_user_agent`, `signing_token_hash/enc`,
  `signing_steps`, `signing_finalize_lease_at`, and creators stop writing the plaintext `signing_token` (a NOT NULL there would
  reject new contracts). Links already sent keep working (plaintext still accepted).
- `202611160040_drop_signing_token_default.sql` goes AFTER the code is live (never before: the old code relies on the default).
- Backfill: run `supabase/data-fixes/2026-11-11_signing_recovery_backfill.sql` right after 0030, then **again right after
  the code deploys** (contracts the old code signed in between). It is idempotent and skips rows the new code has touched.
