/**
 * OpenAI satellite photo trace (`detectionMode: 'vision'` → `/api/ai/detect-roof`).
 * Off by default — vision traces are misaligned vs the live map; enable only for internal experiments.
 */
export const ROOF_MEASURE_VISION_TRACE_ENABLED = false

/**
 * "Load roof" tries in-house lidar planes (lib/lidar/) before the Google Solar mask.
 * On by default; set ROOF_MEASURE_LIDAR=false (server env) to switch it off without a deploy.
 */
export const ROOF_MEASURE_LIDAR_ENABLED = process.env.ROOF_MEASURE_LIDAR !== 'false'

/**
 * Plane-intersection ridge/hip/valley LF (2.5D). Default off until Greenway calibration beats 2D in production.
 * Ops may set NEXT_PUBLIC_USE_PLANE_INTERSECTION_LF=true for staged testing only.
 */
export const USE_PLANE_INTERSECTION_LF =
  process.env.NEXT_PUBLIC_USE_PLANE_INTERSECTION_LF === 'true'

/**
 * DSM-plane roof-mask split: label each roof pixel by the Solar plane whose predicted
 * elevation best matches the (georeferenced) DSM, so facet boundaries follow real
 * ridges/hips instead of nearest-segment-center Voronoi bisectors. Falls back to
 * Voronoi per-pixel wherever DSM is missing. On by default (verified quality win with
 * safe fallback) — set ROOF_MEASURE_DSM_PLANE_SPLIT=false to revert to pure Voronoi.
 */
export const ROOF_MEASURE_DSM_PLANE_SPLIT =
  process.env.ROOF_MEASURE_DSM_PLANE_SPLIT !== 'false'

/**
 * Plane-intersection reconstruction for ridge/hip/valley/eave/rake LF — clean, correctly-typed
 * lengths from Solar planes. Phase 2b adds facet-local valley/concave support when reliable;
 * convex hip/gable roofs use the lower-envelope model. Self-gated reliability; complex roofs
 * fall back to the 2D result. Default OFF (staged) since it changes LF-derived waste/material
 * totals; set NEXT_PUBLIC_ROOF_MEASURE_RECON_LF=true to enable after field validation.
 */
export const ROOF_MEASURE_RECON_LF =
  process.env.NEXT_PUBLIC_ROOF_MEASURE_RECON_LF === 'true'

/**
 * Constrained plane-intersection roof topology graph (Roofr-path): verified footprint →
 * graph → facets from graph. Default OFF until eval harness passes Randy/Kison/EV fixtures.
 * NEXT_PUBLIC_ROOF_MEASURE_TOPOLOGY_GRAPH=true for staged testing only.
 */
export const ROOF_MEASURE_TOPOLOGY_GRAPH =
  process.env.NEXT_PUBLIC_ROOF_MEASURE_TOPOLOGY_GRAPH === 'true'

/**
 * Lidar "Load roof" v2 (clean shared boundaries, split coplanar pieces, per-face robust pitch,
 * tighter merge, pitch hints). Owner decision 2026-12-02: v2 is ON for every company's measure tool.
 * This env is only the emergency KILL SWITCH: ROOF_MEASURE_LIDAR_V2=false / off / no / disabled / 0 puts everyone back
 * on v1 without a deploy. Per company an owner can also go back to v1 (orgs.settings.roofMeasure.lidarV2,
 * lib/roof-measure-lidar-version.ts), and any rep can tap "Use old Load roof" for one load.
 * The Instant Estimate never reads this: it always passes v2:false and keeps v1 totals.
 */
export const ROOF_MEASURE_LIDAR_V2 = !['false', 'off', 'no', 'disabled', '0'].includes(String(process.env.ROOF_MEASURE_LIDAR_V2 ?? '').trim().toLowerCase())

/**
 * Outline straightening (default OFF until its eval wins): inside lidar v2, eave/rake edges are fit as
 * straight lines through the outermost lidar points (house axes, corners at line intersections), section
 * area comes from that outline (removes the ~6% edge-cell over-read) and ridge/hip/valley LF comes from the
 * plane-plane intersection lines. Also gates the Solar-mask outline squaring (regularizeSolarFacetOutlines),
 * which was never in the lidar eval. Measure tool only; the Instant Estimate never straightens.
 */
export const ROOF_MEASURE_STRAIGHTEN_OUTLINES = process.env.ROOF_MEASURE_STRAIGHTEN_OUTLINES === 'true'

/**
 * Lidar line typing (default OFF until its real-roof eval wins), v2 loads only: each line between two planes is typed
 * from how they meet — both drain away = ridge / hip, both toward = valley, one each way = pitch break (step), and a
 * fold only stands if the lidar points near the line sit on the crease surface (else a wall step). Replaces the grid
 * height-gap test that read creases 0.5 m off the cell edge as steps. Lines only: areas / squares never change.
 * Measure tool only; the Instant Estimate never uses it.
 */
export const ROOF_MEASURE_LIDAR_LINE_TYPING = process.env.ROOF_MEASURE_LIDAR_LINE_TYPING === 'true'
