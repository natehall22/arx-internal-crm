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

## Sisu 444 Program

Incentive program for setters:

- **Week 1:** 400 doors knocked + 4 inspections set = Week 1 bonus

- **Week 2:** Same thresholds again in the same pay period = Week 2 bonus

- Bonus amount configurable per org (`program_444_week_bonus_label` on orgs table)

- Pays within the work week covering the activity

- DB table: `program_444_enrollments` with `week1_qualified_at` / `week2_qualified_at`

- Live door/inspection counts tracked; auto-qualifies on page view

## Canvassing App Details

- Google Maps with pin clustering; reps drop pins on houses

- Dispositions: `not_home`, `bad_roof`, `renter`, `go_back`, `hot_lead`, `not_interested`

- Offline-first: Zustand + IndexedDB queue syncs when connectivity returns

- Rep geo-tagging: captures rep's physical GPS at knock time (`rep_lat/lng/accuracy/captured_at`) — separate from pin lat/lng (property address)

- Territory assignment and visibility controls per role

- Canvass attribution: `owner_user_id` > `pin_attributed_user_id` for pins transferred on/after
  `CANVASS_OWNERSHIP_TRANSFER_EFFECTIVE_FROM` (see Key Rules); frozen pin owner before that
