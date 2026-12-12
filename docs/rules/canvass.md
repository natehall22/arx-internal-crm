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

**Sisu → Training (2026-12-12, Nathan; no bonuses).** New-rep training progress from the training site lives in `rep_training_progress` (migration `202612120010`, NOT applied; RLS on, no policies). ONE writer: `saveOwnTrainingProgress` (`lib/training-progress-db.ts`) behind `PUT /api/me/training-progress` — caller's own row only, strict body (8 KB cap, unknown keys ignored), compare-and-write on `baseUpdatedAt` (null base = INSERT … ON CONFLICT DO NOTHING; else one UPDATE matching the base's millisecond; 0 rows → 409 `stale`). `updatedAt` has ONE format (`toApiTimestamp`, ms ISO `Z`). Sisu shows the rep's own card and a Trainees list with ITS OWN scope (not the leaderboard's): field roles self only (`resolveIsFieldRole`, first); admin / owner / operations or `isOwnerProfile` → whole company; people with reports (`manager_user_id`, one read + `collectDescendants` in `lib/manager-hierarchy.ts`) → their reports + self; everyone else self only; "Graduated" = all 10 days + ≥1 sale (`loadUserSaleSignedAts`, same as `/api/me/training-stats`). Before the migration: GET empty, PUT 503, Sisu hides the section (`loadSisuTrainingView` never throws).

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
