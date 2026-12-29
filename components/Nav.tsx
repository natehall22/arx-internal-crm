'use client'

import { useContext, useEffect, useLayoutEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { usePathname, useRouter } from 'next/navigation'
import { isOrgSuperuserRoleSlug } from '@/lib/permissions'
import { clearNavAnswer, savedNavAnswer, saveNavAnswer } from '@/lib/nav-cache'
import { navContextFor } from '@/lib/nav-context'
import { activeMenuHref, activeSectionId, menuGroups, phoneBar, sectionHasSubNav, visibleNav } from '@/lib/nav-config'
import type { OrgFeatures } from '@/lib/org-features'
import { featuresFromEffectivePermissions, fetchEffectivePermissions, firstOrgFeatures, firstOrgProfile, OrgBootstrapContext, navBrandingFromEffectivePermissions, profileFromEffectivePermissions, type NavBranding } from '@/hooks/useOrgFeatures'
import { pageHidden, type ClientOrgProfile } from '@/lib/org-profile'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import GlobalSearch from '@/components/search/GlobalSearch'
import { BarChart3, Calendar, ClipboardCheck, Clock, DollarSign, FileText, Filter, Gift, Hammer, Handshake, Home, LayoutDashboard, LayoutGrid, ListChecks, MapPin, Megaphone, MoreHorizontal, PhoneCall, Receipt, Search, Settings, Tag, TrendingUp, Trophy, Users, Wallet, type LucideIcon } from 'lucide-react'
import ThemeToggle from './ThemeToggle'
import { THEME_EVENT } from '@/lib/theme-mode'
import NotificationBell from './NotificationBell'
import NavGroups, { useMenuOpen } from './NavGroups'
import FeedbackButton from './FeedbackButton'
import AnnouncementBanner from './AnnouncementBanner'
import { useWhatsNewDot, WhatsNewDot } from './whats-new/seen'
import { BackHome } from './BackLink'
import Heartbeat from './Heartbeat'

const useBeforePaint = typeof window === 'undefined' ? useEffect : useLayoutEffect

export default function Nav() {
  const pathname = usePathname()
  const router = useRouter()
  const [userRole, setUserRole] = useState<string | null>(null)
  const [effectivePermsReady, setEffectivePermsReady] = useState(false)
  const [effectiveFullAccess, setEffectiveFullAccess] = useState(false)
  const [superAdmin, setSuperAdmin] = useState(false)
  const [payWeekEnabled, setPayWeekEnabled] = useState(false)
  /** Role dashboards on and this ops-only person has the ops preset: the menu shows "Dashboard" for them (lib/nav-config.ts). */
  const [roleDashboard, setRoleDashboard] = useState(false)
  const [jobProfit, setJobProfit] = useState(false)
  const [bills, setBills] = useState(false)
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

  const applyAnswer = (data: object) => {
    const serverRole = normalizeRole((data as { role?: unknown }).role)
    setUserRole(serverRole)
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
    setJobProfit((data as { flags?: { jobProfit?: unknown } }).flags?.jobProfit === true)
    setBills((data as { flags?: { bills?: unknown } }).flags?.bills === true)
    const cr = (data as { customRole?: { name?: unknown; display_name?: unknown } | null }).customRole
    setCustomRoleName(typeof cr?.name === 'string' && cr.name ? cr.name : null)
    setCustomRoleDisplayName(typeof cr?.display_name === 'string' && cr.display_name ? cr.display_name : null)
    setOrgFeatures(featuresFromEffectivePermissions(data))
    setOrgProfile(profileFromEffectivePermissions(data))
    setBranding(navBrandingFromEffectivePermissions(data))
    setLogoFailed(false)
    setEffectivePermissionNames(new Set(apiFullAccess ? [] : serverPerms))
  }

  /** The answer was not OK: nothing kept from an earlier one stays saved or on screen. */
  const dropAnswer = () => {
    clearNavAnswer()
    applyAnswer({})
    setOrgFeatures(firstOrgFeatures(orgBoot))
    setOrgProfile(firstOrgProfile(orgBoot))
    setBranding(null)
  }

  useBeforePaint(() => {
    const data = savedNavAnswer()
    if (!data) return
    applyAnswer(data)
    setEffectivePermsReady(true)
    // Once, on mount.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  useEffect(() => {
    const loadUserRoleAndPermissions = async () => {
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
          saveNavAnswer(data)
          applyAnswer(data)
        } else {
          dropAnswer()
          console.warn('Nav: /api/me/effective-permissions unavailable', res.status)
        }
      } catch {
        // Fail closed — items with requiresAnyPermission stay hidden
        dropAnswer()
      } finally {
        setEffectivePermsReady(true)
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
    // Warns about unsent doors and photos, forgets this person's data on the phone, ends the session (lib/sign-out.ts).
    await import('@/lib/sign-out').then((m) => m.signOutOfThisPhone()).catch(() => {
      window.location.href = '/api/auth/logout' // the page's code could not load (no signal, new version): the plain sign-out link
    })
  }

  const hasFullNavAccess = effectiveFullAccess || isOrgSuperuserRoleSlug(userRole ?? '')

  // One config decides what shows (lib/nav-config.ts), from one context builder shared with the home screen (lib/nav-context.ts).
  const nav = visibleNav(
    navContextFor({
      role: userRole,
      superAdmin,
      fullAccess: hasFullNavAccess,
      permissionNames: effectivePermissionNames,
      permsReady: effectivePermsReady,
      customRoleName,
      customRoleDisplayName,
      features: orgFeatures,
      profile: orgProfile,
      payWeek: payWeekEnabled,
      roleDashboard,
      jobProfit,
      bills,
    })
  )
  const activeId = activeSectionId(pathname, nav)
  const activeSection = nav.sections.find((s) => s.id === activeId) ?? null
  const [moreOpen, setMoreOpen] = useState(false)
  const newDot = useWhatsNewDot(pathname)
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
  // The phone's section tabs: only the longest match is current (/ops is also the start of /ops/schedule), and it is in sight.
  const currentTab = activeSection?.children.filter((c) => isActive(c.href)).sort((a, b) => b.href.length - a.href.length)[0]?.href
  const tabStrip = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const strip = tabStrip.current
    const on = strip?.querySelector<HTMLElement>('[aria-current="page"]')
    if (strip && on) strip.scrollLeft = Math.max(0, on.offsetLeft - strip.offsetLeft - (strip.clientWidth - on.offsetWidth) / 2)
  }, [currentTab])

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
  const menuLink = (active: boolean) => `${linkBase} ${active ? 'bg-gray-700 text-white' : 'text-gray-200 hover:bg-gray-800'}`

  return (
    <>
      {/* Desktop sidebar */}
      <aside aria-label="Main" className="print:hidden fixed inset-y-0 left-0 z-40 hidden w-60 flex-col overflow-y-auto bg-gray-900 text-white md:flex">
        <Link href={homeHref} className="look-nav-brand flex min-h-[64px] items-center gap-2 px-4 text-lg font-bold">
          {logo}
        </Link>
        {/* Pages inside a group sit indented under its heading, so a heading never reads as a page. */}
        <nav className="flex flex-1 flex-col gap-0.5 px-2 pb-4 [&_[role=group]>div_a]:pl-6">
          <NavGroups
            groups={groups}
            currentHref={activeHref}
            menu={menu}
            classes={{ group: 'flex flex-col gap-0.5', header: 'look-nav-label mt-2 border-t border-gray-700 px-3 pt-1 text-sm font-bold text-gray-300' }}
            renderItem={(i) => {
              const Icon = icons[i.key] ?? LayoutGrid
              const active = i.href === activeHref
              return (
                <Link key={i.href} href={i.href} prefetch={i.href === '/dashboard' ? false : undefined} aria-current={active ? 'page' : undefined} className={menuLink(active)}>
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
            <Link href="/whats-new" prefetch={false} aria-current={pathname === '/whats-new' ? 'page' : undefined} className={menuLink(pathname === '/whats-new')}>
              <Megaphone className="h-5 w-5 shrink-0" aria-hidden />
              What&apos;s new<WhatsNewDot show={newDot} />
            </Link>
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
              <Link href="/referral-partners?add=1" className="look-topicon inline-flex min-h-[44px] min-w-[44px] items-center justify-center rounded-md border border-gray-500 px-2 text-sm font-semibold text-gray-100 hover:bg-gray-700 sm:px-3" title="Add a Referral Partner" aria-label="+ Partner">
                {/* Phone: just "+", so the company's name keeps its room next to the theme button. */}
                <span className="text-xl leading-none sm:hidden" aria-hidden>+</span>
                <span className="hidden sm:inline">+ Partner</span>
              </Link>
            )}
            <FeedbackButton />
            <ThemeToggle />
            <NotificationBell />
          </div>
        </div>
        {/* Phone / tablet: the active section's pages as a scrolling tab strip (desktop has them in the sidebar) */}
        {activeSection && sectionHasSubNav(activeSection) && (
          <div ref={tabStrip} className="flex gap-1 overflow-x-auto border-t border-gray-700 px-2 md:hidden look-toptabs" role="tablist" aria-label={activeSection.label}>
            {activeSection.children.map((c) => (
              <Link key={c.href} href={c.href} aria-current={c.href === currentTab ? 'page' : undefined} className={`flex min-h-[44px] shrink-0 items-center border-b-2 px-3 text-sm font-medium ${c.href === currentTab ? 'border-amber-400 text-white' : 'border-transparent text-gray-300'}`}>
                {/* The sidebar's own words for the page ("Jobs"), so phone and computer agree. */}
                {groups.flatMap((g) => g.items).find((i) => i.href === c.href)?.label ?? c.label}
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
            <Link key={t.key} href={t.href} prefetch={t.href === '/dashboard' ? false : undefined} aria-current={active ? 'page' : undefined} className={`my-1 mx-0.5 flex min-h-[52px] min-w-0 flex-1 flex-col rounded-ui items-center justify-center gap-0.5 text-sm font-medium ${active ? 'text-amber-300' : 'text-gray-200'}`}>
              <Icon className="h-5 w-5" aria-hidden />
              <span className="max-w-full truncate">{t.label}</span>
            </Link>
          )
        })}
        <button onClick={() => setMoreOpen(true)} className="flex min-h-[56px] flex-1 flex-col items-center justify-center gap-0.5 text-sm font-medium text-gray-200">
          <MoreHorizontal className="h-5 w-5" aria-hidden />
          {/* The row with the dot is inside More, so More carries it too. */}
          <span className="inline-flex items-center">More<WhatsNewDot show={newDot} /></span>
        </button>
      </nav>

      <Dialog open={moreOpen} onOpenChange={setMoreOpen}>
        <DialogContent title="More">
          <div className="flex flex-col pb-[env(safe-area-inset-bottom)] [&_[role=group]>div_a]:pl-4">
            <NavGroups
              groups={moreGroups}
              defaultOpen
              currentHref={activeHref}
              menu={menu}
              classes={{ group: 'flex flex-col', header: 'border-surface-line text-sm font-bold text-ink [&:is(button)]:border-b' }}
              renderItem={(l) => (
                <Link key={l.href} href={l.href} onClick={() => setMoreOpen(false)} aria-current={l.href === activeHref ? 'page' : undefined} className={`flex min-h-[48px] shrink-0 items-center border-b border-surface-line text-ui-base text-ink ${l.href === activeHref ? 'bg-accent-soft font-bold' : 'font-medium'}`}>
                  {l.label}
                </Link>
              )}
            />
            {[
              { href: nav.admin ? '/admin' : '/settings', label: 'Settings' },
              { href: '/whats-new', label: "What's new" },
            ].map((l) => (
              <Link key={l.href} href={l.href} onClick={() => setMoreOpen(false)} aria-current={pathname === l.href ? 'page' : undefined} className={`flex min-h-[48px] items-center border-b border-surface-line text-ui-base text-ink ${pathname === l.href ? 'bg-accent-soft font-bold' : 'font-medium'}`}>
                {l.label}
                {l.href === '/whats-new' ? <WhatsNewDot show={newDot} /> : null}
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
      <BackHome />
      <Heartbeat />
    </>
  )
}
