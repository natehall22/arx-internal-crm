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
- 2026-12-12 · Saying 'owner' is not a role check: ARX's owners have role admin + is_super_admin. Check the real roles in the database before deciding who can see something.
- 2026-12-12 · A client contract change (new field, new status) ships with the server contract update in the same change; otherwise one side silently 400s and the proxy hides it.
- 2026-12-12 · Syncing a multi-device copy needs three-way merge (server, local, last-synced); a union merge brings back unticks and undos.
- 2026-12-12 · Never redraw synced state into a screen the user is still editing (open quiz, half-filled form); refresh only the pieces that aren't being edited.
- 2026-12-12 · Never clear local data until the server has confirmed it holds it (200 ok), including on sign-out and when the first read never succeeded.
- 2026-12-12 · "Is X in Y's hierarchy" per row is an N+1 walk; load the company's (id, manager_user_id) once and walk in memory with a visited set.
