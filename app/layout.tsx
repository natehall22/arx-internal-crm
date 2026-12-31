import type { Metadata, Viewport } from 'next'
import { cache } from 'react'
import { PRODUCT_NAME } from '@/lib/product'
import localFont from 'next/font/local'
import './globals.css'
import ServiceWorkerRegistration from '@/components/ServiceWorkerRegistration'
import InAppHistoryTracker from '@/components/InAppHistoryTracker'
import AppointmentFeedbackPrompt from '@/components/AppointmentFeedbackPrompt'
import SetterFeedbackPrompt from '@/components/SetterFeedbackPrompt'
import DailyWelcome from '@/components/DailyWelcome'
import SessionKeepalive from '@/components/SessionKeepalive'
import SessionOnly from '@/components/SessionOnly'
import FixSpotlight from '@/components/needs-you/FixSpotlight'
import { Toaster } from '@/components/ui/toast'
import { ConfirmHost } from '@/components/ui/confirm-dialog'
import { getRequestHostFence } from '@/lib/company-host-server'
import { getOrgBrand } from '@/lib/org-brand'
import { companyIconVersion } from '@/lib/files/files-object'
import { createServiceClient } from '@/lib/supabase/service'
import SupportBanner from '@/components/support/SupportBanner'
import OrgBootstrapProvider from '@/components/OrgBootstrapProvider'
import { loadRequestOrgBootstrap } from '@/lib/org-bootstrap-server'
import { loadRequestColorVars, loadRequestLookStyle, loadRequestViewerId, loadRequestSoftColors } from '@/lib/company-look-server'
import { BoxColorsProvider } from '@/components/ui/box-symbol'
import { themeScript } from '@/lib/theme-mode'

/** Inter, served from this app (no other host), so Windows and Android draw the same design as a Mac. */
const inter = localFont({ src: './fonts/inter-latin-wght-normal.woff2', variable: '--font-inter', weight: '100 900', display: 'swap' })

/** The original company's metadata — served ONLY on the unfenced legacy address (see generateMetadata). */
const LEGACY_METADATA: Metadata = {
  title: PRODUCT_NAME,
  description: 'CRM and estimating system for field service companies',
  manifest: '/manifest.json',
  icons: {
    // The original company's shield. These used to be app/icon.png + app/apple-icon.png (Next file convention), which put the
    // shield on EVERY company's pages; as plain public files they are served only through this legacy metadata.
    icon: [
      { url: '/icon.png', sizes: '32x32', type: 'image/png' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
    apple: [
      { url: '/apple-icon.png', sizes: '180x180', type: 'image/png' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
    ],
  },
  appleWebApp: {
    capable: true,
    statusBarStyle: 'default',
    title: PRODUCT_NAME,
  },
  formatDetection: {
    telephone: true,
  },
}

/** The company's home-screen title (its short name), read once per request. */
const companyAppTitle = cache(async (orgId: string): Promise<string> => {
  const brand = await getOrgBrand(createServiceClient(), orgId)
  return (brand.shortName.trim() || brand.name.trim() || 'CRM').slice(0, 30)
})

/** Version tag of the company's icon file (null = unknown: the icon keeps its short cache). */
const companyIconTag = cache(async (orgId: string): Promise<string | null> => {
  try {
    const { data } = await createServiceClient().from('orgs').select('logo_url, settings').eq('id', orgId).maybeSingle()
    return companyIconVersion(data)
  } catch (e) {
    console.error('layout: company icon version not readable', e)
    return null
  }
})

/**
 * Per address (lib/company-host.ts, host only): unfenced legacy address → the original metadata, unchanged. Any
 * company copy (company address or DEPLOYMENT_ORG_ID) → neutral title/description, the company's own browser icon
 * (via the host-scoped /api/company-icon, never the org id),
 * and the company's own home-screen app: its manifest (/manifest.webmanifest, host-scoped: its name and icon) and its short
 * name as the iPhone home-screen title. An address that is no company: neutral, no manifest.
 * The fence comes from middleware's signed lookup (or the cached one); a company address reads its brand row once.
 */
export async function generateMetadata(): Promise<Metadata> {
  const fence = await getRequestHostFence()
  if (fence.kind === 'open') return LEGACY_METADATA
  // Host-scoped icon route (its square icon, else its logo fitted in a square): no company id in the page.
  const icon = fence.kind === 'org' ? '/api/company-icon' : null
  const [appTitle, iconVersion] = fence.kind === 'org' ? await Promise.all([companyAppTitle(fence.orgId), companyIconTag(fence.orgId)]) : ['CRM', null]
  // `?v=` changes with each upload, so the icon can be cached for good.
  const iconHref = (apple: boolean) => {
    const query = [apple ? 'for=apple' : '', iconVersion ? `v=${iconVersion}` : ''].filter(Boolean).join('&')
    return query ? `${icon}?${query}` : `${icon}`
  }
  return {
    title: 'CRM',
    description: 'CRM and estimating',
    ...(icon ? { icons: { icon: [{ url: iconHref(false) }], apple: [{ url: iconHref(true) }] }, manifest: '/manifest.webmanifest' } : {}),
    appleWebApp: { capable: true, statusBarStyle: 'default', title: appTitle },
    formatDetection: { telephone: true },
  }
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  // Android Chrome: the keyboard shrinks the page, so fixed bottom bars sit above it instead of behind it.
  interactiveWidget: 'resizes-content',
  themeColor: '#4f46e5',
}

export default async function RootLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const [orgBootstrap, lookVars, viewerId, colorVars, softColors] = await Promise.all([loadRequestOrgBootstrap(), loadRequestLookStyle(), loadRequestViewerId(), loadRequestColorVars(), loadRequestSoftColors()])
  const htmlVars = { ...lookVars, ...colorVars }
  const beforePaint = themeScript(viewerId)
  // A light-sidebar look (Pearl & Sage) has its own shapes and font (lib/company-look.ts, app/globals.css).
  const softShape = lookVars['--theme-nav-surface'] === 'light'
  return (
    // The company's look (lib/company-look.ts): CSS variables for the signed-in company, server-rendered (no flash). Plain = none.
    <html lang="en" data-look={Object.keys(lookVars).length > 0 ? 'themed' : undefined} style={Object.keys(htmlVars).length > 0 ? (htmlVars as React.CSSProperties) : undefined}
      // The person's theme is set on <html> before the first paint (lib/theme-mode.ts), so React must accept the attribute.
      data-uid={viewerId ?? undefined} data-look-shape={softShape ? 'soft' : undefined} data-box-colors={softColors ? 'soft' : undefined} suppressHydrationWarning>
      <head>
        {beforePaint && <script dangerouslySetInnerHTML={{ __html: beforePaint }} />}
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        {/* Counting numbers are held back until the page runs; with scripts off the real value shows at once (components/ui/count-to.tsx). */}
        <noscript><style>{'.count-pre{opacity:1!important;animation:none!important}'}</style></noscript>
      </head>
      <body className={`${inter.variable} overscroll-none`}>
        <SupportBanner />
        <OrgBootstrapProvider value={orgBootstrap}>
        <BoxColorsProvider on={softColors}>
        {children}
        <ServiceWorkerRegistration />
        <InAppHistoryTracker />
        <Toaster />
        <FixSpotlight />
        <ConfirmHost />
        <SessionOnly>
          <SessionKeepalive />
          <AppointmentFeedbackPrompt />
          <SetterFeedbackPrompt />
          <DailyWelcome />
        </SessionOnly>
        </BoxColorsProvider>
        </OrgBootstrapProvider>
      </body>
    </html>
  )
}
