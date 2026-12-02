# Company context (business, owners, modules, initiatives)

> Read this when you touch: nothing in particular: background on ARX, the business model numbers, the module map, iOS app and active initiatives. Read when a task needs business context.

Moved verbatim from CLAUDE.md on 2026-12-02 (sections keep their original headings and dates).

## Company

**ARX Roofing & Exteriors** — residential roofing company, primarily storm/insurance work.
Subcontractor model (no in-house crews). Based in the US, field reps canvass door-to-door.

## Ownership Team

| Owner | Domain |
|---|---|

| Nathan Hall | Closing, tech stack, training, leadership development |

| Steve | Crew scheduling (paid via OPP 9% of commissionable) |

| Andrew | Crew scheduling (paid via OPP 9% of commissionable) |

## Business Model

- **Lead gen:** Door-to-door canvassing (setters) → inspection → close

- **Comp stack per job:** Setter 5% + Closer 7% + Sales override 6% + OPP 9% = 27% of commissionable

- **Average ticket:** ~$16,325 gross; ~28 squares/roof

- **Net per roof:** ~$4,962 after sales comp (18%) and OPEX (4%)

- **Subcontractor cost:** ~$145/sq labor + $100/sq materials + $30/sq dump + $75 permits

- **Call center:** 1 Philippine rep on Enzo Dialer ($230/mo)

## Major Features / Modules

| Module | Path | Notes |
|---|---|---|

| Canvassing app | `app/(canvass-app)/canvass/` | PWA, offline queue, Google Maps, rep geo-tagging |

| Dashboard | `app/dashboard/` | Sales metrics, KPIs |

| Leads | `app/leads/` | Full lead lifecycle |

| Opportunities | `app/opportunities/` | Post-inspection pipeline |

| Proposals | `app/proposals/` | Proposal builder with roof squares/adders |

| Contracts | `app/contracts/` | Digital signing |

| Work Orders | `app/work-orders/` | Sub dispatch |

| Sub Portal | `app/sub-portal/` | **Dead since 2026-09-15** (anon RLS policy dropped); replaced by `/crew/[token]`. Deletion candidate. |

| Jobs / Projects | `app/jobs/`, `app/projects/` | Production tracking |

| Sisu | `app/sisu/`, `app/admin/sisu/` | Incentive program (444, heats, badges, leaderboard) |

| Payroll | `app/admin/payroll/` | Bonus approval workflow |

| Commissions | `app/commissions/` | Rep commission statements |

| Canvass territories | `app/admin/canvass-territories/` | Territory assignment |

| Inside Sales | `app/inside-sales/` | Call center / inbound |

| Ops | `app/ops/` | Steve's ops dashboard |

| Reports | `app/reports/` | Overview + `/reports/explore` over the `rpt_*` views via one runner (`lib/reporting/`); saved/scheduled reports in `saved_reports`. The old builder is gone; its tables `custom_reports`/`report_schedules` remain, unread. |

| Roof Measure | `app/tools/roof-measure/` | Aerial measurement tool |

## Active Initiatives (as of June 2026)

- **Recruiting plan** — scaling to 30+ reps by Sept 1 2026; priority #1 is insurance pipeline rep (July 15); 8 active setters target; second closer contingent on 4 conditions; Opportunity Nights every other Tuesday 6:30pm; full playbook at https://arxrecruiting.netlify.app/

- **iOS native app** — SwiftUI, Bearer token auth added to API layer

- **SEO content engine** — standalone at `~/Desktop/SEO Buildout/content-engine/`, merging into CRM as SaaS later

- **Proposal/squares work** — auto-filling roof square footage from aerial measurements into proposals (current branch)

- **Measure tool calibration memory** — post-install ground truth for AI tuning only (not CRM UI). Nathan tells the assistant a job's tool output vs. actual order/reorder outcome; the assistant appends a row to `data/measure-tool-memory/installs.csv` (primary — measured/ordered/actual/delta) and, only when non-obvious, a short note in `docs/measure-tool/lessons-learned.md`. Never fabricate a number the user didn't give. `@`-mention both when tuning waste, hip LF, or cap ordering in `app/tools/roof-measure/`.

- **Canvass roof-age layer** — flag `NEXT_PUBLIC_CANVASS_ROOF_AGE` (set in Vercel to enable). `/api/canvass/roof-age`: NC OneMap statewide parcels (`structyear`; coverage Mecklenburg ~99%, Iredell ~91%, Cabarrus 0%) with a Cabarrus fallback joining county parcel geometry (PIN14) to the `canvass_parcel_years` Supabase table — 84k pins bulk-loaded 2026-07-08 from the county's CAMA "Real Property Building" open-data CSV (largest-heated-area building's ActualYearBuilt per parcel; re-ingest ~yearly). Client markers are `google.maps.Circle` (iOS Safari does not paint Data-layer SVG point symbols), zoom-gated ≥16, buckets 10/15/20+ yrs, copy always "est.". Cabarrus's own GIS `YEAR_` column is legacy PIN numbering, NOT year built — never use it.

- **Canvass weather overlay** (hail/wind) — Phase 1 trial BUILT on `feat/canvass-weather-overlay`, feature-flagged OFF (`NEXT_PUBLIC_CANVASS_WEATHER_OVERLAY`). Recent storm data = free **IEM Local Storm Reports** GeoJSON (bbox-scoped, near-real-time) via `getRecentStormReportsInBbox()` in `lib/roofradar-open-data.ts` — NOT the SPC WCM annual archive (that lags ~1yr; wrong for recent storms). Live NWS Alerts warnings also shown. Window = **2 years / 730 days** (insurance claim scope; hard cap). Hail (inches) + wind gusts (mph) + thunderstorm-wind-damage reports (gray "damage" dots, no speed). Separate `google.maps.Data` layer (`zIndex 1`, `clickable:false`) under pins; collapse-when-off control; claims-safe copy ("may have been impacted — free inspection", always "est."). Route `app/api/canvass/weather/route.ts` uses `requireAuthApi()`. MRMS MESH swaths = Phase 2 (needs GDAL worker, not Vercel). Docs: `docs/canvass-weather-overlay-*.md`. Prod enable: human deploy checklist in `docs/canvass-weather-overlay-phase2-verification.md` (not counsel sign-off).

## iOS App

- Native SwiftUI app for field reps

- Bearer token auth (`Authorization: Bearer <token>`) added to API layer

- Separate Xcode project at `ARX Sales/ARX Sales/`

## Financial Model Inputs (Feb 2026 baseline)

- Working days/month: 23

- Appts per setter/day: 2.0

- Sit rate: 75% | Close rate: 30%

- Gross margin (pre-comp): 52.4%

- OPEX: 4% of revenue ($653/roof)

- Owner draw: 20% of gross profit
