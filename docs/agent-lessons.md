# Agent lessons — read before building, append after

Every builder and reviewer reads this first. When a review or a live check catches something a builder should
have caught, add ONE line here (date, pattern, the check that would have caught it). Keep it short; merge duplicates.

## The loop (every change)
1. **Build** → builder runs its own checklist below before reporting "done".
2. **Review** → a separate reviewer (bigger model, never the builder) does bug-bot + collateral impact.
3. **Fix** → findings go straight back to the SAME builder. Medium or higher must be fixed or explicitly argued.
4. **Re-review** → the same reviewer re-checks only the fixes + anything they touch. Repeat 3–4 until no Medium+.
5. **Gates** on the exact commit, then push, then **live check** in the real app (never "fixed" before that).
6. **Learn** → every finding that reached step 2+ becomes a lesson line below if it is a repeatable pattern.

## Builder self-check (before reporting done)
- Re-read your own diff top to bottom as a reviewer would. List what you did NOT cover.
- Every id from a URL/body: loaded org-scoped and permission-checked before use?
- Double tap / two tabs / retry: does it create a second row, send twice, or re-close something reopened?
- Deploy order: does the code read a column/table the migration adds? Add a fallback or say so loudly.
- Times shown to people: company time zone, never raw ISO / UTC, never the phone clock for business days.
- Text that leaves the building (email, push, SMS, crew page, customer page): could it carry internal or private words?
- Field roles and people without money access: can they reach it?
- Roofing company (ARX) unchanged unless the feature is switched on? Snapshot diffs explained?
- Kill every dev server / playwright web server you started (leftovers starve the build of memory).

## Lessons
- 2026-11-23 · Leftover playwright dev server (port 3111) held ~2 GB and OOM-killed `next build` in gates. Kill it after phone tests.
- 2026-11-23 · Phone tables: a wide table inside a flex/grid child pushes the whole page sideways and floats the fixed bottom nav. Phones get stacked cards (`sm:hidden`), table `hidden sm:block`.
- 2026-11-23 · Change logs printed raw ISO timestamps (UTC → wrong day in the evening). Format in the company zone at read time.
- 2026-11-23 · `Number(null ?? NaN) !== Number(null ?? NaN)` is always true → fake "empty → empty" history lines. Compare with a null-safe sameValue.
- 2026-11-23 · New sheets minted a fresh idempotency key per open → a stale page could create a second record. Refuse when the source is already done unless the key matches.
- 2026-11-23 · Prefilling crew-visible fields from office-only text (reminders) can leak internal notes to crews. Leave crew-visible fields blank unless the source is crew-safe.
- 2026-11-23 · Code that selects a new column breaks every screen if deployed before its migration. Either fall back on missing-column errors or block deploy order explicitly.
- 2026-11-23 · Auto-created drafts made a mis-tap irreversible for crews (reopen blocked by the billed guard). Any automatic money row needs an automatic undo path.
- 2026-11-23 · Notification emails/push sent full private-note bodies outside the CRM. Restricted content → notification says only that something exists.
- 2026-11-23 · An automatic void/status change ran check-then-update by id; a send or payment in between was overwritten. Status changes = conditional update (`.eq('status', expected)`, check row count) and check open pay links / online payments first.
- 2026-11-23 · A builder's own slice-edit deleted three unrelated functions; caught only by re-reading the diff. Always re-read the full diff before reporting.
- 2026-11-23 · Rewrapping a query in a helper silently dropped its org filter. After refactoring a query, re-check org scope on every chain it touches.
- 2026-11-23 · Whatever access a reply inherits (audience, readers, pricing flag) comes from the parent row on the server, never the client draft.
- 2026-11-23 · A new "can read" field must be selected by every reader that applies the read rule; a missed select fails closed and hides rows from people who should see them.
- 2026-11-23 · `ADD CONSTRAINT … NOT VALID` + `VALIDATE` in the same migration still scans under the exclusive lock; split them if lock time matters.
- 2026-11-23 · Compare change-log values in full before truncating/formatting; a filter on the shortened text hides real edits.
- 2026-11-23 · A retry/duplicate check must use exactly the writer's own match (key format, customer).
- 2026-11-23 · A locked prefilled dropdown needs a plan when its option isn't loaded: show a message, never silently pick another.
- 2026-11-23 · When a function now throws on a lost race, check every caller already guards or catches it; a lost race is a normal answer, not a 500.
- 2026-11-23 · eslint-disable for a rule the config doesn't load (@typescript-eslint/no-var-requires) is itself a lint ERROR. Run eslint on test files too.
- 2026-11-24 · A migration that drops/replaces a policy or constraint needs Nathan's click in Supabase; overnight it can't be applied. Code must work without it (fallback), and queue the apply for when he's present.
- 2026-11-24 · "Hidden everywhere" promised but sales side, ops pages, morning email and id-keyed routes were left open. Before building any visibility rule, list EVERY reader of the tables it touches (incl. redirect fallbacks, emails, AI tools, id-keyed routes reached from notification links) and scope or explicitly deny each.
- 2026-11-24 · Spreading cleaned input (`...v`) into an insert picks up any new column → insert breaks before the migration. Strip new fields; save them separately and tolerantly.
- 2026-11-24 · Renumbering stops on paper while the phone keeps the old numbers. One numbering helper for every surface that shows the same list.
- 2026-11-24 · A side save after a committed transaction returned early and skipped history/follow-ups. After a commit, side-effect failures warn and continue.
- 2026-11-24 · A keyword rule over free text (checklist labels, names) matched 'Beds' on every mowing visit. Test keyword rules against the product's own example wording.
- 2026-11-24 · Scoping handler by handler skipped one verb in an already-scoped file (proposal builder PUT) and write routes taking a related id in the body (jobId). After gating a route file, check EVERY exported handler; grep write routes that take related ids in the body.
- 2026-11-24 · A per-recipient filter that fails open (read error → nobody treated as limited) sends restricted data. Restriction lookups fail CLOSED.
- 2026-11-24 · 'Route too big to gate' is not a reason to skip it: a record gate is one line at the top of each handler, after the id is parsed.
- 2026-11-24 · A setting was added to the CREATE form while the save logic read it on EDIT (two forms on one page); tests only grepped the source. Check the control renders where it's saved: open the real screen (harness or live) before reporting done.
- 2026-12-02 · A change order seeds from `sale_amount` (the commission base), never a contract sum: a split deal that lost an agreement (26-0040: sale $14,457.84 vs $9,457.84) would seed low and the next base sync silently drops the base (clawback on a paid job).
- 2026-12-02 · When two pages show the same money figure, grep BOTH pages' fallback order (`a ?? b` vs `b || a`) and make them call one helper; the job page and project page disagreed on sale amount vs contract first.
- 2026-12-02 · When swapping a lookup, list every place where the old wrong answer caused a refusal or a blank (safe) and the new answer causes a silent write (unsafe), e.g. a change-order seed or base sync; those need a test with old ≠ new.
- 2026-12-02 · Widening a count rule (doors for heats / ramp pay) pulled in bulk CSV-import knocks the import route had promised never count toward bonuses. Before widening any count, read every WRITER of the rows it counts and give pay readers an explicit purpose flag.
- 2026-12-02 · A forward-only cutoff constant restates the days between it and a late deploy. Ship it with a test that fails once the clock passes it while unshipped, plus a deploy-checklist line.
- 2026-12-02 · A SQL/TS parity test must read the NEWEST migration that defines the function, not the one that first did.
- 2026-12-02 · A test that compares a constant to the wall clock breaks the shared suite for everyone on a date. Keep clock-based release checks out of jest: put them in the release step and test only what the commit fixes.
- 2026-12-02 · A phone-supplied timestamp that changes credit or pay must be clamped server-side (now ± N days); outside the window, treat it as the untrusted path.
- 2026-12-02 · A SQL function whose body has a sub-select is never inlined: as a PostgREST computed-column filter it runs once per row (lead_in_pipeline: ~25 µs x 18k rows = ~450 ms per scan). Measure with EXPLAIN ANALYZE in a rolled-back transaction; for list scans use the same rule as an inline view (hashed sub-plans) with a parity test, and run independent reads with Promise.all instead of one after another.
- 2026-12-05 · A data fix that changes when a plan ends must undo the side effects the generator made in between (visits past the restored end), not just the row; record created ids in the backup or list them.
- 2026-12-05 · A route "gated by X's rule" must copy all of X (the sales tab and the field-role deny), not the two flags that were handy; field techs are neither setterLike nor pricingBarred.
- 2026-12-05 · When a new line kind changes what an estimate means (term total vs first season), grep every place that prints or labels it (PDF, staff card, report catalog) in the same change.
- 2026-12-05 · A double-tap ref must be armed at the first await of the tap path, not inside a later helper.
- 2026-12-05 · A data-fix SQL file that uses a temp table must DROP IF EXISTS first so preview and apply can run in one session.
- 2026-12-05 · When one gate gets a new deny, grep every OTHER link to the same screen (SalesTab's own builderUrl) and the route behind it; hiding two links while a third and the API stay open is half a fix.
- 2026-12-05 · A view migration's "checked against live pg_get_viewdef" claim needs the live text attached to the commit or review, since a reviewer may not be able to read prod.
- 2026-12-05 · A data-fix undo that cancels generated rows must use the app's own "future and unstarted" window (after today, the right type/step), not just "after the restored end".
- 2026-12-07 · An image used as an Apple home-screen icon must have a solid background; iOS turns see-through areas black. Flatten onto white (or the brand colour) for the apple icon.
- 2026-12-07 · Every `sharp()` on an uploaded or stored image sets `limitInputPixels` and `.timeout()`. A 1 MB PNG can be 256 MP and costs about 2 s of CPU per uncached request on a public route.
- 2026-12-07 · When one upload is processed and another is served as is (icon vs fitted logo), run both through the same resize so size, shape and file weight are guaranteed whichever path serves the request.
- 2026-12-09 · A query mock's `order()` must sort by every chained key in order, or ordering-dependent logic goes untested.
- 2026-12-09 · Before flagging "includes cancelled jobs" on a sales view, check whether cancel voids the contract that view reads.
- 2026-12-09 · In Next 14 a route handler's `req.cookies` misses cookies middleware just refreshed; read with `cookies()` or forward via `NextResponse.next({request:{headers}})`.
- 2026-12-09 · An auto-tick from today's live numbers applies only to the current step; otherwise one good day ticks every past step for good.
- 2026-12-09 · A rule keyed on display text needs a check that every key still matches, or a wording edit silently switches it off.
- 2026-12-10 · A post-commit race tie-break must order by commit (DB clock or a lock), not by the request start time — otherwise both sides can keep. Yield symmetrically or lock per resource.
- 2026-12-10 · Google free/busy can answer 200 with per-calendar `errors` or a missing calendar; any "never offer unchecked times" reader must fail closed on those.
- 2026-12-10 · A "copy link" that rotates a hashed token silently kills the link already sent; ask before rotating, batch issuers skip live links unless told.
- 2026-12-10 · A best-effort undo must check the writer's result, not only catch throws.
- 2026-12-10 · Busy reads keyed on a later-added column (booked_user_id) miss rows where it's NULL; include the fallback owner column.
- 2026-12-10 · A fail-closed test passes vacuously if the mock itself throws (jest's jsdom has no `Response`); pair every "refuses" case with a clean-answer case that DOES succeed through the same mock.
- 2026-12-10 · A check-then-write on a secret column (link hash) needs the write conditional on the value read; otherwise two issuers both pass and one silently replaces the other.
- 2026-12-10 · Expiry computed from a live setting at read time revives old tokens when the setting goes up; store the expiry instant at issue.
- 2026-12-15 · Importing a page-level module (react `cache`, requireAuth) into an API route makes the route untestable in node jest; put pure rules (e.g. `mayStartDeal`) in their own file and import that.
- 2026-12-09 · A rule that deletes ordered material must fail safe. A fuzzy name match may warn, but must never exclude. Replacing a computed line needs an explicit stored mapping.
- 2026-12-09 · When two computed labels reduce to the same words, a word-subset rule hits both. Test every rule against every pair of labels.
- 2026-12-09 · A company setting that changes which lines are on an order applies to POs already sent. Skip lines on a sent PO, or set the setting before the first send.
- 2026-12-09 · When settings shared by two editors live under one path, each writer must set and remove only its own keys through the atomic merge. Use one flat key per item; never read-modify-write a shared object.
- 2026-12-09 · An internal email to "the record's owner" must apply the field-role deny. Canvassers own deals, and replyTo: customer lets them write to customers outside the CRM.
- 2026-12-09 · A detail that is only firm on an exact day (a time window) must never attach to a fuzzy "Week of" date.
- 2026-12-09 · Hiding a value in a 'use client' component isn't hiding it: props ship to the browser. Send the fuzzy value instead.
- 2026-12-09 · A "superseded by" rule keyed on address needs a test with two deals at one address. The same deal is the safe key.
- 2026-12-09 · onError on a server-rendered <img> can miss failures that happen before hydration. Also check complete && naturalWidth === 0 on mount.
- 2026-12-10 · A link to an old tab URL plus #anchor lands at the top of the section. The scroller must honour the hash; test it with an e2e tap.
- 2026-12-10 · Moving a loader out of a collapsed section into the layout puts its whole cost on every page load. Give the header a slim loader, run with Promise.all.
- 2026-12-10 · A button moved to a new surface needs ONE visibility helper, fed the same inputs on every page, that matches the route.
- 2026-12-10 · A harness that hand-copies a server component's markup tests the copy, not the gating.
- 2026-12-10 · Making a fetch lazy changes when its button shows. Lazy needs a cheap "has any" check, plus loading and error states that don't read as "none".
- 2026-12-10 · Wrap decodeURIComponent(location.hash) in try/catch.
- 2026-12-10 · When a finding is fixed by reverting to main's behaviour, diff against origin/main to prove the revert is exact.
- 2026-12-15 · A create path that "finds or creates" must do its visibility/scope check on a READ-ONLY match BEFORE any write; a check after the write has already filled blanks or stamped a category on a customer the person may not see, and the 403-vs-201 difference leaks that it exists. Test it against the real writer on an in-memory table, not mocks.
- 2026-12-15 · A save that matched an existing record must never write the fields the form chose for a NEW record (category, type); name the stored record in the message, not the typed one.
- 2026-12-15 · A button only some roles may use needs a client signal from the same rule the route enforces (say "ask the office"); never leave a button that answers 403.
- 2026-12-15 · A sheet shared by menus (`onCreated`) must navigate itself when the next screen is part of the feature; a caller's callback can leave the person where they were.
- 2026-12-15 · Put the second step's data in the first insert (category with the customer) so a failed second step never leaves a half-made row. Two doors for one action (screen + connector) must be one function with the gate inside.
- 2026-12-15 · A preview and its apply must run the SAME refusal function, including scope checks (category limit); otherwise a person approves a change that then fails (and main would have allowed it).
- 2026-12-15 · A test for "check before write" must give the matched record something the write would change (an email it lacks); a request with nothing to fill passes even when the order is wrong. Prove it by moving the check after the write and watching the test fail.
- 2026-12-15 · A helper that a new feature borrows from one feature's internals (the AI connector) belongs in a neutral lib that both import; and a new field on a shared endpoint must fail to a safe value, never a 500 for the whole endpoint.
- 2026-12-15 · Signed installation agreements live in `order_form_contracts` (joined by `opportunity_id`) plus pre-CRM uploads in `files` tagged `contract` — NOT the empty `contracts` table. An agent told the owner customers had no agreement after checking only `contracts`/`proposals`; before saying a record doesn't exist, grep the codebase for where it is written (`docs/rules/quotes-and-signing.md` → "Where signed agreements live").
- 2026-12-15 · "Fails closed" around supabase-js reads needs an `error` check: try/catch never sees a returned {error}. Test the error-return path, not a thrown exception.
- 2026-12-15 · A conditional assertion proves nothing when every harness role has the same flag; each money gate needs a case where the flag is false, and forcing the gate open must fail a test.
- 2026-12-15 · Before exposing data through a "resolved" parent (job → opportunity), check every leg of the resolver; a last-resort address match can belong to another customer — match customer_id before returning PII.
- 2026-12-15 · A second gate behind a stricter earlier door is unreachable by integration tests; test it directly or label it defence-in-depth.
- 2026-12-15 · When mutation-testing a fail-closed branch, make the rest of the function null-safe first; a null dereference into a closed catch can make a deleted guard look covered.
- 2026-12-15 · A skipped matrix job reports only its literal name (`phone suite ${{ matrix.shard }}/4`); a skipped non-matrix job reports `skipped`, which rulesets count as passing. Never treat either as proof.
- 2026-12-15 · With several run kinds on one sha (affected-only, then full), judge each required name on the newest run that is NOT skipped, and test both orders.
- 2026-12-15 · A hook path that exists only once a file lands on main needs a fixture where origin/main HAS that file. A text grep is not a test.
- 2026-12-15 · Stopping CI on main also stops the default-branch cache that branches read; add a cheap warm job.
- 2026-12-15 · Use `git diff --no-renames` for test-selection diffs, or a moved file hides its old path.
- 2026-12-15 · Before hiding a card, list what only that card shows (the yard card was the only way to reopen a saved measurement); move it or keep it.
- 2026-12-15 · Renaming a status label must cover every state behind it ("Agreement not sent" was false for expired/declined/voided; the label had to be neutral).
- 2026-12-15 · Moving always-on content (chip, line) into a component with early returns can hide it; check every early return.
- 2026-12-15 · Grep remote branches' known-redundancy.md before taking a KR number (`git show <branch>:docs/rules/known-redundancy.md`).
- 2026-12-15 · A helper documented as "THE one" must replace every copy in the same change (grep the URL shape / literal across app, components and lib).
- 2026-12-15 · /sisu shipped as a whole dark page (gray-950 + text-white) and `contrast-sweep` skipped it as a "dark-themed file", so nothing was ever checked. A page that is dark by design is the bug: the sweep now fails a `min-h-screen` dark root outside `DARK_PAGE_ALLOWED`. Never exempt a whole file from the contrast rules.
- 2026-12-15 · `app/globals.css` forces `select { color: #111827 !important }`: a `<select>` with a dark fill and `text-white` shows an empty box. Selects are `bg-white text-ink`; the sweep flags a dark-filled select.
- 2026-12-15 · A logo SVG with a white fill (`/brand/sisu-logo.svg`) vanishes when the page goes light. When changing a page's surface, open every image on it; use a `-dark` variant.
- 2026-12-15 · Re-theming a page by class swap left an inline `style={{ background: 'linear-gradient(#1a1040 …)' }}` hero under light-theme text (1.5:1). When re-theming, grep for `style={{`, `linear-gradient(`, hex and `drop-shadow` as well as classes; the sweep now flags inline dark hex backgrounds.
- 2026-12-15 · Another session had an open branch for the same bug (`origin/fix/sisu-period-select`). Before building a fix, `git branch -r | grep` for the area and check open PRs.
- 2026-12-15 · A guard regex that never matched 6-digit hex shipped (`#[0-3]\w{2}(…){3}` missed `#1a1040`). Test every guard regex against the exact string of the bug it guards, plus a light string that must not match.
- 2026-12-15 · Check which surface text sits on before changing its colour (the /r footer is on the charcoal frame, not the white card; #55544f gave 2.19:1). Numbers need whitespace-nowrap, not break-words (it split $50,000 into $50,00 / 0).
- 2026-12-16 · A lot's stage was written twice (job page from one job's facts, board from crew cells) and disagreed. One pure function over the lot's facts, one loader both screens call; delete the old helpers and their tests in the same change.
- 2026-12-16 · Reading a lot's work only through its crew rows hid jobs that had no crews yet ("no job"). Load jobs by `property_id`; crews are an addition, never the way in.
- 2026-12-16 · A board money chip was moved onto a narrower permission (reports:financials) than the same figure on the job page, with no owner decision behind it. Before narrowing a gate, confirm who asked for it, and change every screen showing that figure plus the rule line that names the old gate in the same change.
- 2026-12-16 · "Has an issued invoice" is a count, not a total > 0: a $0 or netted invoice is still issued.
- 2026-12-16 · A job's own status short-circuited "done" while one of its crews was still open. When a parent has child rows, the children decide; the parent's flag counts only when there are none.
- 2026-12-16 · "Mowing" was detected from any plan or visit row, so one-off visits and ended plans counted. Filter recurring (`one_off`), honour `end_date` before the status flips, and decide pause behaviour explicitly.
- 2026-12-16 · A page stepper showed the whole lot's stage on one job's page, and one failed read hid the whole card. Per-record pages show the record's own state with the rollup as a line; a failed read degrades, never hides.
- 2026-12-16 · A helper re-read tables other code already owns (invoices, settings, cancelled test). Grep for the existing loader (`loadJobInvoiceFacts`, `loadJobCatchUpSettings`, `jobIsCancelled`) before writing a query.
- 2026-12-16 · Never force-push, even --force-with-lease on your own feature branch; a rebase goes to a new branch name (…-r2).
- 2026-12-16 · A "dedupe repeat knocks" rule applied only inside the query window lets a knock one minute before the window make its repeat inside the window count. Read back one repeat-window before the start, dedupe, THEN cut to the window; test the edge.
- 2026-12-16 · A "dedupe repeat knocks" rule applied only inside the query window lets a knock one minute before the window make its repeat inside the window count. Read back before the start (a full day: the chain can start earlier than one window), dedupe, THEN cut to the window; test the edge.
- 2026-12-16 · "Rank at the start of the period" is meaningless on a count board (everyone is 0, all tied at 1). Define movement against a cutoff that has data (start of the last local day) and say what a one-day period shows.
- 2026-12-16 · A money gate on a partial edit must judge the record the edit LEAVES (stored + changes), not just the fields sent; otherwise renaming a cash heat, or changing only its dates, slips past the "who may set money" check.
- 2026-12-16 · Moving a route onto `requireAuthApi` must also drop it from `SUPPORT_OWN_TOKEN_ROUTES` (lib/support/token.ts); the support-access test fails otherwise. Grep the route path across lib/ when changing its auth.
- 2026-12-16 · "One function for all callers" must not widen who sees a screen: keep each caller's existing visibility gate (one helper) and only swap the data source. A new query param that widens scope needs the same gate as the screen.
- 2026-12-16 · A progress upsert that writes a flag read earlier (qualified) can undo another writer's conditional flip and re-send its message. Progress writes only its own column; flags change only through the conditional update; notify only on a changed row. Prove it with a stale-read test that fails on the old code.
- 2026-12-16 · A dedupe that chains (a repeat depends on whether the one before it counted) must read back far enough to see the chain's start: a full day, or at least twice the window.
- 2026-12-16 · A side job added to a pay cron runs after the pay work and in its own try/catch; an early return for "no pay orgs" or a failed shared read must not skip it, and it must not delay pay.
- 2026-12-16 · "Only X may set money" means the owner's words (owner/admin), not the nearest existing role list (PAYROLL_ADMIN_ROLES includes operations). Quote the decision, then pick the helper.

- 2026-12-15 · A builder wrote two "new" test files with `cat >` over existing suites of the same name (`dashboard-roles*.test.ts`); only `git status` showing ` M` instead of `??` caught it. Before creating a file, `ls` the path; a new file must show `??`.
- 2026-12-15 · A source-grep test (`lawn-wording.test.tsx`) pins strings inside a component; moving markup into its own component breaks it. When extracting, grep `lib/__tests__` for `read('<old file>')` and move each pinned string's assertion to the new file.
- 2026-12-15 · `reuseExistingServer` makes a local phone run silently test ANOTHER worktree's dev server on the same port (a reviewer's `/tmp/...` server held 3111). Run your own server on a free port with a throwaway config, and check the browser binary matches the installed Playwright first.
- 2026-12-15 · A profit/margin card over "jobs sold this month" reads 100% margin (no costs logged yet). Money ratios need a population whose costs are in (finished jobs) and must count and exclude rows with no cost, never show them.
- 2026-12-16 · "Off by default" was claimed for a feature whose shared component (CardGrid motion, new catalog cards) also changed every card company and Today. Before claiming a switch gates a change, list every importer of each changed shared component and say which are NOT behind the switch.
- 2026-12-16 · Remembering numbers on the device (localStorage / cookie) for UX put company dollars on shared phones. Anything persisted client-side must exclude money / owners-only values, and sign-out must clear it.
- 2026-12-16 · "Reps' goals" summed every active user with a goal row (managers and setters inflated coverage). An aggregate named after a role must filter by that role and say on screen who is counted; test it with a non-member's row present.
- 2026-12-16 · Replacing a dashboard for a role must not drop any widget that role had: list before vs after per role and reuse the old component (render the classic dashboard `embedded` with only the kept sections) rather than leaving widgets behind.
- 2026-12-16 · A cookie cap must count serialized bytes, not entries: ids in keys (uuids) blow past the browser's 4 KB limit, and the browser then refuses writes silently. Test it with realistic keys.
- 2026-12-16 · 'No flash' by drawing the starting value on the server means the HTML holds 0 for every number until scripts run. Money must be drawn as its final value on the server (no false 0); animate only values the person has already seen.
- 2026-12-16 · When a new screen replaces an old one, list everything the old screen draws outside its optional sections and keep it on the new one.
- 2026-12-16 · Take KR numbers from the next free number across all remote branches.
- 2026-12-16 · Before re-creating a shared check in a new pure helper (super admin, owner), see if the original can be imported. A second copy is a KR item even when the logic matches today.
