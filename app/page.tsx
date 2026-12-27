/**
 * The public page that sells the product. Company addresses never get here: middleware sends their `/` to /today.
 * The page itself is components/landing/front.
 */
import type { Metadata, Viewport } from 'next'
import { headers } from 'next/headers'
import FrontPage from '@/components/landing/front/FrontPage'
import { hostnameFromHeader } from '@/lib/company-host'
import { PRODUCT_NAME } from '@/lib/product'

const title = `${PRODUCT_NAME}: CRM for contractors`
const description =
  'CRM for lawn and landscape, exterior cleaning, service trades, home building and roofing companies. Every job, from first call to final invoice.'
const ICON = '/brand/capitol/arx-capitol-favicon'
const image = { url: '/brand/share-card.png', width: 1200, height: 630, alt: title }

export function generateMetadata(): Metadata {
  const host = hostnameFromHeader(headers().get('host'))
  return {
    title,
    description,
    robots: { index: true, follow: true },
    // The product's own tab icon on this page (the app's icons in public/ are a company's, and stay as they are).
    icons: {
      icon: [
        { url: `${ICON}.svg`, type: 'image/svg+xml' },
        ...[16, 32, 48].map((n) => ({ url: `${ICON}-${n}.png`, sizes: `${n}x${n}`, type: 'image/png' })),
      ],
      apple: [{ url: `${ICON}-180.png`, sizes: '180x180', type: 'image/png' }],
    },
    // Share images need a full address: the one this request came in on (no host is written into the code).
    ...(host ? { metadataBase: new URL(`https://${host}`) } : {}),
    openGraph: { type: 'website', siteName: PRODUCT_NAME, title, description, images: [image] },
    twitter: { card: 'summary_large_image', title, description, images: [image.url] },
  }
}

export const viewport: Viewport = {
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
  themeColor: '#0a0a0a',
}

export default function Home() {
  return <FrontPage />
}
