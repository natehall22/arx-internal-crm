# Scheduling: installs, calendars, rolls

> Read this when you touch: `/ops/schedule`, `app/api/ops/install-schedule/`, `lib/job-trades*.ts`, `lib/install-schedule-assign.ts`, `lib/calendar/`, `lib/google-calendar.ts`, `lib/work-order-roll*.ts`, `lib/schedule-filters.ts`, `components/ops/JobTradesCard.tsx`.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Calendars: Google + Outlook behind one interface (2026-11-17)

- `lib/calendar/provider.ts` is the contract (`CalendarClient`); `lib/calendar/google-provider.ts` wraps `lib/google-calendar.ts` unchanged; `lib/calendar/microsoft-calendar.ts` is Microsoft Graph (timed events UTC on the wire; ALL-DAY events are a date at 00:00 in the org zone `CALENDAR_BUSINESS_TZ` with `isAllDay`, and read back as the org-local day; Graph cannot suppress guest mail, so an explicit `sendUpdates:'none'` skips Outlook updates/deletes of events with guests and returns `{skipped}`; switching provider is blocked while the install-scheduling account has future install events, `lib/calendar/switch-guard.ts`). **ONE token reader: `getCalendarClient` in `lib/calendar/connection.ts`** (replaced eight hand-copied `getValidAccessToken` helpers; do not add another). Callers never branch on provider. One provider per user; Outlook tokens are sealed (`user_microsoft_tokens`, SECRETS_ENCRYPTION_KEY), refresh tokens rotate. Outlook connect is always the signed ticket + PKCE (`purpose 'microsoft'`). Off when `MICROSOFT_CLIENT_ID/SECRET` unset. Setup: `docs/microsoft-calendar-setup.md`.

- **Task events (2026-12-19):** timed tasks (reminders) are written to the assignee's calendar through `getCalendarClient` by `lib/reminder-calendar.ts` (rules in `customers-and-threads.md`, "Task times"). All work shows tasks as type `task`.

- Known gaps: the legacy Google connect (bare user id as state) on the legacy host is weak (login-CSRF) and should move to the signed ticket; `scheduled_appointments.google_event_id` / `work_orders.install_google_event_id` now also hold Outlook ids (names are legacy); events are not migrated when a user switches provider; Graph cannot suppress invite mail, so `sendUpdates:'none'` drops attendees on Outlook events. Install moves use `externalOnly`, which Outlook treats as a normal update (see "Telling crews").

## Precision scheduling: Not ready — roll, move log, All work, shared filters (2026-11-30)

- **Roll = a date change through the EXISTING writers, never a new one.** `lib/work-order-roll.ts` (`rollWorkOrder`) picks the crew's next working day (`rollTargetDay`, `lib/work-order-rolls.ts`: Mon–Fri and not a company holiday from `companyHolidays`, the company's own list; the auto-roll targets and the "Roll to <day>" label use the same; there is no per-crew work week yet) and calls `applyVisitAction` 'move' (service visit) or `assignInstallTrade` (`lib/install-schedule-assign.ts`, the assign route's writer moved out of the route; trade work order, keeps the job schedule re-derive + Google/Outlook invite). Routes: staff `POST /api/ops/work-orders/[id]/roll` (jobs:edit), crew phone link `POST /api/crew/day/[token]/roll` (own stops only).

- **Move log; "Rolled N×" is DERIVED from it (migration 202611300170, NOT applied; no `roll_count` column):** `work_order_moves` (kind `roll`|`shift`|`move`, reason CHECKed; no browser policies — read with the service client) is written only by `recordWorkOrderMoves` (`lib/work-order-moves-db.ts`, SQL `record_work_order_moves`) from applyVisitAction 'move', `bulkShiftVisits` (kind 'shift', reason only if sent) and the assign writer when an already-scheduled order lands on another day — and only AFTER the date write really changed the row. **Only `kind='roll'` counts**: the Roll button, and (2026-12-31, Nathan) a person moving a job crew LATER once its day has come (`personMoveKind`: old day today or past, new day later and not before today, so correcting one past day to another is not a roll; applied by `assignInstallTrade` when no kind is sent, only where `lateRolls` is on, so it covers the Change window, a drag, the Move sheet and the AI). Changing a future day, moving earlier, rain shifts, service-visit moves and take-off-then-rebook stay history. A change put straight back within 15 minutes (the Schedule's Undo) counts neither way round: a roll then Undo, or a future day pulled to today by mistake then Undo. `withoutUndone` decides this when counting (per work order, oldest first), and the history marks its rows from the same answer: counted rolls first, then "Other date changes (not counted)"; a failed read says "Couldn't load"; the list is the latest 100 plus any older counted roll. The AI's preview says when a move will count. Plain moves logged before 2026-12-31 are not recounted. The Change window offers the four reasons (optional) when the move will count. `loadWorkOrderRollCounts` / `loadRollCounts(jobIds)` → `{ total, byReason }` (`rolledSummary`: "Rolled 3× (site not ready 2, builder asked 1)") is the read for invoicing. Rolls are compare-and-set on the day the caller saw (`expectFrom` / `expect`): a second tap or a prior office move gets 409 "Already moved". Roll is hidden in the MIDDLE of a multi-day trade (`canRollTrade`). Once its LAST day has passed the office can roll it, saying how many days are left (`days_left`, ½ up to the booked length; `needsDaysLeft`); a crew's phone link still cannot, and with `lateRolls` on the nightly run skips company holidays. **A late crew** (last day passed, not done, job open) has a visible "Roll to <day>" on its row and in the job header (one late crew rolls there, more open the crews). **All of the 2026-12-31 changes are behind the company feature `lateRolls`** (Settings → features; off by default; needs service plans): the late Roll on rows and header, days left, a later move counting, "Rolled N×" on jobs with its history and filter, the Undo rule, holiday skipping for roll and nightly targets, and the Move-sheet link. Off = a service-plans company keeps the ••• Roll, Mon–Fri targets and every `roll` row counted. Companies without service plans are not offered Roll. A crew work item with no crew on it is not offered Roll. In the Schedule's Move sheet a late crew of more than one day links to the job instead (the days-left question is only there). A crew roll with no nominated scheduling account never borrows another user's calendar: the invite is skipped and the job gets the note "Calendar invite still shows the old day". It never fails a move (missing table/function = nothing logged). Report column `rpt_visits.rolls` is migration 202611300171 (apply after 170). Known gap: `rpt_visits.rolls` counts every visit `roll` row, an undone one included. The Board filter bar shows only for service-plan companies; All work says "Showing first N — narrow the dates or filters" when a source hits its cap.

- **Roll UI and "All work" are for companies with service plans on** (`isOrgFeatureOn('servicePlans')`); a company without it sees the Board / job page crew card unchanged (the move log still records). The `lateRolls` switch covers **"Rolled N×" per JOB** (all its crews, `loadJobRollCounts`): job page header (tap = history, the nightly run shows as "Moved by itself overnight"), Projects card, List column (sortable) + Never / 1–2 / 3+ filter, and the job side panel. One bulk read per page; nothing at 0.

- **One filter rule:** `lib/schedule-filters.ts` (`filterWork`) + `components/schedule/ScheduleFilterBar.tsx` on the Board, Visits board and All work; the work-orders list uses its DataTable filters. Last filter and named views live in `table_views` (hidden view `__last`). `properties.community` (development) is read if the column exists.

## Auto-roll of a job's crew work (2026-11-30, owner request) — same switch as visits

The nightly "Roll unfinished work to the next working day" (`orgs.settings.scheduling.autoRoll`, OFF by default, Settings → Nightly schedule) now also moves a JOB's trade work orders (`work_order_type 'install'`, one per trade). One switch, same hourly cron run, same cap and fail-closed paging as visits (`runAutoRollForOrg`, `lib/schedule-nightly-db.ts`); no migration.

- **Unfinished trade** = status `scheduled`, with a crew and a day, whose LAST day (`tradeLastDay`: a 1½ / 2 day crew spans two dates) is before today in the company time zone (`canAutoRollTrade`, `lib/work-order-rolls.ts`). A multi-day crew is never moved mid-work; its length is kept. Done / cancelled, no crew, no day, a cancelled or on-hold job, and a trade a person moved today are left. Clock time is not asked of trades (subs don't clock).

- **Writer:** the existing `rollWorkOrder` (`auto: true`) → `assignInstallTrade`, so the job's derived schedule, the Google / Outlook invite and the crew link follow; compare-and-set on the day seen (a second run is a no-op). Logged `auto_roll` (never counted as a "Not ready" roll). A failed invite keeps the move and writes the existing job note "Calendar invite still shows the old day". Job money and status are never touched.

- **End-of-day bell** also lists job crew work still open today by job number and trade only ("Job 26-0003 · Landscaping"), worded "Rolls to the next working day if not done" when auto-roll is on.

- **Review fixes (same day):** (1) **At most once**: work with an `auto_roll` move and no later person move is skipped (`autoRollSpent`, `lib/auto-roll-state.ts`, the one reader of that state) — visits too — and is listed for the office: Today card "Crew work not marked done" (`loadCrewNotDoneQueue`, owner / ops) and the 6 PM bell ("… — mark done or move it"). A person's move re-arms it. (2) Trades move only when the job is `sold / materials / scheduled / in_progress` (`jobAllowsAutoRoll`, an allow-list; roll and bell). (3) A job's crew lands on the next working day AFTER today (`autoRollTradeTargetDay`); visits keep landing today. (4) The cron runs, and the Nightly schedule card shows, for `servicePlans` OR `projectTools` (settings route `ownerAuth`; its own hub entry for project-tools companies). (5) The bell lists only crew work whose LAST day is today, links to the Board when only crew work is listed, looks jobs up ≤ 200 ids at a time, and says "Job crew work list couldn’t load" instead of leaving a failed list out.

- Off for ARX (nothing saved = off); the cron runs only for companies with `servicePlans` or `projectTools`.

## Install Scheduling — crews per trade (2026-09-15)

A job's crews are **trades**: one `work_orders` row per trade (`trade` = a slug from the company's own
list, `org_trades` — read ONLY via `loadOrgTrades` in `lib/org-trades.ts`, falling back to `DEFAULT_ORG_TRADES`
until migration 202611060030 is applied; composite FK `(org_id, trade)`; slugs never change, trades are turned
off not deleted; owners edit it at Settings → Job setup; client components get the list from the server response; every trade label — catch-up, data health, crews — comes from `tradeLabel(slug, orgTrades)`, never a local map; sub Services choices are the org's active trade labels and match a crew via `subServicesMatchTrade` (slug OR label, case/space/underscore-insensitive; older free-text values like "Doors" stay on the sub)),
`work_order_type='install'`, each with its own sub, date, length
(`install_days` ½ | 1 | 1½ | 2, ops-selected), Google invite, and crew photo link. Pure helpers
in `lib/job-trades.ts` (client-safe), DB in `lib/job-trades-db.ts`.

- **One write path:** `POST /api/ops/install-schedule/assign|unassign` take `workOrderId`.
  `production_jobs.scheduled_date/install_days/assigned_sub_id` are DERIVED by
  `syncJobScheduleFromTrades` — never write them directly. Earliest crew date; roofing crew as the sub.

- **Trades are created lazily** by `ensureJobTrades` (board + job page load): the primary trade
  adopts the job's existing sub/date/Google event; gutters/siding/windows are auto-added from sold
  line items (fascia/soffit deliberately not). Removing a trade sets `cancelled` (kept, so it isn't re-added).

- **Crew photo link** `/crew/[token]` (public, `lib/crew-link.ts`): 4 walk-around photos per trade
  into `photos.work_order_id`. Token rotates on sub change, dies on unschedule/remove/job cancel,
  expires 30 days after the crew's last day. Link goes in the invite notes.

- Marking a trade done needs its 4 photos (override allowed). The JOB is never auto-completed —
  `complete` starts payroll; the job page warns if crews are still open.

- ½ day is a timed 4-hour event; 1/1½/2 are all-day over 1/2/2 dates.

- **Legacy `/sub-portal/[token]` no longer works** — its anon RLS policy leaked every portal-enabled
  sub's token/phone/email and was dropped 2026-09-15. Deletion candidate (the crew link replaces it).

## Install account picker — who crews share with (2026-11-30)

Settings → Crews & subcontractors has a "Crews share their calendar with" card (`components/subs/InstallAccountCard.tsx`) that sets `orgs.install_scheduling_user_id` (before this there was no screen; the share box showed a bracket placeholder). No migration.

- **ONE reader/writer** `lib/install-account-db.ts` (`loadInstallAccountState`, `saveInstallAccount`), route `/api/admin/subs/install-account` (GET: anyone who sees the crews page reads the current account, only owners get the list; PUT: owners only via `isSuperAdmin`, same-site). The pick must be an ACTIVE person of THIS company (`orgDb`) with a Google or Outlook connection (`getCalendarConnectionStatus`). Moving from one account to another is REFUSED (409) while future install events exist — the same count as the switch guard, now `upcomingInstallEventCount` in `lib/calendar/switch-guard.ts` (the guard uses it too); an unreadable count fails closed here. The first pick (nobody set) and re-picking the same person are never blocked. Connecting a calendar stays on `/admin/scheduling` (link on the card).

- **Share steps** are `buildCalendarShareInstructions` (`lib/calendar-share-instructions.ts`, pure): with no account or no address there are NO steps, only "Pick who crews share with first" (never a placeholder crews could be sent). Outlook steps for an Outlook account (the address is the connected Microsoft account, not the CRM login), Google steps for Google; both say "Use the same kind of calendar as <company>: Google|Outlook."

- **Cross-provider limits (verified in code, not told to crews):** Google free/busy reads any Google calendar shared with the account; it cannot read an Outlook calendar. Outlook reads through Graph `getSchedule` (`lib/calendar/microsoft-calendar.ts` `getFreeBusyForCalendars`): that returns busy times only for mailboxes the connected account may see (same Microsoft 365 tenant, or an external one federated with sharing); anything it cannot read comes back as an error and shows as "not shared", never "free" (`resultFromSchedule`). A Google crew calendar is unreadable from an Outlook account. Hence the "same kind" line.

- **Never traps the owner (review fix):** the future-installs block applies only while the current account is usable. A current account that is gone, inactive or disconnected (`state.problem`) never blocks. For a working account an owner may override with a typed reason (min 5 chars, `overrideReason`); the refusal says how many installs sit on that calendar and that their invites stay there, and the override is written to the server log only (no audit table without a migration — add one if owners want it on screen). The card shows the same count while an account is saved.

- **Saved but unusable account** gets its own share-box text ("<name>'s calendar isn't connected — reconnect it or pick someone else", inactive / missing variants) — `installSchedulingProblem` from `/api/admin/subs`, which now reads the ONE state `loadInstallAccountState` (the old inline copy is deleted). Role list: `SUBS_ADMIN_ROLES` in `lib/subs-access.ts`.

- **Google address:** no Google account email is stored (`user_google_tokens` has none), so crews share with the CRM login email; the card says "make sure that's the Google account <name> connected". Storing it at connect time needs a migration + the OAuth userinfo scope — not built.

- **Subcontractor words on sibling screens:** `hooks/useSubWords.ts` returns each screen's own roofing spelling for the default profile and the profile's `sub`/`subs` word otherwise (InstallScheduleClient, ScheduleJobModal, both work-order screens). Left as is: `/admin/suppliers` vendor type labels (vendor type, not the crew list), the Sub: chip in `OpsBoardJobCard`.

- Changing the account does NOT reset `sub_contractors.calendar_share_verified_at`; crews have shared with the old address and must share again (the card says so).

- Mobile case `install-account` in `e2e/mobile.spec.ts` (harness screen `install-account`).

## Install Scheduling — deployment knobs

`/ops/schedule` assigns installs to subcontractors and exports them to Google as
all-day events. Three environment variables, and they are NOT interchangeable:

| Var | What it is |
|---|---|

| `GOOGLE_INSTALL_CALENDAR_ID` | Legacy fallback for the calendar installs are written to. Prefer `orgs.install_scheduling_calendar_id` (below), which needs no deploy. |

| `CRON_SECRET` | Unrelated; existing. |

**`info@arxroofing.com` cannot be the scheduling account.** It is the
customer-facing address (contracts, warranty claims, `lib/crm-email-from.ts`) but
is an ALIAS, not a Workspace mailbox — it cannot own a calendar or hold a Google
token, and there is no `users` row for it. Confirmed with Nathan 2026-09-08; do
not re-propose it without checking that first.

**Which Google account installs act as** is `orgs.install_scheduling_user_id`, a
column rather than an env var so it changes without a deploy (set to Nathan
2026-09-08). It reuses the per-user Google connection that appointment
scheduling already has — `user_google_tokens` + `getValidAccessToken`, connected
on `/admin/scheduling`. Appointments are per-closer because a rep owns their own
booking; an install belongs to the company and a subcontractor, so it needs one
nominated account instead. `resolveInstallGoogleToken` is the single answer, used
for BOTH the event write and the free/busy read — they must match, because crews
share with exactly one address and RSVP is read off events that account owns.
Unset, it falls back to the acting user. The subs admin page prints that same
account's email in its share instructions, resolved server-side, so what crews
are told cannot drift from what the server reads.

**Which calendar** is `orgs.install_scheduling_calendar_id`, resolved in the same
call (`resolveInstallCalendarConfig`) because nothing ever needs the account
without the calendar. NULL falls back to `GOOGLE_INSTALL_CALENDAR_ID`, then that
account's `primary` — i.e. someone's personal calendar, which is what a dedicated
install calendar exists to avoid. Note `production_jobs.install_calendar_id` is a
different thing: it records where a specific job's event actually went, so an
update or delete still finds it after this setting changes.

Subs do **not** OAuth. They share their calendar once at Google's "See only
free/busy (hide details)" — ARX sees busy blocks, never event details. A sub who
never shared is reported `not_shared`, **never** as "free"; conflating those
would make the board confidently wrong. Conflicts warn, never block: subs work
for other GCs and their calendar is not the whole truth.

Invites reach any email address — Google mails a standard `.ics`. **A Google
account is not required**; do not reintroduce copy claiming otherwise.

## Schedule & Crews card layout (2026-11-30)

`components/ops/JobTradesCard.tsx` (one component, rendered by both the old and v2 job page bodies): the "Add a trade" select is `w-full min-w-0 max-w-full` on phones (button full width below it), side by side from `sm`; text 16px. A select is as wide as its longest option, so never give a bare select in a card a natural width. `e2e/mobile.spec.ts` `trades-card-contained` (job-page and job-v2) uses a long trade label and fails if any control passes the card's right edge. No data or behavior change.

## All work month chips + status chips (2026-12-03, Precision Maintenance request)

- Month cells list item chips (colored 2-letter type badge from the trade label, "<development, else customer, else address> · <what>", 4 then "+N more" that opens the day) from `lib/schedule-chips.ts`; below the `lg` breakpoint the cell keeps the per-section count with tap-to-open. Search (`filterWork`) narrows the chips live.
- **Status chips map existing states only** (`workStatuses`, `lib/schedule-filters.ts`; `WorkItem.statuses` is computed in `lib/all-work-db.ts`): needs scheduling = no day (Board queue only; the calendar holds dated work), scheduled = dated and not done/cancelled/skipped, rolled = roll count > 0 (`work_order_moves` kind 'roll') and not done, done = completed, ready to bill = a visit that sits in a visit unit or a month unit's visit list of the Ready to bill screen's OWN answer (`loadReadyToBill`, same look-back and category scope; units that wait under its default grouping (`unitWaits`, by month, this month not included) read just done; no second rule). Install trades are done only (no ready claim until `loadBillableJobs`' per-job core can be called directly). A failed or not-set-up read is unknown = no claim. Only people who can bill (`canBillService`) get the status in the payload (`canBill` is answered with it and hides the chip otherwise). Shown per screen: All work (scheduled / rolled / done / ready to bill), Visits (scheduled / rolled / done), Board (needs scheduling / scheduled; Board rows carry no done state).
- `ScheduleFilters.tech` is now a comma-joined id list like `crew`; the All work bar uses one searchable `AssigneePicker` (crews + staff) instead of the two dropdowns; a saved id nothing on screen carries shows as a removable "Unknown (removed)" row, and the panel closes on Escape / outside click.

## Dispatch = the Schedule's Day view by crew (2026-12-22)

`/ops/schedule?view=day` (menu "Dispatch"). `lib/dispatch.ts` (pure) + `components/schedule/DispatchDay.tsx`. No loader or writer of its own: rows from `GET /api/ops/install-schedule` and (service plans) `GET /api/ops/visits`; a move posts to the assign route (`assignInstallTradeAsStaff`) or visit `assign` (`applyVisitAction`). Move controls need `jobs:edit`. Finished, started (the assign writer would put it back to "scheduled") and a person's own visit are not movable. A crew day is the company setting "Crew day (hours)" (`orgs.settings.scheduling.crewDayHours`, default 8, owners, Settings → Crews & subcontractors; `lib/crew-day.ts`; free / over math only, `install_days` is a share of it); a visit with no `estimated_hours` is said as "with no hours", never counted as free for certain. No money on cards. A visit crew change is written to the plan history inside `applyVisitAction` 'assign' (`service_plan_changes`, action 'updated', field `visit_crew`); readers that judge a plan's status from its latest history row skip that field.

## Week, Month and Day share one board kit (2026-12-22, Nathan via Evan's demo)

Tabs: All work · Visits · Day · crews · **Week** (was "Board", `?view=week|board`) · **Month** (was "Calendar", `?view=month|calendar`; the old job-level ProductionCalendarClient is deleted). Pure rules `lib/dispatch-week.ts`; visuals and the one move path `components/schedule/schedule-kit.tsx` (`useScheduleMoves`, `MoveSheet`, `NotAssignedTray`, `ScheduleCard`, `loadSchedule`).

- **No writer of its own.** A drop / Move… goes through `moveRequests`: a trade = ONE `POST /api/ops/install-schedule/assign` (day and crew together; a same-day crew change sends no date so a stale page never moves the day back); a visit = `applyVisitAction` `move` and/or `assign`. Undo (toast 10 s + Cmd/Ctrl-Z) posts the same writers back (`undoRequests`; a tray trade goes back through `unassign`); only what landed is undone. A card's move is gated before its first await (double drop / retry = one write). Permission, move log (`work_order_moves`) and job / plan history come from those writers.
- **Capacity** = the company "Crew day (hours)"; drop preview "Fits · 2h spare" / "Over by 2h" on every day a booking covers (worst day speaks); Month dot = fits / near (80%) / over across crews. Days are bare YYYY-MM-DD in the company zone (today from the server); the week starts on `orgs.settings.scheduling.weekStartDay` (default Monday, owners, Settings → Crews & subcontractors, same card and route as the crew day).
- **Not assigned = work with no day**, in the pinned right column (a sheet on phones). Any card drags straight away; multi-select is behind "Select" or shift-click. Best fit = soonest day with room on a crew whose services match (`subServicesMatchTrade`), one tap to book. Group by builder › development or town; "Waiting N days" from 7 days.
- **Drop = scheduled, no dialog (2026-12-22, Nathan).** Day / Week: a crew row is that crew; the "No crew yet" lane holds dated work without one. Month: a waiting trade gets the matching, not-busy crew with the most free hours that day (`monthDrop`), else the day with a "Needs crew" chip (the assign writer takes `subId: null` only for a trade with no dated crew). A dated card keeps its crew. Right-edge drag changes length (½ to 2 days). Weekend, over capacity, wrong trade: warn, never block. Every drop has Undo.
- **Critique 1 (2026-12-23):** a drop shows on the board at once, including a Not assigned card (`withPendingQueue`), and stays there `LANDED_MS` (8 s) after the save so a slow read never bounces it; a refused save puts it back. **Company holidays** (`lib/company-holidays.ts`, stored `orgs.settings.scheduling.holidays` = `{ off, extra }`; nothing stored = every US federal holiday from `lib/door-sale-cancel.ts`, the one list; owners edit at Settings → Crews & subcontractors, `CompanyHolidaysCard`) come with `GET /api/ops/install-schedule` (`holidays`); weekends and holidays are shaded and a drop on a holiday asks "Dec 25 is Christmas Day. Book anyway?" (inside `useScheduleMoves.move`, so every board and the Move sheet ask). While a card is held every good day / crew-day is gold, full or refused red with the reason, and the tray's Best (`bestForCard`, the one rule) is tagged; a drop elsewhere says "Best was Thu · Alex Crew" in the toast. The Undo toast is bottom-center, one line from `sm` up, 8 s, 44px buttons.
- **Critique 3 (2026-12-23):** one capacity scale on every bar (`capacityTone`, `lib/dispatch.ts`: green up to a full day, red over); one status look (`StatusMark`: check = Scheduled, spinner "Saving…" in dark text); no truncated text on the boards. The Move sheet keeps the card's current crew selected even when over (Book asks); only unassigned work preselects the Best crew. Every view counts a day with `dayTone` (No-crew hours included), trade fit is `crewDoesTrade`, and "can this crew be emailed" is `crewSendEmail` (`lib/email-address.ts`). The Day view's crew columns wrap to new rows (no sideways scroll, e2e with 5 and 8 crews). A preview's colour comes from `previewTone`: amber = warns but books (wrong trade), red = over or refused. A crewless Month drop says "crews full" only at real capacity, else "No crew set" / "Calendars busy" / "Needs crew" (`crewlessReason`). "Send schedule" posts the listed crews and lines and the server sends only those that still read the same; a crew with no way to reach it is listed apart.
- **Board writes are compare-and-set** (`expect` = day and crew as loaded); a lost race answers 409 "<name> just moved this".
- A tap or click opens the job; its panel changes day, length and crew (`ScheduleEdit`).
- `GET /api/ops/install-schedule` now filters jobs with `filterJobsForPerson` (work categories + closers' own records), the rule the old Calendar used.
- Phones: no drag; tapping a card opens the "Move to…" sheet (day, length, crew). Read-only (no `jobs:edit`): no drag, no sheet. Field roles never reach /ops/schedule (job-board deny).
- **Telling crews (2026-12-22, Nathan).** One function: `notifyScheduleChange` (`lib/schedule-notices.ts`), called by every writer after its write, whoever made the change (2026-12-23 review: the board, the job page incl. "Take off schedule" (unassign), a crew's phone roll, the nightly auto-roll and rain shifts all go through it; `actor_id` null = no person; the crew that rolled its own stop gets no "Send schedule" entry for it).
  - App push + bell: batched per person after `scheduling.noticeDelayMinutes` (2) of quiet ("2 jobs moved."); push only for today through `noticeWindowDays` (7), else bell. Back where it started = nothing.
  - **Push quiet hours (2026-12-23):** `scheduling.pushQuietStart` / `pushQuietEnd` (default 21 → 6, company time; start -1 = off; owners, Settings → Crews & subcontractors). Nothing is pushed inside them (the nightly auto-roll runs at 1am); the held changes fold into the daily overview ("Today: 3 jobs. 1 job changed overnight.", or "Your schedule changed" with no work), which the cron runs before the batched push. With the overview off they go at the end of the quiet hours.
  - **Whoever made the change is not pushed about it:** a staff actor, or a signed-in crew lead rolling from their `me.` link (`crewUserId`). A roll from a crew's shared link can't say which member tapped, so that crew gets no push and no Send schedule entry for it.
  - **Crew calendars are batched too (2026-12-23, owner: no spam).** Once migration 202612230200 is applied, a schedule change does not write the event at once: `schedule_calendar_pending` (`lib/schedule-calendar-batch.ts`) keeps what the event shows from the first change, and the every-minute cron writes it once that crew has had no change for `noticeDelayMinutes`; back to what it shows (Undo) = no calendar call at all. This applies to Google too (its externalOnly still mails non-Google guests). **Trade-off:** for those minutes the crew's calendar shows the old day; it always catches up, and a failed write leaves the job note "Calendar invite still shows the old day". A cancelled trade or job is left to its own writer.
  - Daily "Today: N jobs" push to crew members at `dailyScheduleHour` (6, company time; -1 off).
  - Crews and subs without the app are NEVER emailed or texted automatically: the board's "Send schedule" (`lib/schedule-send.ts`) shows who and what, then sends once. Text only with the company's texting ready and a recorded OK for that number, else email.
  - **The crew's calendar always moves (2026-12-23 review).** A schedule change updates (or, on removal, deletes) the event with the least noise the calendar allows (`INSTALL_QUIET_SEND_UPDATES`, `lib/install-calendar.ts`): Google `externalOnly` (a Google-calendar guest's event moves with no email; an Outlook / iCloud / other guest gets Google's standard updated invite, the only way their copy moves); Outlook has no silent organizer change, so the Outlook guest gets Outlook's standard meeting update / cancellation. Never skipped, never a stale day. Only a demo company or support session sends `none` (Outlook guest events are then not moved and the sync failure is recorded). Job cancel and trade removal still send the calendar's own notice.
  - **Before migration 202612230200** (`schedule_notices` missing): `notifyScheduleChange` answers `{ ready: false }`, the writer sends the calendar update to every guest (`INSTALL_SEND_UPDATES`, the old invite email), the crew lead alert goes at once, and the board shows schedulers "Schedule notices need a database update; ask the owner" (`GET /api/ops/install-schedule/send-schedule` → `ready`).
  - Emergency visits keep the at-once crew lead alert (`notifyCrewLeads`, `lib/schedule-crew-alerts.ts`).
  - Each send is a row in `schedule_sends`. Customers are never messaged from here.
- **Undo is compare-and-set**: every Undo request carries `expect` (the crew and day the move left it on); the assign writer, the unassign route and `applyVisitAction` (`expectFrom` / `expectSubId`) refuse with 409 `code: changed_since` if anyone changed it since, and the board says it was not undone. Undo also passes the per-card gate. A dated, crewless card dropped on a crew undoes through unassign `keepDate` (+ its own `scheduledDate`): back to no crew on its own day, never to no day.
- **Crew page "Tomorrow" line** (`lib/crew-tomorrow.ts`): one line at the bottom of `/crew/day/[token]` from the same visit + project-stop readers ("Tomorrow: 4 stops, first Pafford · Lot 16"); a failed read shows nothing.
- Card: time · length, name (2 lines), trade · job number, status dot + word, crew-accepted check; ⋯ (hover / focus, always on touch) and right-click / long-press open Move…. Week filter bar is `ScheduleFilterBar oneRow` (chips one row; customer / development under More filters); other screens unchanged.
- **"Let Bill know?"** (owner go-ahead 2026-12-22): after a drop that changes a homeowner's day, the Undo toast offers it (`customerNotices`, one per customer; lots and visits excluded: visits get the company's own reminder). It opens the deal's existing thread (`ThreadPanel` `prefill`) on "To customer" with a short drafted line in the company's name; the person reviews and sends it, nothing auto-sends. A job with no deal says "No customer thread for this job" (job notes have no customer audience).
- **Arrival window + Emergency (2026-12-22):** visit cards show the window ("8am–10am") and a red Emergency badge; Emergency sorts first in Not assigned; flagging a visit on a crew's today alerts its lead through `notifyCrewLeads` (no-move change, `emergency: true`). Rules: `service-plans-and-visits.md` → "Arrival window + Emergency on a visit".
- Open: promised date (no field), fleet / rig-out-of-service warning (not on main), per-company workdays.

- **Crew links close when the work is done (2026-12-22, Nathan).** A finished or cancelled trade, visit or job closes its no-login links and the sub portal (company grace, default 2 hours): full rule and door list in `access-and-permissions.md` → "Crew and sub links close when the work is done".
- **No booking onto a past day (2026-12-23):** the staff door (`assignInstallTradeAsStaff`: assign route and AI `schedule_job_crew`) and unassign with `keepDate` + a new day (both `pastDayRefused`) refuse with "That day has passed" on the company's day (`orgTodayYmd`). Still allowed: a trade already on a past day (the job page corrects records) and an Undo of a move made in the last 15 minutes (`justMoved`). The single-visit `move` action has no server rule because the Visits board's Move sheet offers any date.

## Default view and crew suggestions (2026-12-26, Nathan)

- **`/ops/schedule` with no view** opens **All work** for a company with service plans AND at least one non-cancelled visit dated from 30 days ago onward, else **Week** (`openingView`, `lib/schedule-view.ts`; one limit-1 read, `companyHasVisits`, only when plans are on and no view is named; a failed read = Week). ARX has service plans on and no visits, so it opens on Week. A link meant for Visits says `?view=visits`; old bookmarks carrying `from` or `focus` still open Visits.
- **Suggested crew and day ("Best"):** Monday to Friday. A Saturday is offered only when no weekday-only start fits, worded as a question ("Weekdays are full. Sat? …"). Sunday is never suggested, nor a company holiday. Every date the job works (1½ and 2 days take the next one) passes the day, holiday, busy-calendar, trade and room tests. Nothing fits = no suggestion. Booking any day by hand stays allowed (warn, never block). The working days are one constant, `SUGGEST_DAYS` (`lib/dispatch-week.ts`), so a company setting can replace it.
- **"Free" is said only for a calendar that was read** for the days on screen (`useCrewCalendars`); loading, failed or not connected says "unbooked".

## Weather and work (2026-12-24, Nathan)

Seven days of forecast with the booked work: a short strip on Today (owners and office with the job board) and on the Dashboard (`weather-work`, off until added), and in the Week board's day headers. It never moves a job and never messages anyone. No migration.

- **Small on purpose (Nathan, 2026-12-24: "not take up a ton of room").** Card: a "Weather · town" label; in that same row, ONE line only when something is wrong (the soonest day's worst problem, "+N" at the right; in a card under 480px (a phone, half the Dashboard) it takes the label's place); seven day columns (day, "Today" for today, sky 20px, high, job count / "Open" / "–"; a workday with nothing booked whose weather is over the company's own rain, wind or cold limit says "Rain" / "Wind" / "Cold" instead of "Open", untinted and never on the top line: not a day to move work to), a warning day tinted, everything else in the column's spoken name. One height, 136px, from the first paint, with or without a warning, so nothing under it moves when it loads (2026-12-28; 15px more in a card under 768px for a company with service plans, whose days can hold a line of jobs and a line of visits: `visits`). It shrinks to one line when there is no forecast, and is gone for someone who may not see it; the card's side padding matches the other Today cards (the line and strip reach 8px into it); no lows, pills or "Good" text. On Today it is one strip across the page right above Needs you, at every width (Nathan, 2026-12-28). Week board: no banner; each day header has high / low and one pill for the worst problem, right under them; on a warned day the whole of it is the tap that rings the jobs.

- **Forecast:** National Weather Service gridpoint data (`lib/weather-forecast.ts`, User-Agent and timeout from `lib/weather-nws.ts`), cached an hour per grid cell. Location = the company's saved business address through `geocodeAddress` (5s limit), saved with the address it came from (`orgs.settings.scheduling.weatherSpot`). A partial match, or one whose state or ZIP disagrees with the address (or an address with neither), is refused and the screen says to check the address. The card shows the town the forecast is for (NWS `relativeLocation`, "Near Kannapolis"). A failed forecast read is remembered for 3 minutes; jobs never wait on the forecast (`/api/weather?company=1`). `GET /api/weather` has the job-board gate; field roles get nothing.
- **Work:** the Week schedule's own reader (`lib/schedule-load.ts`), so permission and work categories apply. **The card only looks:** it asks both schedule routes with `readOnly=1`, which skips `ensureJobTrades` and `ensureServiceVisits` (a dated job with no crew booking on its day still counts there, as on Today's own list, under the trade the board would create). No new count or loader. Dated trades and visits count (with or without a crew); the undated Not assigned queue, cancelled and skipped work do not; finished work never warns.
- **Never claim clear:** a missing reading is blank. "Good" needs every working hour read; a failed forecast says "Forecast couldn't load"; missing visits or a failed schedule drop "Good" / "Open day".
- **Limits** (`orgs.settings.scheduling.weather`, Settings → Crews & subcontractors, owners and admins, `/api/admin/weather-limits`): rain chance, wind (gusts or steady), cold (reads the day's one HIGH, the feed's own daily maximum that the row shows, never the coldest hour: a "Cold" warning under 40°F and nothing above it (no "Cool" note or setting; a `warnF` still saved from before is ignored); the line and the ringed card say the number; Nathan, 2026-12-24, from a real Concord week where every morning was under 40), which outdoor trades each covers, working hours (default 7–18, company time). Indoor trades are never offered, and a trade that is not clearly outdoor work starts unpicked ("when unsure, do not warn"). Roofing companies start at rain 50%, gusts 25 mph, a cold warning under a 40°F high; others at rain 60%, wind 15 mph on spraying, no cold limit without a roofing trade. Rain and wind numbers are starting guesses, not from a source. Rules: `lib/weather-work.ts`.
- **Highlight:** a warning links to `?view=week&day=…&fix=spot&at=<card>@<day>…&why=…`; the one `FixSpotlight` rings those `data-fix` cards (thin ring, no bubble, no focus; at most 25 in one link) and asks the server nothing. A warning link sets no filter and opens the Week board without the person's remembered filter (`ignoreRemembered`, so no pointed-at job is hidden; the saved filter is not erased and is back on the next normal visit), and the "Filtered — N hidden" line (shared `ScheduleFilterBar`, light) shows only when N is over 0.

## The week a schedule opens on (2026-12-27)

- Week and Visits open on the company's current week, on its own week start and time zone. On that week's last day with nobody working, both open on the coming week. The one rule is `lib/schedule-opening.ts`; neither screen has its own.
- They never move on when a link points at a place (`day`, `from`, `focus`, `open`, `at`, or a weather tap), when visits could not load, or when the visit read was cut off (`moreVisits`). Today still goes to today.
- A week the person picks by hand is written to the address (`weekSearch`, `week=`), so reload and Back return to it. No date is saved for the current week or for the week the page chose itself (`week=this` keeps the current week on its last day). `day` and `from` belong to links and are dropped on a hand move.
- A `day` link scrolls a phone to that day, and saved filters do not apply to it.
- Every link about particular work names its day (`&day=`). Only the plain Schedule, Week and Visits tabs and "open the schedule" buttons take the default.
- Visits tiles count the week on screen (the company's week start), never a different "this week" or "next 7 days". While loading they say so.
- Week: a working day is at least 140px (the week scrolls sideways under the pinned crew names; the names are not a drop target). Not assigned is judged open or folded when the board appears and on a window resize, never while in use; the person's own choice wins.
- A day of visits with no hours says "N visits, no hours set", never "0h of room left".

## Builder lots, gate notes and visit counts on the Schedule (2026-12-27)

- A builder's lot (a property with a development) is headed by its lot number on every view (Week, Month, Day, All work, Visits, Not assigned, the Move sheet, the printed truck sheet): "Lot 204" first and strongest (16 semibold, never clamped or cut), then development · builder (14). One rule, `lotHeading` (`lib/properties.ts`); cards read `card.lot`, never the label string. Ordinary jobs lead with the customer, as before.
- The truck sheet heads a lot stop with the lot number, then development · name (long names wrap). It prints a customer's first name only, except a builder account (`isBuilderCustomer`), whose full name prints.
- Never parse a display label: the development is `community` on the row (Not assigned groups by it). Crew alerts and "Send schedule" say "Lot 18 · Golden" too.
- Day on a computer: columns are at least 200px and wrap to a new row (8 crews stay beside Not assigned); with fewer crews they grow into the free width, to 280px. A card gives the development's full name (two lines, the builder cut first): never shorten a name, two developments could then read the same. A row's columns are equally tall, so the space under a short one drops on its crew, and nothing shown while a card is held may change a column's height (overlay it).
- **Call and Map are taps** (2026-12-28): each Visits stop has a 44px Call and Map button; a job or visit panel has the phone and a Map button by the address. A visit's customer phone is read only for the people who may see visits (`servicePlanRouteAuth('view')`, category scope applies), only while the visit is still to do, never with `readOnly=1`. Every link on the five views is at least 44px on a phone.
- The Week's narrow weekend columns write the high over the low. Under 360px the Day's date leaves the weekday off.
- Gate / access notes show on Schedule cards on a phone and on the Day view, in full (a computer's Week grid has them on hover). Only Schedule viewers get them (job board; field roles never reach it), only for work still to do, and never a look-only (`readOnly=1`) read. A computer's All work has them on hover.
- Visits tiles say the change as a count ("10 more than last week") in plain ink, never green or red (`compare.count`).
- Month folds Not assigned by the same rule as Week (`useTrayFits`): open only where the seven days stay at least 140px.

## A deal's next close visit (2026-12-28)

Booked only in `CloseScheduleModal` through `POST /api/inspections/schedule-close`; one booking per visit and time (`claimCloseVisit`), the prompt after it comes from the database trigger. Rules: `sales-and-leads.md` → "Visits, their answers and the next visit". Taking a visit off the calendar never removes the answer of a visit booked from it.

## Trade partner papers (2026-12-28, Nathan)

Insurance, workers' comp, license and W-9 per crew / subcontractor, with a copy of each. Switch `tradePapers` (lib/org-features.ts): on for the original company, roofing and home builders, off for lawn, cleaning and service trades. **Growth plan only (Nathan)**: in `GROWTH_FEATURES`, never Essentials; a saved plan with no answer for it = off until support adds it. Migration `202612290300_trade_partner_papers.sql` (applied 2026-12-29): where it has not run the papers screen, the warnings and the vendor link stay hidden and scheduling is as before (`papersReady`).

- **ONE reader / writer** `lib/trade-papers-db.ts`, rules `lib/trade-papers.ts`, routes `/api/admin/subs/papers` and `/api/admin/subs/[id]/papers`. Gate = `SUBS_ADMIN_ROLES`, asked inside each action; every change has a history row (`ai_audit_log`, tools `trade_papers.*`).
- **A date is the last good day.** Out of date from the day after; "soon" = within 30 days; days are the company's calendar days. Our own crews (`tracks_time`) are never asked for papers.
- **Scheduling warns** when a paper runs out before the crew's LAST day on the work (a 2-day job counts both): the job page's schedule popup, the Schedule boards (while dragging, toast, Move sheet), a new work order, and the AI tool's preview. One sentence, `papersNote`. A read that failed says "Couldn't check", never nothing. Visits of a service plan do not warn.
- **No insurance date warns too (Nathan)**: "No insurance date on file for …", but only once the company has any paper date on at least one crew that is not its own, so day one is not all warnings. A missing date never refuses.
- **Blocking is an owner setting** (`orgs.settings.tradePapers.blockExpired`, off by default). `papersStop` (lib/trade-papers-stop.ts) is asked by the staff door `assignInstallTradeAsStaff`, the office's "Not ready, roll" and the AI preview; `createWorkOrder` asks `papersRefusal`. "New work" (`isNewWork`, the one rule for server and screens) = another crew, another day, or a longer job. Work already scheduled stays, but can't move past the end date. An Undo is allowed: `undoesLastScheduleChange` (lib/job-changes.ts), the job's last schedule change within 15 minutes put back exactly (crew, day, length). A crew's phone roll and the nightly carry-over never stop on it. A crew that would be refused is never suggested as "Best".
- **Files** live in `project-files` under `<org>/trade-partners/<sub>/papers/`, listed in `sub_contractor_papers` (server only: no browser policy). PDF or picture, judged by its bytes, 20 MB. The row is made when the upload starts and shows once `arrived_at` is set; uploads that never finish are cleared a day later by the `cleanup-report-photos` cron.
- **A W-9 carries a tax id.** Only `PAYROLL_ADMIN_ROLES` and owners open or remove one, each opening is logged, and nobody else is sent its id or file name. `pathInOrg` refuses the whole `trade-partners/` folder, so no photo, document or report row can be pointed at a paper; `paperUrl` is the only door. **Every new read of a `storage_path` from `project-files` goes through `signStoredDocument` or `pathInOrg`.**
- **"W-9 on file"** is turned on by an upload or by hand. Removing the last W-9 file clears it only when an upload had turned it on (`marked_w9`); a mark set by hand stays.
- **A crew with papers is deactivated, never deleted** (FK RESTRICT; the delete route says so). An upload that never arrived does not hold it (`clearPapersForDelete`).
- **Vendors and crews stay two lists, linked** by `vendors.sub_contractor_id` (Settings → Vendors, "Same as subcontractor"; `lib/vendor-link-db.ts`). Never a third list.
