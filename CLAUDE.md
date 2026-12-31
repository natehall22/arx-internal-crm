# ARX Internal CRM — Claude Context

Product name **ARX Capitol** (staff-facing). Built first for **ARX Roofing & Exteriors** (residential roofing, storm/insurance work, NC + SC, subcontractor crews, door-to-door canvassing) and now being opened to other companies (lawn & landscape, exterior cleaning, home builders). Business numbers, owners and the module map: `docs/rules/company-context.md`.

**How this file works (2026-12-02):** this is the short core every agent reads first. Each feature's full rules live in `docs/rules/<area>.md`, moved there word for word. Before you change code, open the rules file(s) whose trigger paths match what you touch (index below). A one-line rule here never overrides the detail there; if they seem to disagree, stop and ask.

## Tech Stack
- **Framework:** Next.js 14 App Router, TypeScript strict mode
- **Database:** Supabase (Postgres 17), RLS enabled
- **Auth:** Custom session-cookie auth via `requireAuth()` / `requireAuthApi()` in `lib/auth.ts` — never use raw `supabase.auth.getUser()`
- **Maps:** Google Maps API (canvassing, territory management, roof measurement)
- **Calendar:** Google Calendar API (inspection scheduling, closer sync)
- **Email:** Nodemailer via SMTP
- **State:** Zustand (canvass offline queue), React state elsewhere
- **PDF:** Custom PDF generation for proposals and contracts

## Key Rules — Never Violate
Stated here in one or two lines; the full rule (with its paths, tests and history) is in the file named after the arrow.

**Auth, data, schema**
- `requireAuth()` / `requireAuthApi()` for all auth — never raw `supabase.auth.getUser()`. NOTE: `requireAuthApi()` *throws* on failure (does not return null) — wrap in try/catch → 401.
- `PAYROLL_ADMIN_ROLES = ['admin', 'owner', 'operations']` — never expand this set
- Two-step sign-in: owners + payroll roles must reach aal2; ONE rule (`mfaDecision`, lib/mfa.ts) enforced only in `resolveAuthUncached`; hand-rolled routes use `getUserMfaChecked`, never raw `auth.getUser` → `access-and-permissions.md`.
- All schema changes must be nullable/additive — system is live and in daily use
- `bonus_status` enum: `pending_approval | approved | rejected | paid`
- `manager_user_id` self-referential FK for org hierarchy traversal
- Users are deactivated, never deleted (`PUT /api/admin/users` `active:false`; `DELETE` answers 405); keep every `users.id` ON DELETE RESTRICT protection → `access-and-permissions.md`.
- **Data fixes live in `release_backups` (private schema)** as preview/apply/undo functions with previous AND applied values; undo only reverts rows still equal to the applied value.
- Signed-in users never write money, sales or people tables through a user-token client: write them with the service client inside the route that is the gate → `access-and-permissions.md`.

**Multi-company (all companies share ONE database; the service client skips RLS)**
- Every query on a company table is company-scoped (`orgDb` in new code; gate `org-scope`) → `multi-company.md`.
- No new hardcoded brand, time zone, address, phone or host literal (gate `hardcode ratchet`, shrink-only baseline); time zone from `lib/timezone.ts`, any time-math change needs March + November DST tests → `multi-company.md`.
- Customers only ever see the company's brand; "ARX Capitol" (`PRODUCT_NAME`) is staff-only; a non-ARX company never sees ARX material (`orgs.original_brand` is the only test) → `multi-company.md`.
- Host / `DEPLOYMENT_ORG_ID` fence (`lib/company-host.ts`), plan entitlements (`lib/org-features.ts` is the one feature reader), support access is the ONE door between companies → `multi-company.md`.

**Money**
- Commission/OPP base = signed contract + signed change orders + issued lot-work extras, minus SALES TAX only; never the dealer fee; ONE writer `lib/job-commission-base.ts` → `money-and-invoicing.md`.
- "Paid in full" is ONE rule (`lib/job-collection.ts`); sale credit written only by `lib/deal-sale-credit.ts`; super admin = owner via `isSuperAdmin()` only → `money-and-invoicing.md`.
- Never hard-delete a contract (void it, keep the PDF); contract terms have ONE source (`lib/contracts/terms.ts`); a completed contract never leaves `completed`; new post-signing side effects are named steps in `finishSignedContract` → `quotes-and-signing.md`.
- A cancelled job is written only by the cancel route, and only admins and owners may cancel or undo (`canCancelJob`); job-based "sales" / "ops work" queries exclude `cancelled` → `jobs-and-production.md`.
- Payroll: per-company pay week, only an owner approves, Approve is one DB transaction, a week's total has ONE definition (`PAY_LINE_SOURCES`) → `payroll.md`.

**Who sees what**
- Field roles (setter, canvasser, inside sales, field tech) never see production or money; the deny runs before any grant, in TS and SQL alike → `access-and-permissions.md`.
- `reports:financials` is the one financial-data permission → `access-and-permissions.md`.
- Canvass attribution: `owner_user_id` wins once a pin was transferred; callers of `getAttributedCanvassLeadUserId` must select `ownership_reassigned_at` → `canvass.md`.
- Owner decisions not to re-flag in reviews: knocking a pin unlocks its contact info; legacy lead notes are company-wide; field roles listed on a private note read it → `access-and-permissions.md`, `customers-and-threads.md`.

**Record → tools → one conversation (2026-12-02, Nathan)**
- Every real action (send a quote, book a slot, void a contract, schedule a crew, draft a follow-up) is ONE function with a permission check and an audit row; the screen, the user's own AI (AI connector) and our agents call that same function.
- Build every new feature as a tool first and a screen second; a button that writes around the tool is a second CRM.
- Payroll, commission and money numbers are computed by code only — AI may explain a number, never produce one.
- One AI drafting queue (the connector's prepare → person approves engine, `ai-connector.md`); anything that moves money, changes contract terms, states something to an insurance carrier, or sends a customer message waits for a person.

**Roof measuring (updated 2026-12-02)**
- Roof measuring code (`app/tools/roof-measure/`, `lib/lidar/*`, `lib/roof-measure*`, detect-roof, the instant estimate) may change only after a side-by-side test against carrier measurements shows a clear win, behind a setting with the old path one tap away; manual measuring must stay accurate → `measure.md`.

## Process rules

- **Tesla Algorithm applies to every change** — question the requirement, delete before you add, never build a second implementation of something that exists. See the full rule below and the Known Redundancy backlog (`docs/rules/known-redundancy.md`).
- **Agent feedback loop (2026-11-23, Nathan):** build → separate review → fixes back to the same builder → same reviewer re-checks until no Medium+ → gates → live check → every repeatable catch becomes one line in `docs/agent-lessons.md`, which every builder and reviewer reads first (builder self-check list at its top).
- **Review scaled to risk (2026-12-02, Nathan).** Money, permissions/auth, data writes, customer-facing output, migrations → full review: bug-bot + collateral-impact sweep + `/code-review` + `/security-review`, without being asked. Tests-only, docs, wording, styling → one quick review. Unsure → full. Detail: `process.md`.
- **Gates and main (2026-12-02, Nathan; fast CI 2026-12-15).** Locally run the fast mode (`npm run gates:fast`). Push work to a BRANCH: CI runs every gate and only the affected phone tests there. The FULL phone suite runs on `ship/*` branches, a manual dispatch or a shared-UI change. Main is fast-forwarded only to a commit whose required checks (including the full suite) are all green on that exact sha (`bash scripts/ship-check.sh <sha>`; advisory jobs ignored). Never `--no-verify`. Detail: `process.md`.
- **Batch merges to main** — land several finished branches together, not one push per branch.
- **Models (2026-12-02, Nathan).** Money, permissions, signing, payroll or migrations → built by the stronger model. Simple / UI / test work → cheaper models. Reviews → the stronger model.
- **Phone suite** = iPhone SE (smallest) + Pixel 7 (Android); every new or changed screen meets the mobile standard → `ui-and-mobile.md`. (`playwright.config.ts` still lists iPhone 13 until its own code change.)
- **New rules go in the area file, not here.** Add a one-liner here only for a true never-violate rule. Retiring a rule: delete it from `docs/rules/` and record why in `scripts/claude-md-coverage/exceptions.json` (the coverage test fails otherwise).

## The Tesla Algorithm — Standing Rule for All AI Work

Apply these five steps **in order** to every task. Order matters: optimizing a
requirement that shouldn't exist, or automating a process that should be deleted,
is wasted work. Most of the value is in steps 1 and 2 — do not skip ahead to 3.

1. **Question every requirement.** Every requirement carries a name, not a
   department. Ask *who* asked for this and *why*. "The CRM has always done it
   that way" is not a requirement. If the requirement is wrong, say so before
   building.
2. **Delete the part or process.** If you aren't adding back at least 10% of what
   you delete, you didn't delete enough. Prefer removing a code path, a table, a
   flag, or a whole screen over adding a new one beside it. **A second
   implementation of something that already exists is a bug, not a feature.**
3. **Simplify or optimize** — only what survived steps 1 and 2.
4. **Accelerate cycle time.** Speed up what's left. Never speed up a step that
   should have been deleted.
5. **Automate — last.** Automating a broken or redundant process just makes it
   fail faster.

### How this applies here — non-negotiable
- **Before writing a new helper, function, constant, or component: grep for it
  first.** If something close exists, extend it. If two now exist, delete one in
  the same change. Do not leave both.
- **Flag repetition when you see it, unprompted.** If you notice the same logic,
  literal, query shape, or boilerplate for the 3rd time, stop and say so — name
  the file count and propose the single home for it. Don't wait to be asked.
- **Don't silently duplicate to avoid a refactor.** If consolidating is out of
  scope for the current task, say that explicitly and add the item to
  **Known Redundancy** (`docs/rules/known-redundancy.md`, next free `KR-n`) rather than quietly copy-pasting.
- **"Done repeatedly over and over" is a defect report.** Nathan's time is the
  scarce resource. Repeated manual steps, repeated explanations, and repeated
  code all count.

## Rules index — read the file whose paths you touch

| File | Read it when you touch |
|---|---|
| `docs/rules/process.md` | `scripts/gates.sh`, `.githooks/`, `.github/workflows/`, pushing or merging to main, review depth, model choice |
| `docs/rules/known-redundancy.md` | adding any helper / list / loader / SQL mirror; any file it names (KR-1 … KR-70) |
| `docs/rules/multi-company.md` | `lib/auth.ts`, `middleware.ts`, `lib/company-host.ts`, `lib/org-*.ts`, `lib/supabase/org-db.ts`, industry profiles, `lib/org-features.ts`, `lib/org-settings.ts`, `lib/support/`, `/support`, HQ (`lib/hq/`, `app/hq/`), seeds, demo company, any `.from()` on a company table, any brand / zone / address / host literal |
| `docs/rules/access-and-permissions.md` | roles, permissions, field roles, `reports:financials`, RLS / storage policies, files bucket, work categories and category limits |
| `docs/rules/money-and-invoicing.md` | commission base, collection, sales tax, invoices (job and no-job), hourly billing, Stripe, receipts, statements, QuickBooks |
| `docs/rules/payroll.md` | `app/admin/payroll/`, `lib/payroll-*`, pay plans / comp plans, crew incentives, `lib/crm-email-from.ts` |
| `docs/rules/quotes-and-signing.md` | proposals, quote approval (`/q`), recurring quote lines, contracts, change orders, signing safety, quote price lock / band, the signing engine (`lib/signing/`, `/sign`, `/signing`) |
| `docs/rules/jobs-and-production.md` | `app/ops/`, `production_jobs`, job cancel, job page (five tabs), work board, project tools, lots / developments, materials, insurance claims, job change history |
| `docs/rules/scheduling.md` | install scheduling (`/ops/schedule`, `lib/job-trades*`), calendars (Google + Outlook), rolls / move log / All work, auto-roll, Schedule & Crews card |
| `docs/rules/service-plans-and-visits.md` | `lib/service-plans*`, visits, `/crew/day/[token]`, checkups, contact logging, truck sheet, one-off visits |
| `docs/rules/time-clock.md` | `lib/time-tracking*`, `/admin/time`, clock taps, day first, crew-lead-only clock |
| `docs/rules/customers-and-threads.md` | `lib/threads/`, Customer File, private notes, properties, custom fields, customer documents, reminders, keyword search, last contact, route order |
| `docs/rules/sales-and-leads.md` | leads, lead intake / routing / untouched-lead reminder, deals, deal scope, pipeline stage tabs, deal delete, price lists, payment options |
| `docs/rules/portal.md` | `/portal`, `lib/portal/` |
| `docs/rules/messages.md` | automatic customer messages, `/m/[token]`, morning update email, storm hits |
| `docs/rules/reporting-and-dashboards.md` | `lib/reporting/`, `rpt_*` views, `app/reports/`, `app/dashboard/`, dashboard cards (moved to Today) |
| `docs/rules/measure.md` | roof measure (lidar v2, dormer, instant estimate), siding / house-outline scans and Measure yard (`lib/area-measure*`) |
| `docs/rules/canvass.md` | canvass app, door counts, map layers, Sisu, canvass service worker |
| `docs/rules/purchase-orders.md` | purchase orders, vendor bills, supplier ordering (ABC Supply) |
| `docs/rules/imports.md` | Move from Jobber, Move signed documents |
| `docs/rules/ai-connector.md` | `lib/ai-connector/`, `lib/ai/` (the AI door), OAuth / MCP, AI change review |
| `docs/rules/ui-and-mobile.md` | any screen or component, text contrast, mobile standard, Nav + announcements, photo shrinking, More menus |
| `docs/rules/infra-and-tech-debt.md` | route-handler caching, crons, service workers, weather overlay, known tech debt |
| `docs/rules/company-context.md` | business context: owners, business model, module map, iOS app, financial model |

Coverage check: `scripts/claude-md-coverage/check.mjs` (jest: `__tests__/claude-md-coverage.test.ts`) fails if any sentence of the pre-split CLAUDE.md (frozen in `scripts/claude-md-coverage/CLAUDE.md.2026-12-02.snapshot` — do not read the snapshot for rules; it is the old copy) is missing from this file + `docs/rules/`, if this file grows past 260 lines, or if this index and `docs/rules/` disagree.

## Supabase Project
- Project: `arx-internal-crm`
- Project ID: `anzqkklwcgaoeunzpqjh`
- Region: `us-east-2`
- Second project: `ARXroofing.com` (`gklmpghyktcuporhdziu`, us-west-2) — separate, the public website

## Git / Branch Conventions
- Main branch: `main`
- Work lands on short-lived branches off `main` (use a separate worktree when the main checkout has someone else's uncommitted work)
- Git user: Nathan Hall
