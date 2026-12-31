import type { Metadata } from 'next'
import { headers } from 'next/headers'
import { notFound } from 'next/navigation'

import { isHqHost } from '@/lib/hq/host'
import { PRODUCT_ICONS, PRODUCT_NAME } from '@/lib/product'

export const dynamic = 'force-dynamic'

/** Any other address: a plain "not found", before a word of HQ (its title included) is sent. */
export async function generateMetadata(): Promise<Metadata> {
  if (!isHqHost(headers().get('host'))) notFound()
  return { title: `${PRODUCT_NAME} HQ`, icons: PRODUCT_ICONS, robots: { index: false, follow: false } }
}

/** Who may come in is asked by each page itself (lib/hq/access.ts): a layout does not run again on every move between pages. */
export default function HqLayout({ children }: { children: React.ReactNode }) {
  if (!isHqHost(headers().get('host'))) notFound()
  return children
}
