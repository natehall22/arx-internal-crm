# Crew time clock

> Read this when you touch: `lib/time-tracking*.ts`, `lib/time-clock-queue.ts`, `/admin/time`, `app/api/time/`, `/api/crew/day/[token]/clock`, `time_entries`, `crew_members`, `lib/payroll-hours.ts`.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Crew time clock (stages 1–2, 2026-11-11)

Switch `timeTracking` (`ORG_FEATURE_DEFS`, **default OFF**; ARX unchanged). Migration `202611110070_time_tracking.sql`
(NOT applied; apply before the code). Rules `lib/time-tracking.ts` (pure, client-safe); **ONE writer** `lib/time-tracking-db.ts`
(time_entries, crew_members, time_entry_changes — all service-role only, RLS on, no policies); doors `lib/time-tracking-access.ts`.

- **Who clocks:** a crew is a `sub_contractors` row with `tracks_time = true` and `crew_members (sub_id, user_id, is_lead)`
  (employees are `users`; their pay rate is their comp plan's hourly rate). Subs (`tracks_time` false) never see a clock.
  The old `crews` table is NOT used (Known Redundancy KR-49). Set on Settings → Subcontractors → a crew → "Our own crew".

- **Taps** (`applyClockTap`): crew phone link `/crew/day/<token>` (POST/GET `/api/crew/day/<token>/clock`; that crew's
  members only) and the job page card (`/api/time/clock`; yourself + crews you lead). Clock in crew here (everyone ticked,
  untick absent) → tapping another stop = "Move crew here?" (closes the old entry, opens the new) → Lunch pauses (a break
  entry; never auto-deducted) → Done asks "Clock out crew?" (Yes = done for the day; No = driving to the next stop: the
  gap until the next clock-in the same local day is PAID travel, payroll only, not job cost) → machines (`kind equipment`,
  price-book items with unit `hour` — empty until migration 202611100090) stop when the crew moves / leaves.
  Phone outbox `lib/time-clock-queue.ts` (Zustand persist, in order, `tapId` makes a resend a no-op); phone time is used,
  corrected and flagged when the phone clock is > 5 min off; taps > 7 days old refused. One open work + one open break
  per person (partial unique indexes). Location only at the tap and only with `settings.timeTracking.captureLocation`.

- **Forgot to clock out:** `autoCloseForgotten` (crew page / job card / office list load + morning cron, switch on) stops a
  clock older than `autoCloseHours` (default 12) at the person's last tap, `end_source auto_closed`, flagged; the lead is
  asked "What time did … finish?" next morning (`finish_answer`, logged).

- **Office:** Settings → Time clock / Money → Time (`/admin/time`, payroll admins): one pay week, needs-a-look first, paid
  total vs what payroll has, warnings (no break after N h, long day, overtime — warnings only), add / edit / remove with a
  reason (`time_entry_changes`, `lib/change-log.ts` shape; removed rows kept). A week that is approved (or being approved,
  `periodIsEditable`) refuses office edits; a late tap for it is kept and flagged, never fed. The lock is app-level only.

- **Feeds** (`syncTimeFeeds`, after every write): payroll hours per person per pay week through `saveHoursEntries`
  (exact seconds/3600 — the column stores 2 dp; regular up to `overtimeAfterHours` (40), rest overtime; reason
  'Time clock'). **While the switch is on, a person with clock time that week gets their hours from the clock** — fixes
  go in the time list, not the hours box. Labor cost (2026-12-04, see "Labor cost by work day" below): one `job_cost_lines` row per job per WORK DAY (`source
  'time_entries'`, `time_week_ending` = its pay week, `incurred_on` = the day), and one `visit_labor_costs` row per visit
  with no job per work day; straight-time rate × work time (breaks and drive time out) + allocated day-clock share; the
  cost-lines PATCH/DELETE refuse a clock line (409). **The pay week is the company's own** (`orgs.settings.payWeek`,
  lib/payroll-week-schedule.ts, read in `loadClockConfig` as `payWeek`): an instant goes to `clockWeekCutoff` = the
  schedule's cutoff (`weekCutoffContaining`) unless a week already stored closes between the instant and it (an old-weekday
  week right after the owner changed the pay week), and a week starts after `clockWeekPrevCutoff` (the stored week before
  it when 1–13 days back — payroll's `weekDays` rule — else one schedule week). Weeks are found/made only with
  `findWeekNear` / `findOrCreateWeek`. Days for travel / warnings use `orgs.timezone`.

- `time_entries.user_id` is ON DELETE RESTRICT: a person with clock time is deactivated, not deleted (users are deactivated, never deleted: `DELETE /api/admin/users` → 405).

- **Review fixes (2026-11-11):** (1) every tap first runs the forgot-to-clock-out check AT THE TAP'S TIME (a Monday clock
  still open when Tuesday's tap arrives stops at Monday's last tap, flagged; a shift with no other tap says "pays 0 h until a
  finish time is given"). (2) **Typed vs clocked hours:** `payroll_rep_hours.hours_source` ('typed'|'clock') +
  `typed_regular_hours/typed_overtime_hours`; ONE rule `planHoursWrite` (lib/payroll-hours.ts): clock wins while there is
  clock time, typed is kept aside and comes back if the clock time is removed, the clock never writes 0 over typed, a typed
  save never replaces clock hours (Pay this week returns a `warning`); the Time page shows "Typed X vs clocked Y". (3) Signed-in
  clocking: only members of a time-tracked crew, or roles the owner ticks (`settings.timeTracking.selfClockRoles`); field
  roles never. (4) Every people action names `userIds` (empty → 400); clock-out re-reads who is clocked in first
  (`latestOpen`). (5) "N shifts need a finish time" (`loadOpenShiftsQueue`) leads Today (payroll admins) and the morning
  email. (6) A typed labor line on the same job/week: the clock line says CHECK; adding one returns a `warning`. (7) Office
  add/edit and finish answers refuse overlapping time (`overlapRefusal`). (8) Payroll recompute holds a per-person lease
  (`time_feed_try_lock` / `time_feed_unlock`). (9) Time recorded after its week's approval began (`ended_recorded_at` >
  `lock_claimed_at ?? locked_at`) is carried into the next open week, split at the cutoff. "Already paid" is per approved week: week w was paid by the LATEST approval among w and every newer week of the run (approvals can happen out of order). Known gap, accepted: an end recorded just before an approval whose sync runs after the approval starts is paid by no week; the office adds it in an open week. (10) The outbox queues the tap
  first; a tap waiting for its location holds its place (≤ 5 s).

**Known Redundancy additions (2026-11-11, time clock):** (KR-49) The old `crews` table (`20260213_operations_tables.sql`,
`members uuid[]`, `/admin/crews`, `app/api/admin/crews`, read by `/ops/schedule` and `/ops/dashboard`) is a deletion
candidate: crews are `sub_contractors` (+ `crew_members` for in-house time-tracked crews). Don't add readers. (KR-50) ~~"The payroll
period for this cutoff (±36 h)" written 4×~~ **DONE at the integration merge (2026-11-11):** `findWeekNear` (same calendar
date in the company zone) / `findOrCreateWeek` (`lib/payroll-periods.ts`) are the only week lookups — pay week, next week,
fixes and the time clock; `findPeriodForCutoff` deleted. `periodIsEditable` lives in `lib/payroll-periods.ts`. (KR-45, recount) "migration not applied" checks: +1
(`isTimeTrackingNotReadyError`, built on `lib/supabase/errors.ts`).

## Day first + crew-lead-only clock (2026-11-30, Nathan) — NO migration

Builds on the existing day clock (kind `'shift'`, `DayClockCard`, `startDays`; one card on Today, the job page and the crew link). Nothing new to apply.

- **Setting `orgs.settings.timeTracking.dayFirst`** ("Crews clock in for the day, then at each job", Settings → Time clock; owners; `mergeOrgSettings` path ['timeTracking']). **Default OFF for everyone** (a company that never saved it keeps the old union rule byte-for-byte; chosen over "ON for companies with no entries yet" because that answer would flip once the first entry exists). ARX has `timeTracking` off: nothing changes.

- **ON:** (1) pay on a local day that HAS a day entry = Start day → End day minus breaks (`paidTime({dayFirst})`); job taps and tapped drive gaps on that day add nothing (never double counted; the old travel-gap rule is replaced there). Days with no day entry (old data, crews that never tapped Start day) pay by the union rule exactly as before. (2) Job clock-in with no day started starts the day at the same instant (`startDays` in `applyClockTap`, same tap id so a replay is a no-op; never blocks the crew). (3) End day closes the open job entry and machines (already so). (4) Job labor cost = job taps only: `allocateShiftTime({dayFirst})` allocates nothing; shop / travel (`paidTime().shopTravel`) is paid, not costed. Hourly billing is untouched (reads job entries). (5) Forgotten day: `autoCloseForgotten` already covers `shift` rows. (6) Office Time page: each person's "Days" block (`TimeListPerson.days`: day span, jobs inside, Shop / travel, lunch); edits still go through the entry list with reasons. A job tap OUTSIDE the day on such a day is not paid and raises the `outside_day` warning.

- **Only the crew LEAD clocks the crew (server-enforced).** A signed-in plain member of a crew that has a lead (`allowedPeople` → `readOnly`) gets 403 "Your crew lead clocks the crew in." on every tap (day, lunch, job, equipment); their Today / job card shows a read-only status ("Day started by <lead> at 6:42 AM · you're on the clock" / "Your lead hasn't started the day"). A crew with NO lead keeps self-clocking so nobody is locked out. The crew phone link (no login) is the lead's tool, unchanged; office edits unchanged. Self-clock roles who are on no crew are unaffected.

- **Review fixes (2026-11-30):** (1) With the day clock running, the crew page's "done for the day" and the job card's "Done here — and end the day" send `day_end` (an auto-started day is never left running into a forgotten-clock flag). (2) Day keys are the shift START day only (`daysOfShifts`); a 10 PM – 2 AM shift never wipes next morning's job time. (3) A crew "has a lead" only when an ACTIVE person is one. (4) A job clock-in's auto-start never closes another open day (`startDays({autoStart})`); only the forgotten-clock rule does. (5) A member on two crews: crews are ordered by id, the first with an active lead wins (read-only there), else the first; an entry is filed under the stop's crew when it is one of the actor's crews. (6) Cut-over: a read-only member can still clock OUT / end a clock that is their own self tap ("End my clock"; a lead-started clock never); the read-only card shows failed-tap notices; a person holding a `selfClockRoles` role who is also on a crew keeps self-clocking. (7) Day first: job cost skips job time outside the day (`workInsideDays`); the Days block shows only when `dayFirst` is on. **Flipping `dayFirst` does not recompute weeks already synced:** each week re-prices on its next tap, edit or the office Time page save.

- **Round 2 (2026-11-30):** "done for the day" is decided by the SERVER: the tap carries `endOfDay` and, under day first, `clock_out` ends the day too (not when `forTravel`); the phone's `optimistic()` follows the same rule (`ClockState.dayFirst`: a queued job tap shows the day started). "End the day for the crew" confirms with the names of everyone on the clock, other stops included. The cut-over exception (a read-only member ending their own clock) ends only rows with source `self_tap` (`loadEnding`), never a lead's day or lunch; a lead-started lunch could stay open in that corner. Settings help: don't list the role your crew members have in self-clock roles.

- Not run here: the mobile case `my-day-member-readonly` (no Playwright browsers on this box).

## Labor cost by work day + visits with no job (2026-12-04, owner approved)

Owners read Reports → Profit by division by quarter: crew time must land on the day it was worked and on lawn / cleaning visits too. Migrations NOT applied. **Release order (the one order): `202612050110_visit_labor_costs` → `202612050111_rpt_division_pnl_crew_labor` → deploy the code** (0111 reads 0110's table; the report reads 0111's column). The code survives being deployed early (it probes `visit_labor_costs` and keeps the weekly shape; the report runner reads without the pending column), but those are safety nets, not a second order. **Code rollback is unsafe once day lines exist:** the previous code reads a week's clock line with `.maybeSingle()` and throws when a week has several day lines; archive all but one clock line per job and week first. Writer: `syncTimeFeeds` only (`writeJobLaborDays`, `writeVisitLaborDays`, lib/time-tracking-db.ts) — no second system.

- **Days:** company time zone (`orgs.timezone`), split at local midnight (`localDayWindows`, lib/time-tracking.ts: 23 h / 25 h on clock-change days, March + November tests). Day-clock time after midnight is dated the next day even when every stop was before midnight (shared to those stops). A day can belong to two pay weeks when the cutoff is mid-day: rows are keyed by (pay week, day). Job line key: unique `(job_id, time_week_ending, incurred_on)` (`job_cost_lines_time_day_once`; replaces `job_cost_lines_time_week_once`).
- **Visits:** work time on a visit whose entry has no job (`production_job_id` null) AND whose work order has no job → `visit_labor_costs` (org, visit, pay week, day, amount, seconds, allocated, unpriced; RLS on, no policies: service role only, read through the report runner's `reports:financials` gate; a trigger refuses a row whose visit is in another company). A visit that belongs to a job costs to the job only (the job line reads entries by `production_job_id`), never both. Day-clock time no stop covers is shared over that day's stops, visits included (`allocateShiftTime` per day). Rows are rewritten from the clock (upsert on the key), and a day with no time left is removed: two taps or a retry never double. Each job / visit and pay week is recomputed under its own lease (`withCostLock`, SQL `time_cost_try_lock` / `time_cost_unlock`; waits ~4 s, then recomputes anyway), and everything it depends on (the stop's entries and the people's own entries) is read again inside the lease, so a slower sync can't write stale numbers over a newer one. Without the function (migration not applied) it runs unlocked. A cost failure in one week never stops another week's payroll hours (each week's cost is caught, the first error is raised after every week's hours are written).
- **Leases (fix 2026-12-05):** for BOTH `withFeedLock` (payroll hours) and `withCostLock`, only `true` means held; `false` and `NULL` mean someone else holds it (the live `time_feed_try_lock` answers NULL, not false, when held — before this fix payroll recomputes never waited). "Not applied yet" is only an error with code PGRST202 / 42883 that names the exact function (`isMissingFunctionNamed`, lib/supabase/errors.ts); a permission error is a real error. The fake test DB answers both leases `true` unless a test stubs them. Clock and office time routes have `maxDuration = 60`.
- **No lost hours recompute (2026-12-05).** The payroll lease is 20 s and the wait ~22 s (74 × 300 ms; wait > lease: a dead holder can never make a recompute give up). Chosen over lease renewal (simpler). **Worst-case holder time:** one person's recompute is ~10 short reads/writes (their entries, the approved-week run, the pay plan for the week, the hours upsert + audit) — normally well under 1 s; it passes 20 s only if several of those statements each run into long database timeouts. Then a second worker may recompute the same person at once (last write wins, both from the clock), and the approval re-sync below is the backstop where the money is fixed. The hours step is isolated per person like the cost step: a failure is noted in `skipped` (with the save's status), the rest of the crew and the later weeks still run, the first error is raised at the end. Callers still only log it, so **approval is the guarantee:** `approvePayWeek` (lib/payroll-approve.ts) first runs `resyncPayWeekClockHours` (the hours step only, `hoursOnly`, for everyone with time entries in the week or clock-fed hours on it; the switch is read strictly, so a failed read stops the approval instead of skipping the check). Changed hours → the shown total no longer matches → nothing is paid ("changed", the screen reloads). Hours that can't be refreshed → 409 `clock_hours_stale` "Couldn't refresh hours for <name>. Nothing was paid — try Approve again."; Approve again is the re-sync. The people are found from data that can't be cut off (both reads paged past 1,000 rows): everyone with clock-fed hours on the week (even when the switch was turned off since) and, with the clock on, everyone with time entries in the week. A clocked person with no pay rate is not "out of date" (unchanged: their clock hours don't reach payroll) and never blocks approval, but is never missed: "Pay this week" and the Approve confirmation list each one ("<name> — N h clocked, no pay rate set. These hours aren't paid or costed.", link to the pay plans; `loadClockedWithoutRate`, read-only, clock on only). Time clock off (ARX): no clock data read, approval unchanged. Morning cron `maxDuration = 300`.
- **No pay rate is never a silent $0:** the seconds are kept (`visit_labor_costs.unpriced_seconds`, `job_cost_lines.time_unpriced_seconds`); a job day worked only by people with no rate keeps a $0 line that says "N h not costed: no pay rate".
- **Before the migration** the feed keeps the old shape exactly (one job line per pay week dated the week ending, visits skipped): `laborByDayReady` probes `visit_labor_costs` once per sync, right before the labor cost (after the payroll hours, so a probe failure never skips pay), never cached.
- **Lines written before the change** (one per week, description `Crew time — week ending …`) are replaced by day lines on the next re-sync of their week: the week line is taken off FIRST (then revived as its own day's line if that day has time), so a failure part-way leaves the week short until the next sync, never counted twice. Left-over ones: `release_backups.clock_labor_daily` (preview / snapshot / record) + `scripts/clock-labor-daily-resync.ts` (re-costs with the one writer; payroll hours untouched) + `release_backups.undo_clock_labor_daily` (all-or-nothing per job and pay week: a group with any line changed or added since the record step is left alone and counted; restores amount, day, text, status, approval incl. `approved_by` / `approved_at`, and `time_unpriced_seconds`). Live 2026-12-04: one line (a demo company); ARX none.
- **Known gap:** a visit attached to a job AFTER its time was clocked (entries carry no job id) is costed nowhere: the visit side skips it (it has a job) and the job line reads entries by `production_job_id`. Office fix: edit the entries onto the job. Pinned: no route updates `work_orders.job_id` on an existing visit (`lib/__tests__/visit-job-link-writers.test.ts`); a future writer must move the visit's entries onto the job and re-sync them.
- The typed-labor CHECK on the clock line now looks at the same job and PAY WEEK (`; CHECK: a typed labor line is also on this pay week`); the cost-lines POST warning is unchanged (it reads `time_week_ending`).

## Start on several lots (2026-12-19, owner ask, Precision call) — migration `202612190110` NOT applied

Sod crews work 2–3 adjacent lots side by side. Crew page → Project work → **Start on several lots** (shown with 2+ open lot stops; `SeveralLotsStart`, components/time/ClockPanel.tsx): tick the lots, Start once (`clock_in` with `workOrderIds`, 2–6).

- **One open work entry per person still** (the partial unique index is untouched): the entry carries the set in `time_entries.shared_work_order_ids` / `shared_job_ids` (positional pairs, element 1 = the row's own stop; NULL = an ordinary entry). Every lot must be a crew-own stop on a job, and no job may be billed by the hour (`resolveSharedStops`), so hourly billing / T&M "unbilled" checks never meet a shared entry.
- **Job time is split EVENLY** by ONE rule (`entryStops` / `stopShareSeconds`, lib/time-tracking.ts; whole seconds, parts add up exactly). Readers that use it: job labor cost (`syncTimeFeeds` costStop + discovery + `allocateShiftTime`, which counts every lot as a stop for day-clock allocation), `loadWorkSecondsByStop/Job` (dashboards), crew incentives (`timeOnSite`: the crew's stretch counts 1/N; who worked it), auto-roll's "has clock time", the office Time page label ("Lot 1 + Lot 2 (split evenly)"), `rpt_time` (one row per lot, hours / N). Reads on a job / stop go through `readOnStops` (adds `shared_*_ids.ov.{…}`, falls back to the plain filter before the migration). **Any new job-time reader must use these two**, never `production_job_id = x` alone.
- **Pay is unchanged:** one entry = one stretch of paid time (`paidTime` never looks at the set).
- **Stop:** Clock out / Done / End day end the entry (all lots). **"Done with this lot"** on one lot = a clock-in with the remaining lots (or the one left): the entry ends at that moment and a new one starts, so the rest is re-split from then. The same set again is "already here". Office edits that move a shared entry to one stop (or change its kind) drop the set; edit / remove re-cost every lot it was on.
- Before the migration: reads work unchanged (`TIME_ENTRY_COLUMNS = '*'`); a several-lots tap answers 503 "Starting on several lots at once turns on once its database update is applied" (permanent, nothing left half-moved).
- Not built: several lots from the signed-in job page card (it clocks one job).
