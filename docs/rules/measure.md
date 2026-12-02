# Measuring: roof (lidar, instant estimate) and yard

> Read this when you touch: `app/tools/roof-measure/`, `lib/lidar/`, `lib/roof-measure*`, `app/api/ai/detect-roof`, `lib/public-roof-estimate.ts`, `lib/public-estimate-*.ts`, `app/tools/area-measure/`, `lib/area-measure*.ts`, `components/area-measure/`.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Measure yard — lawn & landscape area measuring (2026-11-12)

Switch `areaMeasure` (`ORG_FEATURE_DEFS`, **default OFF**; lawn_landscape profile ON, profile version 4; ARX unchanged). Migration
`202611230040_area_measurements.sql` (NOT applied; apply before the code). A **separate tool**: `/tools/area-measure`, `components/area-measure/*`, Server re-measures every shape from its points (`polygonAreaSqft`/`pathLengthFeet` in `lib/area-measure.ts`, a port of Google computeArea/computeLength) and refuses a browser value >2% off or a self-crossing outline. Deleting a lead/deal/property never trips the owner CHECK (BEFORE DELETE triggers clear the id or delete a row with no other parent); a customer with measurements cannot be deleted (RESTRICT). A customer's list also includes rows saved on its leads and deals (`loadAreaMeasurements`). DB test: `supabase/tests/run-area-measurements.sh`.
`lib/area-measure.ts` (pure rules), `lib/area-measure-db.ts` (access + the ONE writer), `/api/area-measure` (+ `/settings`).

- **Roof measuring lock (owner; updated 2026-12-02 — was "the roof measuring tool does not change").** `app/tools/roof-measure/`, `lib/lidar/*`, `lib/roof-measure*`, detect-roof and the instant
  estimate may change only after a side-by-side test against carrier measurements shows a clear win, behind a setting with the old path one tap away; manual measuring must stay accurate. This yard tool still never imports them. `lib/__tests__/area-measure-roof-isolation.test.ts` fails on an import from those paths and (on branch
  `feat/area-measure`) on any diff that touches them. `roof_measurements` is roof-specific (squares, ridges, pitch ...) so it is NOT reused: new table `area_measurements`.

- **Shapes** lawn / bed / cut-out / line, each with an optional name, drawn by tapping points on the satellite map (undo last point, Done, drag the round handles to
  adjust). Areas come from Google `computeArea` / `computeLength` in the browser (`lib/google-maps-client.ts`); the server bounds them and **recomputes every total**
  with `computeTotals` — request totals are ignored. **Cut-outs work like a cookie cutter (Nathan, 2026-11-16):** only the part of a cut-out that overlaps the lawn shapes (or the beds, when it "takes from" beds) comes out; overlapping lawns / beds / cut-outs are unioned first (`polygon-clipping` on a local flat plane, rings measured with the same spherical formula; `cookieCutter` in `lib/area-measure.ts` feeds both the totals and the map's hole fill). Older saved rows keep their stored totals; re-opening one recomputes live and stores the new totals only on the next save. A self-crossing outline is shown in red and never forces a redraw (undo / drag points); save is refused by name until fixed.

- **Bed materials ("est." everywhere):** mulch cu yd = sq ft x depth / 12 / 27; pine straw = whole bales, rounded up. Company numbers `orgs.settings.areaMeasure`
  {mulchDepthIn, strawSqftPerBale}, owners only, ONE writer `saveAreaMeasureSettings` (mergeOrgSettings path ['areaMeasure']; the generic settings save strips it).
  Defaults (3 in, 50 sq ft per bale) live ONLY in `AREA_MEASURE_DEFAULTS`. The numbers used are saved with each measurement.

- **History:** every save is a NEW row; the app never updates or deletes them. Newest per property = current; "Re-measure" opens the newest to adjust, "Start from scratch" blank.
  Card on the Customer File overview (`YardMeasureCard`, via `CustomerExtras.areaMeasure`) and on the Prospect File lead page (`LeadYardMeasure`).

- **Access:** same as the record it hangs off (`resolveCustomerAccess`, `canOpenDeal`, lead owner / company-wide); field roles (setters, canvassers, inside sales,
  pricing-barred) may look but never save. A reference from another company is 404.

- **Pricing hook (not built, on purpose):** a price-book "size option" (feat/price-sheet) would read `lawn_sqft` / `bed_sqft` / `line_feet` of the newest row
  (`GET /api/area-measure?property_id=` → `latest`). Nothing here depends on that branch.

- **Known Redundancy (KR-60):** the app has NO shared Google Maps loader — four screens inject their own `<script>` (`LocationMap`, `CanvassTerritoriesEditor`, the canvass map,
  the roof measure page, which is off limits). `lib/google-maps-client.ts` is the one loader for new map screens; move the other copies onto it when touched.

- **Not built:** adding / removing a point on a finished shape (drag only), per-lawn cut-out overlap, a Measure yard entry in the main menu (it opens from the customer or lead).

## In-house roof measure from USGS lidar (2026-09-26)

Nathan's goal: measure complex roofs ourselves — **no paid EagleView/Hover reports.** "Load roof"
(`/api/ai/detect-roof`, solar mode) now tries lidar first and falls back to the Google Solar path.

- **Data:** free USGS 3DEP lidar, NC Phase 4 (2016–17, QL1). Registry in `lib/lidar/sources.ts`.
  USGS serves ~110 MB LAZ tiles at ~300 KB/s, so `npm run lidar:ingest -- plan|run|status` (runs on
  any machine with the service key in `.env.local`; no paid compute) extracts building points once into
  the private `lidar-buildings` bucket (`lib/lidar/tile-store.ts`, ~2–3 MB/tile) and tracks tiles in
  `lidar_tiles`. `plan` queues only tiles holding our opportunities/measurements/leads — re-run it as
  new territory comes in. Coordinates stay in NC State Plane ftUS (EPSG:6543).
  **The queue drains itself hourly on GitHub Actions** (`.github/workflows/lidar-ingest.yml`, free on a
  public repo). The runner never holds the service key: it claims/completes through
  `/api/cron/lidar-ingest` (CRON_SECRET) and uploads to a one-time signed URL. Needs repo variable
  `LIDAR_INGEST_URL`. Queue logic lives once in `lib/lidar/ingest-queue.ts` for both workers.

- **Geometry:** `lib/lidar/roof-planes.ts` — RANSAC planes over 7 fixed seeds, medoid run (one run's
  lines swing ±20% with the random samples); 0.5 m label grid in the house's own frame; lines typed in
  3D (ridge/hip/valley/step) + eaves and sloped rakes. `lib/lidar/image-register.ts` shifts outlines
  onto the satellite photo (imagery drifts 0.5–3.6 m from survey truth); shapes/lengths unchanged.

- **Page:** sections load as normal drafts (`geometry_source: 'lidar_plane'`, measured downslope
  `drain_azimuth_source: 'dsm'`). Their lines come from lidar (`lidar_edges`, saved in raw_data) only
  while every section is an unedited lidar plane; an edit hands the geometry back to the 2D classifier.

- **Accuracy vs carrier reports** (`npm run lidar:eval`, 9 roofs): squares ~5%, ridge+hip ~17%, ridge ~14%.

- **Limits:** anything built after the 2016–17 survey is missing (the "section may be missing" note
  helps); tiles not yet ingested fall back to Solar silently. Kill switch: `ROOF_MEASURE_LIDAR=false`.

## Website Instant Estimate — accuracy rules (2026-11)

`lib/public-roof-estimate.ts` (`measurePublicRoofEstimate`). Version string `INSTANT_ESTIMATE_VERSION` — bump it whenever measure/pricing logic changes so accuracy checks compare like with like.

- **Measure:** in-house lidar FIRST via `lib/lidar/measure-near.ts` (the ONE lidar entry point, shared with `/api/ai/detect-roof`), 15 s cap, then Google Solar. Main building only; detached garages/shops are flagged (`nearbyStructures`, sheds ignored) and never added to squares. Lidar is skipped if it found something < 0.6× Google's footprint for the same building (`lidar_solar_mismatch`).

- **Price:** live pricebook — the org's active roofing type named **"Asphalt Shingles"** (`lib/public-estimate-rate.ts`, 10-min cache). **Editing that row changes website prices within ~10 minutes; renaming/deactivating it silently freezes the estimate at $451.20** (a warning is logged). Env `PUBLIC_ESTIMATE_PRICE_PER_SQUARE` overrides. The rate is locked into the preview snapshot. ONE rate for every path — uncertainty widens the range (`getPublicEstimateBand`: lidar −6/+8%, Solar −8/+12%, unreliable −10/+25%); never re-introduce padded fallback $/sq.

- **Waste:** priced on SOLD waste (what reps sell: 11/16/22% by sections, or by lidar hip+valley LF), not crew usage (~10%). Do not reuse `calculateRoofWaste` here — that is the materials-ORDER model.

- **Pitch:** `lib/public-estimate-pitch.ts` keeps real low/flat readings (the measure tool's `pitchRiseFromDegrees` rounds < ~2.4° to 0 and callers default 0 → 6/12). Known divergence; fold into one helper when the measure tool's pitch code is next touched.

- **Accuracy loop:** nightly cron `/api/cron/instant-estimate-accuracy` scores the estimate against carrier/manual/lidar-reviewed measurements into `instant_estimate_checks`; Reports → "Instant estimate accuracy". `instant_estimate_calibration` auto-scales squares per measure source once ≥ 8 trusted checks (clamped 0.85–1.15; lidar_reviewed never grades a lidar estimate). Kill switches: `INSTANT_ESTIMATE_CALIBRATION=false`, `INSTANT_ESTIMATE_ACCURACY_CRON=false`. Details: `docs/measure-tool/instant-estimate-accuracy.md`.

- **Deploy order:** apply migrations `202611030010` and `202611030020` BEFORE the code (the preview store falls back without 0020, but the cron/report need 0010), then trigger the cron once.
