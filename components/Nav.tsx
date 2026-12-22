'use client'

import { useContext, useRef, useEffect, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { createClientBrowser } from '@/lib/supabase/client'
import {
  canAccessCustomerRecords,
  canAccessCustomerRecordsFromPermissionNames,
  canAccessJobBoardFromPermissionNames,
  canAccessOpsDashboardFromPermissionNames,
  canAccessReports,
  canAccessReportsFromPermissionNames,
  isBarredFromProjectsUi,
  isBarredFromSalesDocAccess,
  isOrgSuperuserRoleSlug,
} from '@/lib/permissions'
import { canViewInsideSalesFollowUp } from '@/lib/inside-sales-follow-up'
import { isPayrollAdminRole } from '@/lib/payroll-admin-access'
import { COMMISSION_ROLES } from '@/lib/comp-plan-defaults'
import { activeMenuHref, activeSectionId, menuGroups, phoneBar, sectionHasSubNav, visibleNav } from '@/lib/nav-config'
import type { OrgFeatures } from '@/lib/org-features'
import { featuresFromEffectivePermissions, fetchEffectivePermissions, firstOrgFeatures, firstOrgProfile, OrgBootstrapContext, navBrandingFromEffectivePermissions, profileFromEffectivePermissions, type NavBranding } from '@/hooks/useOrgFeatures'
import { pageHidden, type ClientOrgProfile } from '@/lib/org-profile'
import { useAIAssistantLauncher } from '@/components/AIAssistantProvider'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import GlobalSearch from '@/components/search/GlobalSearch'
import { BarChart3, Calendar, ClipboardCheck, Clock, DollarSign, FileText, Filter, Gift, Hammer, Handshake, Home, LayoutDashboard, LayoutGrid, Lightbulb, ListChecks, MapPin, MoreHorizontal, PhoneCall, Receipt, Search, Settings, Tag, TrendingUp, Trophy, Users, Wallet, type LucideIcon } from 'lucide-react'
import ThemeToggle from './ThemeToggle'
import { THEME_EVENT } from '@/lib/theme-mode'
import NotificationBell from './NotificationBell'
import NavGroups, { useMenuOpen } from './NavGroups'
import FeedbackButton from './FeedbackButton'
import AnnouncementBanner from './AnnouncementBanner'
import Heartbeat from './Heartbeat'
import { clearMotionMemory } from '@/lib/count-motion'

export default function Nav() {
  const pathname = usePathname()
  const aiLauncher = useAIAssistantLauncher()
  const router = useRouter()
  const supabaseRef = useRef<ReturnType<typeof createClientBrowser> | null>(null)
  const [userRole, setUserRole] = useState<string | null>(null)
  const [userPermissions, setUserPermissions] = useState<string[]>([])
  const [effectivePermsReady, setEffectivePermsReady] = useState(false)
  const [effectiveFullAccess, setEffectiveFullAccess] = useState(false)
  const [superAdmin, setSuperAdmin] = useState(false)
  const [payWeekEnabled, setPayWeekEnabled] = useState(false)
  /** Role dashboards on and this ops-only person has the ops preset: the menu shows "Dashboard" for them (lib/nav-config.ts). */
  const [roleDashboard, setRoleDashboard] = useState(false)
  /** Team status is on for the company and this person may see it (owners / office): the menu's "Team" (lib/team-status.ts). */
  const [teamStatus, setTeamStatus] = useState(false)
  const orgBoot = useContext(OrgBootstrapContext)
  const [orgFeatures, setOrgFeatures] = useState<OrgFeatures>(() => firstOrgFeatures(orgBoot))
  // No first-paint flash by construction: the profile only reorders/renames/hides permission-gated entries, and those
  // stay hidden until the same effective-permissions answer that carries the profile arrives (one batched update below).
  // Before that only Today and Dashboard can show, which every profile keeps first/last with the same names
  // (lib/__tests__/industry-profiles.test.ts locks this).
  const [orgProfile, setOrgProfile] = useState<ClientOrgProfile>(() => firstOrgProfile(orgBoot))
  const [effectivePermissionNames, setEffectivePermissionNames] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)
  // The company's own name + logo from /api/me/effective-permissions. null = not loaded yet: the header shows nothing (no other company's mark).
  const [branding, setBranding] = useState<NavBranding | null>(null)
  const [logoFailed, setLogoFailed] = useState(false)
  // A company look with a light sidebar (not in dark) takes the logo made for light backgrounds.
  const [lightMenu, setLightMenu] = useState(false)
  useEffect(() => {
    const read = () => setLightMenu(getComputedStyle(document.documentElement).getPropertyValue('--theme-nav-surface').trim() === 'light')
    read()
    window.addEventListener(THEME_EVENT, read)
    return () => window.removeEventListener(THEME_EVENT, read)
  }, [])
  const [customRoleName, setCustomRoleName] = useState<string | null>(null)
  const [customRoleDisplayName, setCustomRoleDisplayName] = useState<string | null>(null)

  const normalizeRole = (role: unknown): string | null => {
    const normalized = String(role || '').toLowerCase().trim()
    return normalized || null
  }

  useEffect(() => {
    const loadUserRoleAndPermissions = async () => {
      const supabase = createClientBrowser()
      supabaseRef.current = supabase

      // Fetch effective permissions first — unconditionally. The Supabase browser
      // client cannot read HttpOnly session cookies, so getSession()/getUser() return
      // null even for authenticated users. The server API reads cookies directly and
      // is the single authoritative source for role + permissions.
      try {
        const res = await fetchEffectivePermissions()
        const data = res.data
        if (
          res.ok &&
          data &&
          typeof data === 'object' &&
          !('error' in data && (data as { error?: unknown }).error)
        ) {
          const serverRole = normalizeRole((data as { role?: unknown }).role)
          if (serverRole) {
            setUserRole(serverRole)
          }
          const apiFullAccess =
            Boolean((data as { fullAccess?: unknown }).fullAccess) ||
            isOrgSuperuserRoleSlug(serverRole)
          const serverPerms = Array.isArray((data as { permissions?: unknown }).permissions)
            ? ((data as { permissions: unknown[] }).permissions.filter((x) => typeof x === 'string') as string[])
            : []
          setEffectiveFullAccess(apiFullAccess)
          setSuperAdmin((data as { superAdmin?: unknown }).superAdmin === true)
          setPayWeekEnabled((data as { flags?: { payWeek?: unknown } }).flags?.payWeek === true)
          setRoleDashboard((data as { flags?: { roleDashboard?: unknown } }).flags?.roleDashboard === true)
          setTeamStatus((data as { flags?: { teamStatus?: unknown } }).flags?.teamStatus === true)
          setOrgFeatures(featuresFromEffectivePermissions(data))
          setOrgProfile(profileFromEffectivePermissions(data))
          setBranding(navBrandingFromEffectivePermissions(data))
          setLogoFailed(false)
          if (!apiFullAccess) {
            setEffectivePermissionNames(new Set(serverPerms))
          }
        } else {
          console.warn('Nav: /api/me/effective-permissions unavailable', res.status)
        }
      } catch {
        // Fail closed — items with requiresAnyPermission stay hidden
      } finally {
        setEffectivePermsReady(true)
      }

      // Legacy user-permission grants still use the Supabase client.
      // These are additive — a null user here is non-fatal.
      const {
        data: { session },
      } = await supabase.auth.getSession()
      let user = session?.user ?? null
      if (!user) {
        const { data: userData } = await supabase.auth.getUser()
        user = userData.user ?? null
      }

      if (user) {
        const { data: profile } = await supabase
          .from('users')
          .select('role, org_id, custom_role:custom_roles(name, display_name)')
          .eq('id', user.id)
          .single()

        const customRole = Array.isArray((profile as any)?.custom_role)
          ? (profile as any).custom_role[0]
          : (profile as any)?.custom_role
        if (customRole?.name) setCustomRoleName(customRole.name)
        if (customRole?.display_name) setCustomRoleDisplayName(customRole.display_name)

        // Load user-specific permissions (legacy additive grants shown in filter)
        const { data: userPerms } = await supabase
          .from('user_permissions')
          .select('permission_id, permissions(name)')
          .eq('user_id', user.id)

        if (userPerms) {
          const permNames = userPerms
            .map((up: { permissions: { name: string } | { name: string }[] | null }) => {
              if (Array.isArray(up.permissions)) {
                return up.permissions[0]?.name
              }
              return up.permissions?.name
            })
            .filter(Boolean) as string[]
          setUserPermissions(permNames)
        }
      }

      setLoading(false)
    }

    loadUserRoleAndPermissions()
  }, [])

  // Pick up a changed name/logo after leaving Settings/Admin: same API call (shared, 5 s reuse), no second reader.
  useEffect(() => {
    if (pathname.includes('/settings') || pathname.includes('/admin')) return
    let cancelled = false
    void fetchEffectivePermissions().then((r) => {
      if (cancelled || !r.ok) return
      setBranding(navBrandingFromEffectivePermissions(r.data))
      setLogoFailed(false)
    })
    return () => {
      cancelled = true
    }
  }, [pathname])

  const handleLogout = async () => {
    // The dashboard's remembered numbers (count motion) belong to this person: forget them on this device.
    clearMotionMemory()
    // Crew day data on this phone (saved pages, sent taps) belongs to this person too (a shared truck phone).
    await import('@/lib/crew-sign-out').then((m) => m.forgetCrewDataOnSignOut()).catch(() => undefined)
    try {
      // The session lives in an httpOnly cookie the browser client cannot clear: the server route expires it.
      await fetch('/api/auth/logout', { method: 'POST' })
      if (!supabaseRef.current) {
        supabaseRef.current = createClientBrowser()
      }
      await supabaseRef.current.auth.signOut()
      // Force redirect to login page
      window.location.href = '/login'
    } catch (error) {
      console.error('Logout error:', error)
      // Still redirect even if signOut fails
      window.location.href = '/login'
    }
  }

  const isOpsOnly = userRole === 'operations' && !superAdmin
  const hasFullNavAccess = effectiveFullAccess || isOrgSuperuserRoleSlug(userRole ?? '')
  /** Same shape as SSR guards / centralized RBAC helpers */
  const navPermInput = { fullAccess: hasFullNavAccess, permissionNames: effectivePermissionNames }
  const roleInput = { role: userRole, customRoleName, customRoleDisplayName, permissionNames: effectivePermissionNames }

  // One config decides what shows (lib/nav-config.ts); the flags below are the same helpers the flat nav always used.
  const nav = visibleNav({
    permsReady: effectivePermsReady || hasFullNavAccess,
    role: userRole,
    fullAccess: hasFullNavAccess,
    permissionNames: effectivePermissionNames,
    features: orgFeatures,
    profile: orgProfile,
    flags: {
      isOpsOnly,
      canSeeOpsDashboard: canAccessOpsDashboardFromPermissionNames(navPermInput),
      canSeeJobBoard: canAccessJobBoardFromPermissionNames(navPermInput),
      canSeeInsideSales: canViewInsideSalesFollowUp(roleInput),
      projectsBarred: isBarredFromProjectsUi(userRole),
      salesDocBarred: isBarredFromSalesDocAccess(roleInput),
      customerRecords: canAccessCustomerRecordsFromPermissionNames(navPermInput) || canAccessCustomerRecords(userRole),
      reports: canAccessReportsFromPermissionNames(navPermInput) || canAccessReports(userRole || undefined),
      isPayrollAdmin: isPayrollAdminRole(userRole),
      earnsPay: COMMISSION_ROLES.has(userRole ?? ''),
      payWeek: payWeekEnabled,
      roleDashboard,
      teamStatus,
    },
  })
  const activeId = activeSectionId(pathname, nav)
  const activeSection = nav.sections.find((s) => s.id === activeId) ?? null
  const [moreOpen, setMoreOpen] = useState(false)
  // Menu B: the same visible pages, in named groups (lib/nav-config.ts).
  const groups = menuGroups(nav, orgProfile?.nav.order)
  const activeHref = activeMenuHref(pathname, nav, groups)
  const menu = useMenuOpen(pathname, groups.find((g) => g.label && g.items.some((i) => i.href === activeHref))?.id ?? null)
  const canAddPartner = (hasFullNavAccess || effectivePermissionNames.has('referral_partners:view')) && !pageHidden(orgProfile, '/referral-partners')

  // The shell is fixed (sidebar / bottom bar), so pages — which each render <Nav /> themselves — get room via body classes.
  useEffect(() => {
    document.body.classList.add('has-app-shell')
    return () => document.body.classList.remove('has-app-shell')
  }, [])

  const openSearch = () => window.dispatchEvent(new Event('arx:open-search'))
  const isActive = (href: string) => pathname === href || pathname?.startsWith(href + '/')

  const icons: Record<string, LucideIcon> = {
    today: Home, dashboard: LayoutDashboard, pipeline: Filter, quotes: FileText, customers: Users, canvass: MapPin, 'inside-sales': PhoneCall,
    appointments: Calendar, partners: Handshake, sisu: Trophy, jobs: Hammer, lots: LayoutGrid, schedule: Calendar, checkups: ClipboardCheck,
    'needs-you': ListChecks, projects: LayoutGrid, invoices: Receipt, payroll: Wallet, reports: BarChart3, 'my-pay': Wallet, bonuses: Gift,
    time: Clock, 'job-profit': TrendingUp, pricebook: Tag, money: DollarSign, team: Users,
  }
  const tabs = phoneBar(nav, orgProfile?.nav.phoneTabs)
  const activeTab = tabs.find((t) => t.href === activeHref) ?? tabs.find((t) => t.section === activeId && !tabs.some((o) => o.href === activeHref)) ?? null
  // More = the whole menu, less what is already on the bar.
  const moreGroups = groups.map((g) => ({ ...g, items: g.items.filter((i) => !tabs.some((t) => t.href === i.href)) })).filter((g) => g.items.length > 0)
  const homeHref = nav.sections[0]?.href ?? '/today'

  // Logo only when the company has one (it already carries the name); else the name as text; while loading, an empty box of the same height.
  const companyName = branding?.name ?? ''
  const logoSrc = branding && !logoFailed ? (lightMenu ? branding.logoHref ?? branding.logoDarkHref : branding.logoDarkHref ?? branding.logoHref) : null
  const logo = !branding ? (
    <span aria-hidden className="block h-10 w-10" />
  ) : logoSrc ? (
    <img src={logoSrc} alt={companyName} className="h-10 w-auto max-w-[200px] object-contain" onError={() => setLogoFailed(true)} />
  ) : (
    <span className="truncate text-lg font-bold">{companyName}</span>
  )

  const linkBase = 'flex min-h-[44px] items-center gap-3 rounded-md px-3 text-sm font-medium'

  return (
    <>
      {/* Desktop sidebar */}
      <aside aria-label="Main" className="print:hidden fixed inset-y-0 left-0 z-40 hidden w-60 flex-col overflow-y-auto bg-gray-900 text-white md:flex">
        <Link href={homeHref} className="look-nav-brand flex min-h-[64px] items-center gap-2 px-4 text-lg font-bold">
          {logo}
        </Link>
        <nav className="flex flex-1 flex-col gap-0.5 px-2 pb-4">
          <NavGroups
            groups={groups}
            currentHref={activeHref}
            menu={menu}
            classes={{ group: 'flex flex-col gap-0.5', header: 'look-nav-label rounded-md px-3 text-sm font-bold uppercase tracking-wider text-gray-300' }}
            renderItem={(i) => {
              const Icon = icons[i.key] ?? LayoutGrid
              const active = i.href === activeHref
              return (
                <Link key={i.href} href={i.href} aria-current={active ? 'page' : undefined} className={`${linkBase} ${active ? 'bg-gray-700 text-white' : 'text-gray-200 hover:bg-gray-800'}`}>
                  <Icon className="h-5 w-5 shrink-0" aria-hidden />
                  {i.label}
                </Link>
              )
            }}
          />
          <div className="mt-auto flex flex-col gap-0.5 border-t border-gray-700 pt-3">
            <Link href={nav.admin ? '/admin' : '/settings'} className={`${linkBase} text-gray-200 hover:bg-gray-800`}>
              <Settings className="h-5 w-5 shrink-0" aria-hidden />
              Settings
            </Link>
            <Link href="/whats-new" className={`${linkBase} text-gray-200 hover:bg-gray-800`}>What&apos;s new</Link>
            {aiLauncher?.available && (
              <button onClick={aiLauncher.open} className={`${linkBase} text-left text-gray-200 hover:bg-gray-800`}>
                <Lightbulb className="h-5 w-5 shrink-0" aria-hidden />
                Ask AI
              </button>
            )}
            <button onClick={handleLogout} className={`${linkBase} text-left text-gray-200 hover:bg-gray-800`}>Logout</button>
          </div>
        </nav>
      </aside>

      {/* Top bar: search, quick actions, bell (all sizes) */}
      <header className="look-topbar bg-gray-800 text-white print:hidden">
        <div className="flex h-14 items-center justify-between gap-2 px-3 sm:px-6">
          {/* min-w-0 on the link and its logo: a wide company logo shrinks instead of pushing the top bar past 375px */}
          <Link href={homeHref} className="look-nav-brand flex min-h-[44px] min-w-0 items-center gap-2 md:hidden [&>img]:min-w-0 [&>span]:min-w-0">
            {logo}
          </Link>
          <button
            onClick={openSearch}
            className="look-topsearch hidden min-h-[44px] w-full max-w-md items-center gap-2 rounded-md bg-gray-700 px-3 text-sm text-gray-200 hover:bg-gray-600 md:flex"
            aria-label="Search"
          >
            <Search className="h-4 w-4" aria-hidden />
            <span className="flex-1 text-left">Search customers, jobs, phone numbers…</span>
            <kbd className="look-topkbd rounded bg-gray-800 px-1.5 py-0.5 text-sm text-gray-200">⌘K</kbd>
          </button>
          <div className="flex flex-shrink-0 items-center gap-0.5 sm:gap-1">
            <button onClick={openSearch} aria-label="Search" className="look-topicon inline-flex h-11 w-11 items-center justify-center rounded-full text-gray-200 hover:bg-gray-700 md:hidden">
              <Search className="h-5 w-5" aria-hidden />
            </button>
            {canAddPartner && (
              <Link href="/referral-partners?add=1" className="look-btn-primary inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md bg-amber-400 px-2 text-sm font-semibold text-gray-900 hover:bg-amber-300 sm:px-3" title="Add a Referral Partner" aria-label="+ Partner">
                {/* Phone: just "+", so the company's name keeps its room next to the theme button. */}
                <span className="text-xl leading-none sm:hidden" aria-hidden>+</span>
                <span className="hidden sm:inline">+ Partner</span>
              </Link>
            )}
            {aiLauncher?.available && (
              <button onClick={aiLauncher.open} aria-label="Ask AI" className="look-topicon inline-flex h-11 w-11 items-center justify-center rounded-full text-gray-200 hover:bg-gray-700 md:hidden">
                <Lightbulb className="h-5 w-5" aria-hidden />
              </button>
            )}
            <FeedbackButton />
            <ThemeToggle />
            <NotificationBell />
          </div>
        </div>
        {/* Phone / tablet: the active section's pages as a scrolling tab strip (desktop has them in the sidebar) */}
        {activeSection && sectionHasSubNav(activeSection) && (
          <div className="flex gap-1 overflow-x-auto border-t border-gray-700 px-2 md:hidden look-toptabs" role="tablist" aria-label={activeSection.label}>
            {activeSection.children.map((c) => (
              <Link key={c.href} href={c.href} aria-current={isActive(c.href) ? 'page' : undefined} className={`flex min-h-[44px] shrink-0 items-center border-b-2 px-3 text-sm font-medium ${isActive(c.href) ? 'border-amber-400 text-white' : 'border-transparent text-gray-300'}`}>
                {c.label}
              </Link>
            ))}
          </div>
        )}
      </header>

      {/* Phone bottom bar */}
      <nav aria-label="Main" className="print:hidden fixed inset-x-0 bottom-0 z-40 flex border-t border-gray-700 bg-gray-900 pb-[env(safe-area-inset-bottom)] text-white md:hidden">
        {tabs.map((t) => {
          const Icon = icons[t.key] ?? LayoutGrid
          const active = t === activeTab
          return (
            <Link key={t.key} href={t.href} aria-current={active ? 'page' : undefined} className={`flex min-h-[56px] min-w-0 flex-1 flex-col items-center justify-center gap-0.5 text-sm font-medium ${active ? 'text-amber-300' : 'text-gray-200'}`}>
              <Icon className="h-5 w-5" aria-hidden />
              <span className="max-w-full truncate">{t.label}</span>
            </Link>
          )
        })}
        <button onClick={() => setMoreOpen(true)} className="flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-sm font-medium text-gray-200">
          <MoreHorizontal className="h-5 w-5" aria-hidden />
          More
        </button>
      </nav>

      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent title="More">
          <div className="flex flex-col pb-[env(safe-area-inset-bottom)]">
            <NavGroups
              groups={moreGroups}
              currentHref={activeHref}
              menu={menu}
              classes={{ group: 'flex flex-col', header: 'border-surface-line text-sm font-bold uppercase tracking-wider text-ink [&:is(button)]:border-b' }}
              renderItem={(l) => (
                <Link key={l.href} href={l.href} onClick={() => setMoreOpen(false)} aria-current={l.href === activeHref ? 'page' : undefined} className="flex min-h-[48px] shrink-0 items-center border-b border-surface-line text-ui-base font-medium text-ink">
                  {l.label}
                </Link>
              )}
            />
            {[
              { href: nav.admin ? '/admin' : '/settings', label: 'Settings' },
              { href: '/whats-new', label: "What's new" },
            ].map((l) => (
              <Link key={l.href} href={l.href} onClick={() => setMoreOpen(false)} className="flex min-h-[48px] items-center border-b border-surface-line text-ui-base font-medium text-ink">
                {l.label}
              </Link>
            ))}
            <button
              onClick={() => {
                setMoreOpen(false)
                handleLogout()
              }}
              className="flex min-h-[48px] items-center text-left text-ui-base font-medium text-ink"
            >
              Logout
            </button>
          </div>
        </DialogContent>
      </Dialog>
      <GlobalSearch pages={groups.flatMap((g) => g.items)} />
      <AnnouncementBanner />
      <Heartbeat />
    </>
  )
}
