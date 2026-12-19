/**
 * The ONE place that decides what the app navigation shows. Top level, in order: Today · Dashboard · Pipeline · Jobs ·
 * Customers · Money · Reports · Sisu, then Canvass and Settings. Pipeline/Jobs/Customers/Money list the pages they
 * contain; Today, Dashboard, Reports and Sisu are single-page items (`children: []`, own `show` rule). Every page keeps
 * exactly the permission test the old flat nav used — so nobody gains or loses a page, they just find it in one place.
 * Pure (no React, no fetching): Nav.tsx builds the context from the same permission helpers it always used.
 */
import type { OrgFeature, OrgFeatures } from '@/lib/org-features'
import { appointmentsWord, type NavSectionId, type Terms } from '@/lib/industry-profiles'
import { isRegionalBonusApproverRole } from '@/lib/payroll-admin-access'

export type NavContext = {
  /** Permissions loaded and (for non-superusers) known. While false, permission-gated items stay hidden (fail closed). */
  permsReady: boolean
  role: string | null
  fullAccess: boolean
  permissionNames: ReadonlySet<string>
  /** Company feature switches (lib/org-features.ts). Missing = every feature on. */
  features?: Partial<OrgFeatures>
  /**
   * The company's industry profile (lib/org-profile.ts): section order, pages it hides and its words. Missing = roofing =
   * today's order and labels. Hiding only removes a menu entry; the page keeps its own permission gate.
   */
  profile?: { nav: { order: readonly NavSectionId[]; hidden: readonly string[]; phoneTabs?: readonly NavSectionId[] }; terms: Pick<Terms, 'jobs' | 'jobBoard'> & Partial<Pick<Terms, 'proposal' | 'inspection'>> }
  /** Helper results computed with lib/permissions (kept out of this file so there is one definition of each). */
  flags: {
    isOpsOnly: boolean
    canSeeOpsDashboard: boolean
    canSeeJobBoard: boolean
    canSeeInsideSales: boolean
    projectsBarred: boolean
    salesDocBarred: boolean
    customerRecords: boolean
    reports: boolean
    isPayrollAdmin: boolean
    /** A commission/hourly role: sees "My pay". */
    earnsPay: boolean
    /** PAYROLL_PAY_WEEK_ENABLED: the new payroll screens (My pay) exist. */
    payWeek: boolean
    /**
     * Role dashboards are on and this ops-only person gets the ops preset (/api/me/effective-permissions `flags.roleDashboard`):
     * the one case where "Dashboard" appears for them. Missing = false (the menu as it always was).
     */
    roleDashboard?: boolean
  }
}

/** A company feature switch is on (missing / unknown = on, like lib/org-features.ts). */
const featureOn = (c: NavContext, f: OrgFeature) => c.features?.[f] !== false

export type NavLeaf = {
  href: string
  label: string
  show: (c: NavContext) => boolean
  /**
   * A page the section owns but does not list as a menu item (the Pipeline's Leads and Opportunities are tabs on its own page).
   * It still decides who sees the section, where the section's link lands (first visible page) and which section lights up.
   */
  entry?: true
}
export type NavSection = {
  id: NavSectionId
  label: string
  /** Where the section's own link goes (the first visible child, unless fixed here). */
  href?: string
  children: NavLeaf[]
  /** Single-page items (no children) only: who sees it. Missing = everyone. */
  show?: (c: NavContext) => boolean
  /** Phone: never a bottom tab (the bar keeps its four slots); listed in "More" instead. */
  moreOnly?: boolean
}

const has = (c: NavContext, ...names: string[]) => c.fullAccess || names.some((n) => c.permissionNames.has(n))
/** A gated item: hidden until permissions are ready, then any-of. */
const gated = (...names: string[]) => (c: NavContext) => c.permsReady && has(c, ...names)

const SCHEDULING = ['scheduling:view', 'scheduling:create', 'scheduling:edit', 'scheduling:manage_team', 'scheduling:manage_region', 'scheduling:manage_queue']
export const LEADS_PERMISSIONS = ['leads:view', 'leads:create', 'leads:edit', 'leads:delete', 'leads:assign', 'leads:view_inbound', 'leads:manage_inbound', 'leads:claim_inbound']
const REPORTS = ['reports:view_own', 'reports:view_team', 'reports:view_region', 'reports:view_all']

/** The one rule for who sees Quotes/Proposals (Pipeline sub-item for roofing, main-menu item when the profile puts it on top). */
const QUOTES_GATE = (c: NavContext) => c.features?.quoteApproval === true && !c.flags.salesDocBarred && gated('proposals:view', 'proposals:create', 'proposals:edit')(c)
/** The company's profile lists 'quotes' as its own main-menu item (service companies); roofing never does. */
const quotesOnTop = (c: NavContext) => c.profile?.nav.order.includes('quotes') === true

export const NAV_SECTIONS: NavSection[] = [
  { id: 'today', label: 'Today', href: '/today', children: [] },
  // Was Insights → Dashboard: same rule (ops-only users have no sales dashboard).
  { id: 'dashboard', label: 'Dashboard', href: '/dashboard', children: [], moreOnly: true, show: (c) => (!c.flags.isOpsOnly || c.flags.roleDashboard === true) && c.role !== 'field_tech' },
  {
    id: 'pipeline',
    label: 'Pipeline',
    children: [
      // No menu entries for Leads and Opportunities: they are the tabs of the Pipeline page, and "Pipeline" opens the first one this person may see.
      { href: '/leads', label: 'Leads', entry: true, show: gated(...LEADS_PERMISSIONS) },
      {
        href: '/opportunities',
        label: 'Opportunities',
        entry: true,
        show: (c) => gated('opportunities:view', 'opportunities:edit')(c) && c.role !== 'setter' && c.role !== 'canvasser',
      },
      // Only for companies that sell by online quote (default-OFF switch, explicit true): roofing keeps its menu exactly as it was.
      // A profile that lists the 'quotes' section in its menu order shows this page there instead (QUOTES_GATE), never twice.
      { href: '/proposals', label: 'Proposals', show: (c) => !quotesOnTop(c) && QUOTES_GATE(c) },
      { href: '/inside-sales', label: 'Inside Sales', show: (c) => c.flags.canSeeInsideSales },
      { href: '/appointments', label: 'Appointments', show: gated(...SCHEDULING) },
      { href: '/referral-partners', label: 'Referral Partners', show: gated('referral_partners:view') },
    ],
  },
  // Service companies only (profile order lists 'quotes'): the same page and permission test as the Pipeline sub-item above.
  { id: 'quotes', label: 'Quotes', href: '/proposals', children: [], show: (c) => quotesOnTop(c) && QUOTES_GATE(c) },
  {
    id: 'jobs',
    label: 'Jobs',
    children: [
      { href: '/ops', label: 'Job Board', show: (c) => c.flags.canSeeJobBoard && gated('jobs:view', 'jobs:edit')(c) },
      { href: '/ops/schedule', label: 'Schedule', show: (c) => c.flags.canSeeJobBoard && gated('jobs:view', 'jobs:edit')(c) },
      // Property tools only (explicit true): a company without them sees no new menu entry.
      { href: '/ops/developments', label: 'Developments', show: (c) => c.features?.projectTools === true && c.flags.canSeeJobBoard && gated('jobs:view', 'jobs:edit')(c) },
      { href: '/ops/checkups', label: 'Checkups', show: (c) => c.flags.canSeeJobBoard && gated('jobs:view', 'jobs:edit')(c) },
      { href: '/ops/dashboard', label: 'Needs you', show: (c) => c.flags.canSeeOpsDashboard && gated('ops:dashboard:view', 'jobs:view', 'jobs:edit')(c) },
      { href: '/projects', label: 'Projects', show: (c) => !c.flags.projectsBarred && gated('projects:view', 'projects:edit')(c) },
    ],
  },
  {
    id: 'customers',
    label: 'Customers',
    children: [
      { href: '/customers', label: 'Customers', show: (c) => c.permsReady && (has(c, 'customers:view', 'customers:edit') || c.flags.customerRecords) },
    ],
  },
  {
    id: 'money',
    label: 'Money',
    children: [
      { href: '/my-pay', label: 'My pay', show: (c) => c.permsReady && c.flags.payWeek && c.flags.earnsPay },
      { href: '/billing', label: 'Billing', show: gated('money:record') },
      { href: '/admin/payroll', label: 'Payroll', show: (c) => c.permsReady && c.flags.isPayrollAdmin },
      // Approve every bonus line (was the Sisu hub's Bonus Approval tab; pay, so it does not depend on the incentives switch).
      // Same who as before: payroll admins, plus regional bonus approvers (API narrows them to their own reports).
      { href: '/admin/bonuses', label: 'Bonuses', show: (c) => c.permsReady && (c.flags.isPayrollAdmin || isRegionalBonusApproverRole(c.role)) },
      // Default-OFF switch: shown only once the features have loaded and say on (never on a missing map).
      { href: '/admin/time', label: 'Time', show: (c) => c.permsReady && c.flags.isPayrollAdmin && c.features?.timeTracking === true },
      { href: '/admin/job-profit-tracker', label: 'Job profit', show: (c) => c.permsReady && c.flags.isPayrollAdmin },
      { href: '/pricebook', label: 'Pricebook', show: (c) => !c.flags.salesDocBarred && gated('pricebook:view', 'pricebook:edit')(c) },
    ],
  },
  // Was Insights → Reports (Insights is gone: its Dashboard and Incentives moved up, Reports is all that was left).
  { id: 'reports', label: 'Reports', href: '/reports', children: [], moreOnly: true, show: (c) => c.permsReady && (has(c, ...REPORTS) || c.flags.reports) },
  // The setter incentive program, one name everywhere ("Sisu", like the canvass app's tab). Was Insights → Incentives;
  // same rule. Off for companies that switch the incentives feature off. Pay tools (Bonuses) live under Money → Payroll.
  { id: 'sisu', label: 'Sisu', href: '/sisu', children: [], moreOnly: true, show: (c) => featureOn(c, 'incentives') && gated('leads:view')(c) },
  // TODO(feat/crew-incentives, not merged): add { id: 'crew-bonuses', label: 'Crew bonuses', href: '/crew-bonuses', children: [],
  //   moreOnly: true, show: crewIncentives feature on AND the user is a crew member } here, after Sisu. Do not add until that
  //   branch lands (the page and the 'crewIncentives' feature key do not exist yet).
]

export const CANVASS_ITEM: NavLeaf = { href: '/canvass', label: 'Canvass', show: (c) => featureOn(c, 'canvassing') && gated('canvass:view')(c) }
export const ADMIN_ITEM: NavLeaf = {
  href: '/admin',
  label: 'Admin',
  show: gated('admin:full', 'admin:access', 'admin:roles', 'admin:permissions', 'admin:settings'),
}

export type VisibleSection = {
  id: NavSection['id']
  label: string
  href: string
  /** The pages listed under the section (entry pages are not here). */
  children: Array<{ href: string; label: string }>
  /** Every page that belongs to the section, listed or not: what lights the section up. */
  pages: string[]
  moreOnly: boolean
  /** Set when the section's own page is not one of its listed pages (Pipeline opens Leads): the dropdown lists it first. */
  home?: { href: string; label: string }
}

/** Whether the section shows a row of its pages: two or more, or one that is not where the section's own link already goes. */
export function sectionHasSubNav(s: Pick<VisibleSection, 'href' | 'children'>): boolean {
  return s.children.length > 1 || (s.children.length === 1 && s.children[0].href !== s.href)
}

/** Profile words on the menu: the Jobs section and its board link (roofing = "Jobs" / "Job Board", unchanged). */
function profileLabel(c: NavContext, key: string, fallback: string): string {
  const terms = c.profile?.terms
  if (!terms) return fallback
  if (key === 'section:jobs') return terms.jobs
  if (key === '/ops') return terms.jobBoard
  if (key === '/appointments') return appointmentsWord(terms.inspection)
  if ((key === '/proposals' || key === 'section:quotes') && terms.proposal) return `${terms.proposal}s`
  return fallback
}

/** Sections this person sees, each with only its visible pages. A section with no visible page disappears. */
export function visibleNav(c: NavContext): { sections: VisibleSection[]; canvass: boolean; admin: boolean } {
  const sections: VisibleSection[] = []
  const hidden = new Set(c.profile?.nav.hidden ?? [])
  for (const s of NAV_SECTIONS) {
    if (s.children.length === 0 && ((s.show && !s.show(c)) || (s.href && hidden.has(s.href)))) continue
    const visible = s.children.filter((l) => !hidden.has(l.href) && l.show(c))
    if (s.children.length > 0 && visible.length === 0) continue
    const children = visible.filter((l) => !l.entry).map(({ href, label }) => ({ href, label: profileLabel(c, href, label) }))
    sections.push({
      id: s.id,
      label: profileLabel(c, `section:${s.id}`, s.label),
      href: s.href ?? visible[0].href,
      children,
      pages: visible.map((l) => l.href),
      moreOnly: s.moreOnly === true,
      ...(s.children.length > 0 && !children.some((ch) => ch.href === (s.href ?? visible[0].href)) ? { home: { href: s.href ?? visible[0].href, label: profileLabel(c, s.href ?? visible[0].href, visible.find((l) => l.href === (s.href ?? visible[0].href))?.label ?? visible[0].label) } } : {}),
    })
  }
  const order = c.profile?.nav.order ?? []
  const rank = (id: NavSectionId) => {
    const i = order.indexOf(id)
    return i === -1 ? order.length : i
  }
  sections.sort((a, b) => rank(a.id) - rank(b.id) || NAV_SECTIONS.findIndex((s) => s.id === a.id) - NAV_SECTIONS.findIndex((s) => s.id === b.id))
  return { sections, canvass: CANVASS_ITEM.show(c), admin: ADMIN_ITEM.show(c) }
}

/** Which section a pathname belongs to (longest matching page wins), for the active highlight. */
export function activeSectionId(pathname: string | null | undefined, nav: { sections: VisibleSection[] }): VisibleSection['id'] | null {
  if (!pathname) return null
  let best: { id: VisibleSection['id']; len: number } | null = null
  for (const s of nav.sections) {
    for (const href of [s.href, ...s.pages]) {
      if ((pathname === href || pathname.startsWith(href + '/')) && (!best || href.length > best.len)) best = { id: s.id, len: href.length }
    }
  }
  return best?.id ?? null
}

/** The phone bottom bar: the profile's chosen tabs first (skipping ones this person cannot see), then the rest in menu order; never More-only sections. */
export function phoneTabSections<T extends { id: string; moreOnly: boolean }>(sections: T[], phoneTabs: readonly string[] | undefined, slots = 4): T[] {
  const tabs = sections.filter((s) => !s.moreOnly)
  const chosen = (phoneTabs ?? []).map((id) => tabs.find((s) => s.id === id)).filter((s): s is T => !!s)
  return [...chosen, ...tabs.filter((s) => !chosen.includes(s))].slice(0, slots)
}
