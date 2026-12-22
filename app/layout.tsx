import type { Metadata, Viewport } from 'next'
import { cache } from 'react'
import { PRODUCT_NAME } from '@/lib/product'
import './globals.css'
import ServiceWorkerRegistration from '@/components/ServiceWorkerRegistration'
import InAppHistoryTracker from '@/components/InAppHistoryTracker'
import AppointmentFeedbackPrompt from '@/components/AppointmentFeedbackPrompt'
import SetterFeedbackPrompt from '@/components/SetterFeedbackPrompt'
import DailyWelcome from '@/components/DailyWelcome'
import { AIAssistantProvider } from '@/components/AIAssistantProvider'
import AIAssistantWrapper from '@/components/AIAssistantWrapper'
import SessionKeepalive from '@/components/SessionKeepalive'
import SessionOnly from '@/components/SessionOnly'
import { Toaster } from '@/components/ui/toast'
import { ConfirmHost } from '@/components/ui/confirm-dialog'
import { getRequestHostFence } from '@/lib/company-host-server'
import { getOrgBrand } from '@/lib/org-brand'
import { createServiceClient } from '@/lib/supabase/service'
import SupportBanner from '@/components/support/SupportBanner'
import OrgBootstrapProvider from '@/components/OrgBootstrapProvider'
import { loadRequestOrgBootstrap } from '@/lib/org-bootstrap-server'
import { loadRequestLookStyle, loadRequestViewerId } from '@/lib/company-look-server'
import { themeScript } from '@/lib/theme-mode'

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
  const appTitle = fence.kind === 'org' ? await companyAppTitle(fence.orgId) : 'CRM'
  return {
    title: 'CRM',
    description: 'CRM and estimating',
    ...(icon ? { icons: { icon: [{ url: icon }], apple: [{ url: `${icon}?for=apple` }] }, manifest: '/manifest.webmanifest' } : {}),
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
  const [orgBootstrap, lookVars, viewerId] = await Promise.all([loadRequestOrgBootstrap(), loadRequestLookStyle(), loadRequestViewerId()])
  const beforePaint = themeScript(viewerId)
  // A light-sidebar look (Pearl & Sage) has its own shapes and font (lib/company-look.ts, app/globals.css).
  const softShape = lookVars['--theme-nav-surface'] === 'light'
  return (
    // The company's look (lib/company-look.ts): CSS variables for the signed-in company, server-rendered (no flash). Plain = none.
    <html lang="en" data-look={Object.keys(lookVars).length > 0 ? 'themed' : undefined} style={Object.keys(lookVars).length > 0 ? (lookVars as React.CSSProperties) : undefined}
      // The person's theme is set on <html> before the first paint (lib/theme-mode.ts), so React must accept the attribute.
      data-uid={viewerId ?? undefined} data-look-shape={softShape ? 'soft' : undefined} suppressHydrationWarning>
      <head>
        {/* Loaded only for that look; a plain <link>, so a build never depends on Google being reachable. */}
        {softShape && <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap" />}
        {beforePaint && <script dangerouslySetInnerHTML={{ __html: beforePaint }} />}
        <meta name="apple-mobile-web-app-capable" content="yes" />
        <meta name="mobile-web-app-capable" content="yes" />
        {/* Counting numbers are held back until the page runs; with scripts off the real value shows at once (components/ui/count-to.tsx). */}
        <noscript><style>{'.count-pre{opacity:1!important;animation:none!important}'}</style></noscript>
      </head>
      <body className="overscroll-none">
        <SupportBanner />
        <OrgBootstrapProvider value={orgBootstrap}>
        <AIAssistantProvider>
          {children}
          <ServiceWorkerRegistration />
          <InAppHistoryTracker />
          <Toaster />
          <ConfirmHost />
          <SessionOnly>
            <SessionKeepalive />
            <AppointmentFeedbackPrompt />
            <SetterFeedbackPrompt />
            <DailyWelcome />
            <AIAssistantWrapper />
          </SessionOnly>
        </AIAssistantProvider>
        </OrgBootstrapProvider>
      </body>
    </html>
  )
}
