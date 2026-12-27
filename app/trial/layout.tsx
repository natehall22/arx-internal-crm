/** `/trial`: today's sign-up page (page.tsx), or the new "Book a walkthrough" page when lib/front-page.ts says so. */
import type { Metadata } from 'next'
import { headers } from 'next/headers'
import type { ReactNode } from 'react'
import WalkthroughForm from '@/components/landing/front/WalkthroughForm'
import { frontPageSearch, showsNewFrontPage } from '@/lib/front-page'
import { PRODUCT_NAME } from '@/lib/product'

export function generateMetadata(): Metadata {
  const request = headers()
  if (!showsNewFrontPage(request)) return frontPageSearch(request, '/trial')
  const icon = '/brand/capitol/arx-capitol-favicon'
  return {
    title: `Book a walkthrough: ${PRODUCT_NAME}`,
    ...frontPageSearch(request, '/trial'),
    icons: { icon: [{ url: `${icon}.svg`, type: 'image/svg+xml' }, { url: `${icon}-32.png`, sizes: '32x32', type: 'image/png' }], apple: [{ url: `${icon}-180.png`, sizes: '180x180', type: 'image/png' }] },
  }
}

export default function TrialLayout({ children }: { children: ReactNode }) {
  return showsNewFrontPage(headers()) ? <WalkthroughForm /> : children
}
