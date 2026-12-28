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

- **Sisu tab shows ALL incentives (2026-12-21, Nathan: no second app).** Heats / SPIFFs, goal, badges, leaderboards, plus contests (`/api/sisu/contests`, live standings from `/api/sisu/contests/[id]`), my points, the prize store and my prize requests (`/api/sisu/store`, POST `request` only; approve / hand out stay with the owner on the web). The same routes the web uses; no new server read. A 403 (company incentives switch off) hides the section; `available: false` shows the server's message; last good answers are cached per signed-in user for offline. One prize request at a time (the button is locked before the call); each tap sends a `requestKey` and the server returns the same request for a repeated key (looked up in the audit row, no schema change). Sisu cards are always drawn in the light color scheme (dark text on light cards, even in phone dark mode). Only a real connectivity error counts as offline; other failures show an inline note and leave Request usable. Caches are per user, never "anon", and cleared on sign-out. Store items have no image field on the server yet. Pushes: contest started / ended / passed arrive as `type: sisu_contest`; the prize-approved push is `type: sisu_prize` (sent once, by the conditional approve flip, and for auto-approved requests); both open the Sisu tab and reload it.

- **The app's colors follow the company look (2026-12-21, Nathan).** `GET /api/mobile/capabilities` returns `look: { preset, colors }` from `mobileLook()` in `lib/company-look.ts`, straight from `themeVars` (the one mapping; contrast-guarded) and read from the signed-in person's own company settings. Plain = `colors: null` = the app's old look exactly. The app (`AppTheme.swift`) never recomputes colors, caches the last look per user, and refreshes on launch and on foreground. Themed cards are forced to the light color scheme so text stays dark. Any new app screen draws cards with `.themedCard()` and tints with `AppTheme`, not `AppSettings.brandBlue`.

- **Sign-in, two-step and Face ID (2026-12-28, Nathan).** `SessionGate.swift` decides every screen before the main tabs: sign in, two-step code, two-step set-up, then the app. New code that needs a signed-in person starts from there, never from a Supabase auth event. All server requests go through `APIClient.send`. Rules: `access-and-permissions.md` → Two-step sign-in.

- **Does it compile?** `.github/workflows/ios-build.yml` builds the app for the simulator (no signing) on every branch push that touches `ARX Sales/**`, and runs the pure-rule checks in `ARX Sales/LogicTests`. Not a required check. Getting a build onto phones is still Xcode → Archive → TestFlight.

## Financial Model Inputs (Feb 2026 baseline)

- Working days/month: 23

- Appts per setter/day: 2.0

- Sit rate: 75% | Close rate: 30%

- Gross margin (pre-comp): 52.4%

- OPEX: 4% of revenue ($653/roof)

- Owner draw: 20% of gross profit
