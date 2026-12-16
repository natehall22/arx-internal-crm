# Canvassing, doors and Sisu

> Read this when you touch: `app/(canvass-app)/canvass/`, `app/api/canvass/*`, `lib/canvass-*.ts`, `lib/sales-metrics.ts`, `public/canvass-sw.js`, `lib/service-worker-scope.ts`, `app/sisu/`, `app/admin/sisu/`, canvass map layers.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Core rules for this area (moved verbatim from the old CLAUDE.md "Key Rules — Never Violate")

- **Canvass attribution: `owner_user_id` wins once a pin has been transferred.** This reverses the
  old "`pin_attributed_user_id` always takes precedence" rule (amended 2026-09-04, Nathan's call).
  `pin_attributed_user_id` is frozen for the life of the pin by the `leads_assignee_display_names`
  trigger, so preferring it credited whoever *first* dropped a pin forever — including reps who
  have left. `getAttributedCanvassLeadUserId` now prefers `owner_user_id` for leads reassigned at
  or after `CANVASS_OWNERSHIP_TRANSFER_EFFECTIVE_FROM`; `pin_attributed_user_id` stays as the
  fallback for its real remaining job, keeping a pin attributed when `owner_user_id` is cleared on
  user delete. The cutoff makes this forward-only so historical door counts don't restate.
  **Any caller of that helper must select `ownership_reassigned_at`** — a row missing it silently
  falls back to the frozen pin owner instead of failing.

## Canvass service worker (was a Known Redundancy entry; now KR-22, closed)

**Known Redundancy additions (2026-11-12, canvass PWA):** (KR-22) ~~Two service workers register at scope `/`.~~ **DONE 2026-11-12 (branch `fix/sw-scope`).** `public/sw.js` and its registration are deleted (its offline behaviour outside canvass was dead weight: Maps-tile caching, stale page fallbacks, a `sync-pins` message nobody listened for). The only worker is `public/canvass-sw.js`, registered at scope `/canvass` (served with `Service-Worker-Allowed: /canvass` in `next.config.js`; manifest scope matches). `lib/service-worker-scope.ts` is the one home: it unregisters any `/`-scope registration of either old script and deletes only `sw.js`'s three caches, on every page load (`components/ServiceWorkerRegistration.tsx`, now cleanup-only) and before the canvass page registers. Neither touches IndexedDB/localStorage, so the offline lead queue is safe. The forced reload on `controllerchange` is gone.

## Canvass map layer switches (2026-11-30, Nathan)

Roof-age and storm/hail layers are their own features, `canvassRoofAge`, `canvassWeather` and `canvassSolar` (the solar panel layer) (`ORG_FEATURE_DEFS`), each with `requires: 'canvassing'`. They are paid add-ons: each is its OWN plan entitlement (set on /support → Plans; Door knocking in plan does NOT grant them; a plan map written before these keys = not in plan; NULL plan = allowed, so the original company is unchanged). `stormAlerts` (deal/customer storm matches, call list, morning email) is a different switch and unchanged.

- **Dependency lives once, in `resolveOrgFeatures`** (`featureRequires`): a dependent feature is off whenever the one it needs is off (saved value kept). The Features card and /support Plans show them indented under Door knocking; the company card locks the switch while Door knocking is off or the layer is not in plan.

- **Defaults:** roofing / no profile = ON; lawn_landscape, exterior_cleaning, home_builder = OFF (`ROOF_ONLY_OFF`; profile versions 10 / 7 / 7). Seeds follow the profile, so non-roofing plans leave them out.

- **Gates:** `/api/canvass/roof-age` → `canvassRoofAge`, `/api/canvass/weather` → `canvassWeather` (403), mobile capabilities `weather_overlay`, and the canvass page: env flag (`NEXT_PUBLIC_CANVASS_ROOF_AGE`, `NEXT_PUBLIC_CANVASS_WEATHER_OVERLAY`, global kill switches) AND the company switch. `CanvassMap` clears and aborts a layer when its prop goes false.

- **Solar:** `/api/canvass/solar` + `/verify` → `canvassSolar`; web toggle needs `NEXT_PUBLIC_CANVASS_SOLAR` AND the switch. **Native app:** `/api/mobile/capabilities` returns `roof_age_layer` and `solar_layer` (env AND switch); the iOS Layers sheet hides Roof age unless `roof_age_layer`. The iOS app has no solar-panel layer (its "Solar Home pins" toggle is a pin type, not this layer). Older builds ignore the new keys.

- **Not touched:** the weather-refresh / swath crons are global (not per company). No migration.

Sisu 444 bonus retired 2026-12-02; tables left.

## Canvassing App Details

- Google Maps with pin clustering; reps drop pins on houses

- Dispositions: `not_home`, `bad_roof`, `renter`, `go_back`, `hot_lead`, `not_interested`

- Offline-first: Zustand + IndexedDB queue syncs when connectivity returns

- Rep geo-tagging: captures rep's physical GPS at knock time (`rep_lat/lng/accuracy/captured_at`) — separate from pin lat/lng (property address)

- Territory assignment and visibility controls per role

- Canvass attribution: `owner_user_id` > `pin_attributed_user_id` for pins transferred on/after
  `CANVASS_OWNERSHIP_TRANSFER_EFFECTIVE_FROM` (see Key Rules); frozen pin owner before that

## Canvass roof-age layer and weather overlay (moved from Active Initiatives, 2026-12-03)
- **Canvass roof-age layer** — flag `NEXT_PUBLIC_CANVASS_ROOF_AGE` (set in Vercel to enable). `/api/canvass/roof-age`: NC OneMap statewide parcels (`structyear`; coverage Mecklenburg ~99%, Iredell ~91%, Cabarrus 0%) with a Cabarrus fallback joining county parcel geometry (PIN14) to the `canvass_parcel_years` Supabase table — 84k pins bulk-loaded 2026-07-08 from the county's CAMA "Real Property Building" open-data CSV (largest-heated-area building's ActualYearBuilt per parcel; re-ingest ~yearly). Client markers are `google.maps.Circle` (iOS Safari does not paint Data-layer SVG point symbols), zoom-gated ≥16, buckets 10/15/20+ yrs, copy always "est.". Cabarrus's own GIS `YEAR_` column is legacy PIN numbering, NOT year built — never use it.

- **Canvass weather overlay** (hail/wind) — Phase 1 trial BUILT on `feat/canvass-weather-overlay`, feature-flagged OFF (`NEXT_PUBLIC_CANVASS_WEATHER_OVERLAY`). Recent storm data = free **IEM Local Storm Reports** GeoJSON (bbox-scoped, near-real-time) via `getRecentStormReportsInBbox()` in `lib/roofradar-open-data.ts` — NOT the SPC WCM annual archive (that lags ~1yr; wrong for recent storms). Live NWS Alerts warnings also shown. Window = **2 years / 730 days** (insurance claim scope; hard cap). Hail (inches) + wind gusts (mph) + thunderstorm-wind-damage reports (gray "damage" dots, no speed). Separate `google.maps.Data` layer (`zIndex 1`, `clickable:false`) under pins; collapse-when-off control; claims-safe copy ("may have been impacted — free inspection", always "est."). Route `app/api/canvass/weather/route.ts` uses `requireAuthApi()`. MRMS MESH swaths = Phase 2 (needs GDAL worker, not Vercel). Docs: `docs/canvass-weather-overlay-*.md`. Prod enable: human deploy checklist in `docs/canvass-weather-overlay-phase2-verification.md` (not counsel sign-off).

## Sisu Phase 1: one ranking, Team / Region / National, board doors, heats (2026-12-15, Nathan)

- **ONE ranking function** `rankReps` (`lib/reporting/rankings.ts`): (company, viewer, scope, period, metric) → ranked rows. Callers: `POST /api/sisu/leaderboard` (web + iPhone; the first seven entry keys are unchanged), `/api/dashboard/team-stats` and the dashboard page's Team scoreboard (`teamScoreboard`, the card itself unchanged), and heats (`lib/sisu-heats.ts`, same period rows). Nobody counts doors / sets / sits / sales on their own.
- **Who sees the dashboard Team scoreboard is unchanged** (`canSeeTeamScoreboard`: owners/admins, sales and regional managers, anyone with a `team_id`). team-stats honours `?scope=` only for those people or, with Sisu (incentives) on, for anyone; everyone else gets their default scope.
- **Scope = the manager chain** (`lib/dashboard-member-scope.ts`, `resolveScopeMembers`; the old `team_id` / `region_id` resolver is deleted). National = every person in THIS company (never across companies). Team = a manager plus everyone under them; a rep's team is their manager's team; a person who manages anyone sees their own team. Region = the nearest `regional_manager` / `regional_setter_manager` at or above, plus everyone under them; none above = the top of the chain stands in (`scopeFallback`). Every person may pick any scope (`?scope=team|region|national`); default: owners/admins national, regional managers region, everyone else team.
- **Boards show names, ranks and COUNTS only** (doors, contacts, appointments set, appointments sat, sales). No revenue on any board. Ties share a rank (1, 1, 3). Setters board: canvassers, setters, setter managers, regional setter managers, inside sales / call center (role or custom-role name). Closers board: closers, sales reps, sales and regional managers. Owners, admins, operations, subs, field techs are not on the Sisu boards (the dashboard scoreboard lists everyone, non-setters with closers).
- **Motion data**: each row carries `previous_rank`, `rank_change` (previous − now; up is positive) and `primary_metric_previous`, against the start of the period's last local day (today while it runs; `movementWindow` 'today' / 'last_day'; a one-day period has none). Top Movers reads these (the browser localStorage history is deleted). The Sisu Rankings list slides with them: with no remembered order for that board (`<user>:sisu:<role tab>:<period>_<scope>:order` in localStorage) the rows glide from the order of `previous_rank` (`previousRankOrder`, rows with no previous rank do not slide); what the person last saw wins over it, so a rank change is not replayed on every visit. Counts and bars on the rows count from the last look per board (`sisu:lb:…` keys). `primary_metric_previous` is not used for counting (a count starts only from a remembered value).
- **Board doors** (`countBoardDoors` / `loadBoardDoors` in `lib/door-counts.ts`): a knock counts only on a pin with coordinates; CSV imports and phone contacts never count; a return visit counts unless the same rep has a COUNTED knock on the same pin in the previous `orgs.settings.sisu.doorRepeatMinutes` minutes (default `DOOR_REPEAT_MINUTES_DEFAULT` = 60; 10:00 + 10:20 = 1 door, 10:00 + 13:00 = 2). A contact on the return tap keeps the visit a contact. `fetchPeriodMetricRows` reads doors this way, so the dashboard, Sisu, heats, badges, training stats, Sisu accountability and the goals scorecard all agree. Reads go back a full day before a window so a chain of visits is judged from its first knock. **Reports** (`rpt_canvass_doors`) keep the old per-knock count until migration `202612150020_rpt_canvass_doors_board_rule.sql` (written, NOT applied) makes the view the SQL twin (KR-94).
- **Clocks**: screens place a knock by its knock time (`created_at`, which the canvass route keeps as it always did — no new cap, so setter-ramp pay weeks don't move). Contests (heats) place it by the server's receipt time `canvass_knocks.received_at` (migration `202612150010`, NOT applied; until then contests fall back to `created_at`; rows from before the column stay NULL and use `created_at`).
- **Sits** = `rpt_sits` (a recorded outcome the company counts as a sit). **Sales** = `rpt_sales` (signed agreement; a cancelled job voids its agreement, so the sale comes off, in past periods too). A job with no project and no accepted proposal voids nothing on cancel, so its sale stays counted; a heat already settled keeps its qualification when a sale is later cancelled (Phase 2 flag, KR-97). Sale credit is the deal's closer / setter, locked at signing (`lib/deal-sale-credit.ts`; only a super admin changes it after, logged) — already stable, nothing added.
- **Time zone**: every Sisu window is the company's (`orgs.timezone`); the Sisu `America/New_York` literals are gone. Badge counters are `lib/sisu-badge-counts.ts` (replaces `sisu-weekly-doors.ts` / `sisu-monthly-closed-sales.ts`).
- **Heats** (`spiff_programs`): ONE input validator `cleanHeatInput` (`lib/sisu-heat-input.ts`) for create and edit: metrics `doors_knocked`, `inspections_set`, `inspections_sat`, `closed_sales` only (revenue / close rate / upgrades no longer offered or computed; no heat existed on 2026-12-15); admin dates are calendar days in the company zone (start = local midnight, end = last instant of the local day; the edit form gets `starts_on` / `ends_on`); threshold, status and roles are checked; only owners / admins (`isOrgSuperuserRoleSlug` or `isSuperAdmin`; NOT `PAYROLL_ADMIN_ROLES`, which includes operations) may put money on a heat (cash or gift card or any amount; an edit is judged on the heat it leaves), others make recognition heats (the form hides money for them). Progress = the board's counts over the heat window with receipt-time doors. A qualified CASH heat stores its amount on the achievement as a win pending payroll approval; nothing else stores or shows an amount; screens say "won", never "earned". **End-of-heat settle** runs hourly inside `/api/cron/sync-setter-ramp` (no new cron), AFTER the pay gates and in its own try/catch (a failed enrollment read or company list never stops it; without the company list it settles the companies that have an ended heat, inside the deployment fence). Progress writes only `current_value`; `qualified` / `qualified_at` change only through the conditional flip, and the message is sent only when that flip changed a row. ended active heats get final counts for every eligible active person, qualification, then `completed` (conditional, so it runs once). Cash wins → payroll lines is Phase 2 (not built). Rep display: `formatReward` says "Gift card · $50" for a gift card (web and the iPhone payload's `reward_label`), never counted as dollars won.
