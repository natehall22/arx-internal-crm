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
  the roof measure page, which is off limits). `lib/google-maps-client.ts` is the one loader for new map screens; move the other copies onto it when touched. It also loads the `places` library for address boxes (`loadPlacesLibrary`, used by `components/AddressAutocomplete.tsx`). The loader's script is `libraries=drawing,geometry,places&v=3.64` (what roof measure and the territories editor expect): the Measure yard tool now loads Maps at v=3.64, no longer `weekly`.
- **House outline (2026-12-02, Precision Maintenance soft wash).** Shape type `house` + `stories` (1 / 1.5 / 2 / 3), for wall sq ft (= perimeter x stories x `storyHeightFt` x `wallCalibration`, no window deduction) and eaves ft (= whole perimeter, gables not excluded), all "est.". Company numbers `storyHeightFt` (9.5) / `wallCalibration` (1.0) live in `AREA_MEASURE_DEFAULTS` + `orgs.settings.areaMeasure` (owners, `saveAreaMeasureSettings`). Stored in the existing jsonb (`shapes[].stories/perimeterFeet`, `totals.house` only when a house exists); NO migration. A house is NOT lawn/bed/cut-out: `cookieCutter` ignores it, so it does not take the house off the lawn (draw a Cut-out for that). Quote read: `GET /api/area-measure` -> `latestHouse` (a property's NEWEST row decides; a newer row without a house = none) / `latestHouses` (one per property). The lawn_landscape price book gained the `lf` unit (profile v14). **ROLLBACK HAZARD:** code from before this change refuses a `house` shape (unknown type) when a saved measurement containing one is re-opened (Re-measure) and shows no house line; saved rows are untouched. Roll back only after accepting that, or after re-saving such measurements without the house.


- **Not built:** adding / removing a point on a finished shape (drag only), per-lawn cut-out overlap, a Measure yard entry in the main menu (it opens from the customer or lead).

## Measure gutters — runs, corners, downspouts (2026-12-24)
- Screen `/tools/gutter-measure` behind the company switch `gutterMeasure` (off by default for everyone). It uses the Measure yard map engine (`components/area-measure/map-engine.ts`), table (`area_measurements`) and access rules (`resolveAreaMeasureTarget`). No roof measuring code, and it never starts from roof eaves.
- A gutter row is one with `totals->gutter`; its yard columns stay 0. Every reader picks a kind inside the query (`loadAreaMeasurements(..., kind)`, default yard), so a gutter save never replaces the latest yard measurement or the other way round.
- The server measures each run from its points (whole feet; total = sum of rounded runs; no waste). A typed run is marked typed. Corner = bend of 45 degrees or more; a corrected count is kept beside the counted one. Downspouts start at feet / spacing rounded up (company setting, default 35); a changed number stays.
- The house never moves under the thumb: the drawing panel is one height from the first tap to Done, and when the panel does change height the map keeps the ground where it was (`keepGround`). Tapping the first point closes the loop and finishes the run.
- **Shared map (yard + gutters, `map-engine.ts`):** idle, a tap is Google's map `click` (so lines, labels and shapes are selected however Google draws them); while drawing it is the DOM `click` placed by the map's projection (Google silently drops a tap within about 300 ms of another), and a tap on the first point closes the loop by pixel distance, not by a marker click; presses on handles, labels and controls (never lines), pans, pinches and a press that stops a gliding map are not taps; the same spot within 500 ms counts once. A geocode that is a partial match or not street level shows "Couldn't find that exact address. Move the map to the house.", and the saved point is then a drawn point or nothing, never the guess or the map centre.
- The screen opens ready to draw and a tap starts the next run. While drawing, a phone shows only the map, the feet and one row (Undo, Add point, Done); a mouse gets no target and no "Add point".
- A lead's map pin is used only when the deal's address is the lead's (`lib/address-key.ts`); otherwise the deal's own address is looked up (yard and gutters).
- Company settings `orgs.settings.gutterMeasure` (price book item, spacing), owners only. Corners and downspouts are included in the per-foot price: they are never charges.
- Put on quote: only THIS deal's rows (they always win), or its lead's rows with no deal id measured at the same address. Field roles (`resolveSalesDocAccessBarred`) are not offered it and the route answers 403. Always asks "Gutters only" or "With the roof", and names the draft it would update (number and total) or says "New quote". "Gutters only" updates only a draft whose lines are all gutters. One line with the company's by-the-foot item, drafts only; two gutter lines = say so and change neither. No item chosen = say so, never a $0 line.
- Crew view (`lib/gutter-crew.ts`): only when gutters were sold (the gutter item on the accepted quote, or a signed change order that says gutter). No money; warns when sold feet differ from measured feet. Change orders are free text, so `gutterScope` reads plain wording only (feet numbers add or subtract; a removal hides the block; an addition with no number gives no warning).
- This screen is the source of gutter feet for quotes (KR-141).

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
  **Loading rules (2026-12-31):** every deal and measurement is wanted until a tile covers it (no recent window); a lead
  that is not a deal counts for `LEAD_WINDOW_DAYS` (14) from the day it was made (the old lead backlog is not loaded).
  Deals and measurements outrank any number of leads, across all counties, and raise a waiting tile's priority.
  County indexes are fetched by the worker only (USGS refuses the Vercel route), one at a time (Retry-After honoured,
  start rotates hourly), and handed to the route, which checks them (`saveIndex`: known county, boxes inside it, links
  under its own USGS folder, never empty or far smaller than the saved copy) and keeps them in the bucket under
  `_index/` (30 days; points with no tile are remembered there). The planner reads those copies only.
  A tile with a bad box is skipped (over 20% of them refuses the list). A genuinely smaller index is refused by the 80%
  rule: delete the saved `_index/<workunit>.json.gz` to clear it.
  The run ends red when an address could not be planned (county names only: logs are public). A failed tile waits
  30 minutes, after 3 tries gets one a day, and a 404 is never asked again. Tile downloads: 4 ranges x 2 tiles.
  The measure badge says "laser data not loaded yet" only when a tile exists for the address and is not loaded.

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
  v1 / v2 / straightening: see "Roof measure: Add dormer + lidar v2".


## Website Instant Estimate — accuracy rules (2026-11)

`lib/public-roof-estimate.ts` (`measurePublicRoofEstimate`). Version string `INSTANT_ESTIMATE_VERSION` — bump it whenever measure/pricing logic changes so accuracy checks compare like with like.

- **Measure:** in-house lidar FIRST via `lib/lidar/measure-near.ts` (the ONE lidar entry point, shared with `/api/ai/detect-roof`), 15 s cap, then Google Solar. Main building only; detached garages/shops are flagged (`nearbyStructures`, sheds ignored) and never added to squares. Lidar is skipped if it found something < 0.6× Google's footprint for the same building (`lidar_solar_mismatch`).

- **Price:** live pricebook — the org's active roofing type named **"Asphalt Shingles"** (`lib/public-estimate-rate.ts`, 10-min cache). **Editing that row changes website prices within ~10 minutes; renaming/deactivating it silently freezes the estimate at $451.20** (a warning is logged). Env `PUBLIC_ESTIMATE_PRICE_PER_SQUARE` overrides. The rate is locked into the preview snapshot. ONE rate for every path — uncertainty widens the range (`getPublicEstimateBand`: lidar −6/+8%, Solar −8/+12%, unreliable −10/+25%); never re-introduce padded fallback $/sq.

- **Waste:** priced on SOLD waste (what reps sell: 11/16/22% by sections, or by lidar hip+valley LF), not crew usage (~10%). Do not reuse `calculateRoofWaste` here — that is the materials-ORDER model.

- **Pitch:** `lib/public-estimate-pitch.ts` keeps real low/flat readings (the measure tool's `pitchRiseFromDegrees` rounds < ~2.4° to 0 and callers default 0 → 6/12). Known divergence; fold into one helper when the measure tool's pitch code is next touched.

- **Accuracy loop:** nightly cron `/api/cron/instant-estimate-accuracy` scores the estimate against carrier/manual/lidar-reviewed measurements into `instant_estimate_checks`; Reports → "Instant estimate accuracy". `instant_estimate_calibration` auto-scales squares per measure source once ≥ 8 trusted checks (clamped 0.85–1.15; lidar_reviewed never grades a lidar estimate). Kill switches: `INSTANT_ESTIMATE_CALIBRATION=false`, `INSTANT_ESTIMATE_ACCURACY_CRON=false`. Details: `docs/measure-tool/instant-estimate-accuracy.md`.

- **Deploy order:** apply migrations `202611030010` and `202611030020` BEFORE the code (the preview store falls back without 0020, but the cron/report need 0010), then trigger the cron once.

## Exterior (siding) measure scans — PR0 safety (2026-12-01)
- **No office step (Nathan, 2026-12-01).** A scan (`lib/lidar-measure-ingest.ts`) into a draft report with untouched walls writes straight in. If it would replace something a person finalized or typed (report `reviewed`/`final`, a wall hand-edited after its last scan, numbers typed before scans were tracked, or a new wall in a finalized report) the upload answers 409 `{code:'needs_confirm', affected:[wall names]}` and writes NOTHING; the PHONE asks the rep "Replace with the new scan?". **Replace** re-sends `confirmReplace: true` + `confirmedWalls` (the list it was shown; a different current set asks again). Walls are written first (each compare-and-set), THEN the report goes back to draft with one who/when line (company time zone, walls actually replaced; notes trimmed from the front) via a version-checked update; **Keep old** re-sends `keepOld: true` (writes only the unaffected walls). New builds always send a key (`confirmReplace: false` = ask); a request with neither key is an old build and is treated as Keep old (200, `keptOld`). Two scans cannot half-apply (the loser gets 409 "Scan again"); a retry of Replace updates the same rows (phone wall ids / names) — no duplicates. There is no pending column, banner or Accept/Ignore route.
- Matching: stable `client_face_id` first, then a name only when it is unique on both sides; otherwise a numbered new wall ("Front 2"). The web save (`saveExteriorMeasure`) deletes only `deleted_elevation_ids` and checks `expected_report_updated_at` (409 on a newer scan/save). Siding scans with no opportunity are refused (`/api/measurements`, and the phone's Save sheet).
- Migration `202612010170` (additive: `client_face_id`, `lidar_ingested_at`, `hand_edited_at`) is not a hard deploy step: without it any wall that already has numbers simply asks first.

## Siding scan data loss + wall builder (2026-12-21)
- **The MEASURE LOCK was not touched.** No formula, threshold or measuring code changed (`lib/exterior-measure.ts`, `lib/lidar/*`, roof measure all unchanged). This only stops scan data being dropped and adds manual editing.
- **Phone upload now sends** per wall: `client_face_id`, gable base/height (only when the rep typed one), each opening (type, size), `source` (`lidar` / `scan`). Fields a build does not send NEVER clear stored values: gables of 0 and an empty/missing openings list mean "not sent" (`ZERO_MEANS_UNKNOWN_KEYS`, `replaceOpenings` returns early on empty). Gables are cleared on the web only. `scan_source` / `scan_confidence` are optional columns (migration `202612210030`, NOT applied; the write drops them when missing).
- **"Front" = the street side.** Phone: "Street is on the" picker in the siding review renames walls (`WallFace.relabel`; default north = Front as before). Web: "Faces the street" on a wall swaps its name with the current Front.
- **Wall builder (web)** `components/measure/WallBuilder.tsx` + `lib/siding-walls.ts`: one card per wall on the siding measure screen, editing the SAME `sides` state the screen already saves (same save path, replace/keep-old safety, version checks). Areas come only from `calculateElevationMeasure` / `calculateExteriorMeasureTotals`. Stories 1/1.5/2/3 fill height = stories x company `storyHeightFt` (Measure yard setting, default 9.5). Typed opening area = one "Typed total" opening (count x area/count x 1 ft). Source badge: Lidar / Scan / Typed (a later hand edit always reads Typed).
- **Reference capture (accuracy testing only).** When a supplier order for the job goes out (`executeSupplierOrderSend` -> `recordOrderReference`), `lib/siding-order-reference.ts` writes ONE line into the job report's notes: `[Order reference] Measured X sq · Ordered Y sq · PO .. · date` (measured = the existing formula incl. waste; ordered = the siding lines of the PO quantified in squares; trade `siding`). No migration. Shown on the measure screen header; the notes box hides it and a web save keeps it. Assumes siding PO lines read like "32 sq"; if the siding order is shaped differently the line is simply not written.
- Review fixes (2026-12-21): the phone sends `clear_gable` (0 then means remove); the street side must be picked before a siding save and only renames walls the app named; the Replace prompt shows each wall's facing; the reference counts only siding product lines in squares (never `sq ft`, housewrap, soffit, trim), adds one entry per PO (`POs A=35, B=20`), and is version-checked; print pages hide the line; renaming a wall does not mark its numbers hand-edited.
- Follow-ups (2026-12-21): a rename alone sets `renamed_at` (same unapplied migration), which keeps the badge but makes a name-matched scan ask again; the phone's "No gable" toggle is always shown and typing a gable turns it off; product filters are whole words; siding lines that did not count are logged; a cancelled PO leaves the per-PO total.
- Not done: show the line on the job page card (only on the measure screen); iOS has no gable detection (typed only).

## Roof measure: Add dormer + lidar v2 (2026-12)
- **Add dormer** (manual tool, not tied to lidar v2, additive): `lib/roof-dormer.ts`. The rep draws the main face straight across; the dormer faces are separate sections (`dormer_id`, `dormer_kind`, `parent_facet_id`). The footprint is cut out of EVERY face it overlaps (`cut_regions` = the shaded holes, net `flat_area_sqft`/`area_sqft`, `gross_flat_area_sqft` = the drawn outline) and meeting lines are generated per host face (gable back edges = valley, cheeks = step flashing, front/shed back = wall flashing). Dormer eave/rake edges stay in the classifier counts (drip edge, starter); edges on the host outline, under another dormer or at the up-slope end are dropped. `roof_facets` rows keep the gross ring + net area (no reader of those rows exists). **Known Redundancy:** two ways to hold a hole in a face: `cut_regions` here and the zero-width keyhole ring `bridgeHoles` in `lib/lidar/roof-planes-v2.ts` (lidar v2 enclosed dormers). Collapse onto `cut_regions` (net area + holes) when v2 leaves the flag; the squaring helpers (`axisKind`, `dpKeepIndices`) already live once in `lib/lidar/ring-geometry.ts`, but the two squaring algorithms (lidar chains vs Solar rings) are still separate.

- **Lidar v2 is ON for every company's measure tool (owner decision 2026-12-02).** ONE rule `resolveLidarVersion` (`lib/roof-measure-lidar-version.ts`), called once per Load roof in `/api/ai/detect-roof`: env `ROOF_MEASURE_LIDAR_V2=false|off|no|disabled|0` = emergency kill switch (everyone v1; unset = on) → company `orgs.settings.roofMeasure.lidarV2 === false` = that company back on v1 (nothing saved = v2; a failed settings read = v1; written ONLY at path ['roofMeasure'] by `/api/admin/roof-measure`, super admins, same-site writes only; card "Load roof version (owners)" below the outline section of the measure page, rendered/fetched only for a super admin via the layout's `RoofMeasureOwnerProvider`; `mergeOrgSettings` refuses it top-level) → body `lidarVersion: 'v1'` = the rep tapped "Not right? Use old Load roof" (shown under the Load roof button after a v2 lidar load, any user, that one load only). `measureRoofFromLidar` / `measureLidarRoofNear` are v1 unless `v2: true` is passed — no env default inside lib/lidar. **The Instant Estimate stays on v1** (`v2: false`, never straightens; `INSTANT_ESTIMATE_VERSION` unchanged; test-locked in `roof-measure-lidar-version.test.ts`). Manual draw, the 2D classifier, `slopedAreaSqft`, waste untouched. Per-user override not built (not needed: the one-tap old load covers it). "Use old Load roof" REPLACES the map (asks "Replace the sections on the map? Your changes will be lost." when there is anything, then `clearMapSections`, then a v1 load — never appended). **Rollout note:** v2 holds flat / low-slope planes (under 1.5/12) as drafts that are NOT in squares until the rep adds them (v1 counted them as sections), and puts pitch hints on weak faces instead of auto-applying.
- **Outline straightening — its own switch, env `ROOF_MEASURE_STRAIGHTEN_OUTLINES=true`, default OFF until its real-roof eval wins** (v2 loads only). Inside v2's shared outlines (`sharedOutlinesDetailed`, `lib/lidar/roof-planes-v2.ts`): each axis eave/rake edge (≥ 3 m) is moved to the outermost lidar point of each boundary cell + the expected last-return gap (`edgeGapM`, ln2 / (density × 0.5 m), ≤ 0.25 m), never past the cell side, at most 0.35 m from the trace; corners at line intersections; junctions closer than 0.15 m merge. Section area = its outline area (removes the edge-cell over-read; a plane that falls back to the cell staircase keeps its cell area). Ridge / hip / valley / step lengths = the final shared boundary chains (fold chains lie on the plane-plane intersection line). Any crossing → the plain v2 build, then the grid build (never worse than v2). Diagonal exterior edges keep the cell trace (fitting them made bow-ties at hip corners). Also gates the Solar-mask outline squaring (`regularizeSolarFacetOutlines`), which was never in the lidar eval. Logged as `lidar_draft.straightened`. Offline `npm run lidar:eval` (off-grid tier, n=5): page squares mean error 3.6% (v2) → 1.7% (v2s), within 2% 0/5 → 4/5, cap 4.0% → 0.8%. Known gap: the off-grid hip still falls back to plain v2 area (+3.8%; corner nodes off the eave lines).
- **"Addition not in lidar" (advisory, measure tool only) = the existing missing-section rule, no new threshold.** `solarCoverageNote` / `solarCoverageShortfall` (`lib/roof-measure-solar-overlap.ts`, drawn < 0.88 × Google's footprint for the building) runs in `updateMeasurements` as sections change; when the sections came from lidar (`geometry_source 'lidar_plane'`) it counts the flat planes still waiting as drafts and reads "Part of this house may be newer than our 2016–17 survey — check and draw it." (amber, under Load roof; clears once the addition is drawn). The detect-roof route only LOGS the same rule against the raw lidar footprint in `lidar_draft.addition_check`. Never adds area. **Known Redundancy:** the Instant Estimate keeps its own addition rule (Google > 1.15 × lidar and > 150 sq ft, newer imagery → scales squares; `public-roof-estimate.ts`) because the estimate is frozen on v1; fold onto `solarCoverageShortfall` with the next `INSTANT_ESTIMATE_VERSION` bump.

## Measure tool calibration memory (moved from Active Initiatives, 2026-12-03)
- **Measure tool calibration memory** — post-install ground truth for AI tuning only (not CRM UI). Nathan tells the assistant a job's tool output vs. actual order/reorder outcome; the assistant appends a row to `data/measure-tool-memory/installs.csv` (primary — measured/ordered/actual/delta) and, only when non-obvious, a short note in `docs/measure-tool/lessons-learned.md`. Never fabricate a number the user didn't give. `@`-mention both when tuning waste, hip LF, or cap ordering in `app/tools/roof-measure/`.

## Roof "second look": advice only (2026-12-24)
- `lib/roof-second-look.ts` + `components/roof-measure/SecondLook.tsx`, staff only. Nothing here changes squares, what is saved (`lib/__tests__/roof-second-look-save-payload.test.tsx`: byte-for-byte) or a quote, and nothing blocks.
- Quote builder (roofing, squares pricing): sold (waste % or biggest by-the-square line, caps and add-ons out) **over 30%** more than measured asks "Did you miss part of the roof?". 30 not 25: at 25 the saved quotes gave two false alarms and no extra real case (few cases). Silent with no measurement, and above 20x (a typing slip).
- **No laser-scan number beside the drawn total** (replayed and dropped: the v2 scan read 19.2 on a roof drawn 16.67 that the carrier puts at 16.61).
- Notes: one is open (ranked in `NOTE_RANK`), the rest behind "N more". The ridge warning always stays open (639 Spring St: 33 ft read, 83 actual) and is said only in the notes card. "Sections look similar" is never the open note (it is on most saves; a plain gable triggers it) and all pairs are one note. Plainer words are display only.
- A newer measurement on a quote is already offered by the builder (`loadQuoteMeasurements`): do not add a second version.
- `globals.css` forces dark ink on inputs and selects: form controls on this dark tool are `bg-white text-ink`.
