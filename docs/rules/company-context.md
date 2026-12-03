# Company context (business, owners, modules)

> Read this when you touch: nothing in particular: background on ARX, the business model numbers, the module map and iOS app. Read when a task needs business context.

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

- **Call center:** not currently staffed.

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

| Sisu | `app/sisu/`, `app/admin/sisu/` | Incentive program (heats, badges, leaderboard) |

| Payroll | `app/admin/payroll/` | Bonus approval workflow |

| Commissions | `app/commissions/` | Rep commission statements |

| Canvass territories | `app/admin/canvass-territories/` | Territory assignment |

| Inside Sales | `app/inside-sales/` | Call center / inbound |

| Ops | `app/ops/` | Steve's ops dashboard |

| Reports | `app/reports/` | Overview + `/reports/explore` over the `rpt_*` views via one runner (`lib/reporting/`); saved/scheduled reports in `saved_reports`. The old builder is gone; its tables `custom_reports`/`report_schedules` remain, unread. |

| Roof Measure | `app/tools/roof-measure/` | Aerial measurement tool |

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
