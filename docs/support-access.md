# Support access (how the product owner and support staff enter a customer company)

One audited door, modelled on Salesforce "Grant Account Login Access" + "Login As". No passwords are shared. Migration `202611260010_support_access.sql` (apply before the code).

## Rules
- Every company except the operator's own must GRANT access first (Settings → Support access, owners only): 1 day, 1 week, 1 month or 1 year. The owner can end it any time. One live grant per company.
- The operator's own company is always on: `orgs.support_access_always = true`, set only by the server or a direct SQL session (guard trigger, same pattern as `is_demo`). A company user cannot set it.
- Only people in `platform_support_staff` can use `/support`. The table has no policies and no browser access; rows are added by SQL.

## Add a staff member / turn the operator's company on (SQL, operator only)
```sql
insert into public.platform_support_staff (user_id, added_by)
values ('<users.id of the staff member>', '<users.id of whoever adds them>');

update public.orgs set support_access_always = true where id = '<operator company id>';
```
Staff are users of the operator's company until the platform address is set up; after that, users of the platform org (HQ setup below). Deactivating the user (or deleting the row) ends their access on the next request.

## How it works
1. Staff sign in and open `/support` (a 404 for anyone else). With the platform address on (below, "HQ"), that is `hq.<APP_BASE_DOMAIN>` with the platform account; before that, the operator's own company address.
2. "Enter as owner" or "Enter as a specific user" (`POST /api/support/enter`) checks staff row, live grant / always-on and the target user, writes the `enter` log row (no log = no entry) and sets the cookie `arx_support`: signed (key derived from the service key), httpOnly, host-only, at most 8 hours and never past the grant. When the current address may not serve that company (host fence; a client header never decides), the session is handed to the company's own address with a one-minute, single-use token (`/api/support/handoff`), which sets the cookie there: from hq as a POST form body (`{ handoff: { action, token } }`; the company address accepts it only when `Origin` is exactly the platform address, so the token is never in a URL, log or history), elsewhere as a GET link (kept for the overlap; 404 once `SUPPORT_HQ_ONLY=1`). Exit answers `redirect` = the platform screen on hq (built from env) once `SUPPORT_HQ_ONLY=1`; during the overlap it returns to this address's home, as before. Its one-time id is written with the `enter` log row (`support_access_log.handoff_id`, unique), so a second use is a 404.
3. `resolveAuth` (`lib/auth.ts`) is the only place the cookie becomes a profile. EVERY request re-checks staff row, staff account active, live grant (or always-on) and the acting-as user (same company, active). Ending a grant therefore kicks support out on the next request. The company fence (`DEPLOYMENT_ORG_ID`, host) applies to the ACTING profile's company: a company's copy or address admits support into that company only. Anything short of fully valid = no support powers (the ordinary path runs).
4. View mode (default): middleware answers every write (POST/PUT/PATCH/DELETE, API or server action) with 403 "Support view mode" before any route runs; `requireAuthApi` refuses too (backstop, fails closed if the method header is missing). Only exit and upgrade stay open. The same rule (`supportRequestRefusal`, lib/support/token.ts) runs in middleware and in `resolveAuth` for every entry point (`requireAuthApi`, `requireAuth` in server actions, `getAuthContext`). "Switch to full" in the banner (`POST /api/support/upgrade`) logs `upgrade` first, then reissues the cookie as full. Full mode logs every write (`write`, method + route) before it runs; a write that cannot be logged is refused. One `write` row per request. Refused in EVERY mode (they would leave a credential that outlives the grant): connecting Google or QuickBooks, approving an AI app (`/api/auth/google*`, `/api/integrations/quickbooks*`, `/api/oauth*`, `/oauth*`, any method incl. GET). Refused even in full mode: the company's own Support access settings, users and passwords (`/api/admin/users`), AI connector keys (`/api/admin/ai-connector`), push devices (`/api/mobile/push-token`).
5. Outbound blocks (`lib/support/send-guard.ts`, decided on the signed cookie of the REQUEST, so crons and webhooks are untouched), each logged `blocked_send`: customer emails (the mail door `lib/demo-org-mail.ts` refuses), texts, customer messages (`loadSendContext`), payment links, Stripe writes, supplier orders, calendar invitations (`calendarSendUpdates` answers `none`), push, QuickBooks outbox enqueue. Same single doors the demo company uses; a support session refuses instead of faking "sent".
6. Banner: `components/support/SupportBanner.tsx` in the root layout (every page): "Support access — viewing {Company} as {User} (view only | full)", Switch to full, Exit (logs `exit`, clears the cookie).
7. The company sees its own log (who, when, as whom, what) in Settings → Support access. The log is append-only: the app role can only read and add rows, and an update trigger refuses changes.

## HQ: the platform's own address (2026-12-07, Nathan)
`hq.<APP_BASE_DOMAIN>` (hq.arxcapitol.com) is the platform's address; ARX Roofing is a subscriber company like any other.
- **What it serves** (middleware.ts + `isPlatformPath` in lib/company-host.ts): `/support` (and anything under it), `/login`, `/api/auth/{login,logout,refresh}`, `/api/support/{enter,plans,profile}`, static files. `/` → `/support`; every other path is 404 (no CRM pages, no password-reset, no hand-off / exit / upgrade, which run on the company's address). A support cookie is ignored there. The sign-in page shows the product name and "Platform staff only." (no company, no reset form); a sign-in there lands only on `/support` (any other `next` is replaced).
- **Sign out**: a Sign out button on `/support` (hq only) and on hq's not-found pages (`GET /api/auth/logout`, back to hq's sign-in).
- **Who signs in**: the platform account, a user of the **platform org** (env `PLATFORM_ORG_ID`): an org with no subdomain, no company data and an empty plan. `fenceAllowsOrg` admits that org ONLY on the platform address, and the platform address admits nothing else, so the platform account cannot sign in on a company or legacy address and a company login (Nathan's ARX login included) cannot sign in on hq. The platform org is left out of crons (`loadCronOrgs`), the Plans list and plan / profile changes, and it can never be entered: `enterSupportSession` and `checkSupportSession` refuse it and `listSupportCompanies` leaves it out, even if a grant or always-on row ever named it. Exception to the fence: the KR-4 hand-rolled-cookie routes (`SUPPORT_OWN_TOKEN_ROUTES`) check a raw token, not `resolveAuth`, so on a company or legacy address they would still accept the platform account's token; they then see only the platform org, which has no company data.
- **Flags (env, read in middleware)**: `PLATFORM_ORG_ID` unset = hq is a reserved name like any other (404) and everything is exactly as before (`middleware-platform-matrix.test.ts` snapshot, recorded on main before the change). Set = hq is live, and company / legacy addresses keep `/support` (overlap). `SUPPORT_HQ_ONLY=1` (only honoured with `PLATFORM_ORG_ID`) = company, legacy and bare addresses 404 `/support` and `/api/support/{enter,plans,profile}`, and the GET hand-off link is off. Hand-off (POST), exit and upgrade stay on company addresses. `DEPLOYMENT_ORG_ID` must stay unset where hq is served (they disagree → closed).
- **Reserved name**: 'hq' is in `RESERVED_SUBDOMAINS` and migration `202612070050_reserve_hq_subdomain.sql` (NOT applied; replaces the CHECK, needs Nathan's click; the code refuses 'hq' without it). 'arx' stays reserved.
- Tests: `lib/__tests__/platform-host.test.ts`, `platform-login.test.ts`, `middleware-platform-matrix.test.ts`.

### HQ setup (Nathan; in this order)
1. **Vercel → Domains**: add `hq.arxcapitol.com` (not needed if `*.arxcapitol.com` is attached). **DNS**: if the wildcard does not cover it, CNAME `hq` → `cname.vercel-dns.com`. Supabase redirect URLs and the Maps key already use `*.arxcapitol.com`.
2. **Supabase → Authentication → Users → Add user**: email `<PLATFORM_EMAIL>`, a password you choose, Auto Confirm on. Copy the new user's id. (Nobody else creates this account or sets its password.)
3. **Supabase → SQL editor** (replace `<AUTH_USER_ID>`; run once):
```sql
begin;
with platform as (
  insert into public.orgs (name, plan_entitlements)  -- no subdomain, empty plan: every module off
  values ('ARX Capitol Platform', '{}'::jsonb)
  returning id
), staff as (
  insert into public.users (id, org_id, email, full_name, role, active, is_super_admin)
  select '<AUTH_USER_ID>'::uuid, platform.id, '<PLATFORM_EMAIL>', 'Nathan Hall (platform)', 'admin', true, false
  from platform
  returning id, org_id
)
insert into public.platform_support_staff (user_id, added_by)
select id, id from staff
returning user_id, (select org_id from staff) as platform_org_id;
commit;
```
   Copy `platform_org_id` from the result. (The orgs insert trigger also gives the org default trade rows; harmless.)
4. **Verify before you deploy** (SQL editor, replace `<platform_org_id>`): expect `subdomain` null, `original_brand` not true, `users` = 1 and `staff_users` = 1.
```sql
select o.id, o.subdomain, o.original_brand,
  (select count(*) from public.users u where u.org_id = o.id) as users,
  (select count(*) from public.users u join public.platform_support_staff s on s.user_id = u.id where u.org_id = o.id) as staff_users
from public.orgs o where o.id = '<platform_org_id>';
```
   Then **Vercel → Environment Variables (Production)**: `PLATFORM_ORG_ID=<platform_org_id>`; redeploy. (A wrong id is also logged loudly: `/support` on hq and the deploy health check (`/api/health` with the cron secret, `platformOrg`) run `platformOrgProblems` and `console.error` "PLATFORM_ORG_ID IS MISCONFIGURED" if the org is missing, has a web address, is the original company, or has a user who is not platform staff.) Check: sign in at `https://hq.arxcapitol.com`, enter a company that allows support (view only), upgrade, exit (you land back on hq). `/support` still works on the company addresses (overlap).
5. When that works: `SUPPORT_HQ_ONLY=1`; redeploy. `/support` is now only on hq. Optional, separately: remove the ARX user's staff row (`delete from public.platform_support_staff where user_id = '<ARX user id>';`) and decide on ARX's always-on flag (below).
- **Rollback**: unset `SUPPORT_HQ_ONLY` (and/or `PLATFORM_ORG_ID`) and redeploy.
- **Change the platform login email later** (e.g. to an arxcapitol.com address): Supabase → Authentication → Users → the platform user → change email (confirm from the new inbox), then in SQL `update public.users set email = '<new email>' where id = '<AUTH_USER_ID>';`. The id, staff row and org stay the same. The new email must not already belong to another Supabase user.
- **ARX's `support_access_always`** (not changed): while it is true, staff enter ARX without a grant. Setting it null (`update public.orgs set support_access_always = null where subdomain = 'arxhome';`, rollback: `= true`) makes ARX like every company: an ARX owner grants 1 day / week / month / year in Settings → Support access (the card then shows the grant controls), ARX leaves the hq company list while no grant is live, and nothing else reads it.
- Pre-launch: turn on Supabase MFA for the platform account.

## Other auth paths (checked)
- `requireAuth` / `requireAuthApi` / `getAuthContext`: support-aware (above).
- Hand-rolled-cookie / raw `auth.getUser` routes and pages (Known Redundancy 3b, `SUPPORT_OWN_TOKEN_ROUTES` in lib/support/token.ts): they authenticate the browser's own Supabase token, so they would show or change the STAFF member's own company. Inside a support session (view AND full) middleware refuses them: API 403 "Not available in support access", pages show that message. The list is derived from the files by the test, so a new hand-rolled route that is not on it fails. Moving a route onto `requireAuthApi` takes it off the list (it then works in support).
- Customer portal, crew / signing / pay links, AI connector tokens, cron secret, webhooks: unrelated lanes; none consult the cookie. A request with an `Authorization: Bearer` header (iPhone app) ignores the support cookie in `resolveAuth` (middleware still refuses its writes if a support cookie rides along: the safe side).
- On the current single address (`APP_BASE_DOMAIN` unset) the fence is open: `/support` works and Enter sets the cookie on that address. Staff keep their own Supabase cookie there: the hand-rolled routes/pages are refused (above), but client components and pages that query Supabase directly with the browser client (RLS, e.g. Nav, widgets) and routes using `createRequestScopedClient` (AI chat) still use the staff member's own token.
- Browser-client pages that rely on RLS alone: a support session has no Supabase token, so they load nothing.

## Known gaps / follow-ups
- A GET route with side effects is not stopped by view mode (the credential ones above are). Examples: lazy row creation on board loads.
- In full mode, as owner, staff can do everything else an owner can (logged). Users / passwords / keys are blocked (above); relax that list in `SUPPORT_NO_WRITE_PATHS` if support must add users for a customer.
- The banner sits above the sticky Nav (it can cover it by its own height while scrolling).
- Needs a shared database between the operator's copy and a customer's copy (hand-off runs against one DB). Per-copy databases would need staff rows in each.
- Pre-launch: legal terms for support access (customer consent wording).

## Plans (which modules a company may use)
Migration `202611270010_plan_entitlements.sql` (apply before the code; until then the code reads "no plan" = everything allowed).
- **What it is.** `orgs.plan_entitlements jsonb NULL`, feature key to true/false (keys = `ORG_FEATURE_DEFS`). NULL = everything allowed, so ARX and every existing company are unchanged with no data change. An object = only keys that are `true` are allowed (a key left out is not).
- **Who writes it.** Only the server: a guard trigger (same pattern as `support_access_always`) refuses any session that is not the service role or a direct SQL session, so no company user can change it through a route or RLS. The only app writer is `/api/support/plans` (platform staff only, anyone else gets 404), which calls SQL `set_plan_entitlement`: it locks the company row, changes one key and appends a row to `plan_entitlement_log` (append-only: who, company, module, before, after) in the same transaction. No log, no change.
- **No support grant needed.** Managing plans is the platform's own job. `/support` → Plans lists every company (name, profile, each module's label and description) and shows nothing of the company's data.
- **How it applies.** One reader, `lib/org-features.ts`: a feature is ON only if entitled AND the company's own switch (or profile default) is on. Not entitled = off in nav, pages (404), API (403), crons and the morning email, same as a company switching it off. Data is never deleted; adding the module back brings everything back as it was.
- **Company side.** Settings → Features: modules in the plan keep their on/off switch; others show "Not in your plan — contact us to add it" with no switch. `PATCH /api/admin/settings` `type: 'features'` answers 403 (`not_in_plan`) to turning one on; turning off is always allowed.
- **Seeding.** `lib/company-seed.ts` gives a NEW company a plan equal to what its industry profile turns on (roofing / no profile = the original modules). Demo companies also get what their sample data uses. An optional `"entitlements": { "texting": true, "servicePlans": false }` in the seed JSON overrides key by key; an existing company's plan is only touched when the seed file names `entitlements` (or it is the demo company).
- **Pre-launch:** the plan cannot yet be priced or billed from the app; staff toggle by hand after a customer pays.

