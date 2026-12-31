import Link from 'next/link'

import ProductLogo from '@/components/ProductLogo'
import { Button } from '@/components/ui/button'

/**
 * HQ's page frame: the product's logo, two places to go, sign out. Never the company menu (components/Nav.tsx): HQ is no company. The colors
 * are the CRM's own look, set for this address in lib/company-look-server.ts.
 */
export default function HqShell({ at, newPeople = 0, children }: { at: 'home' | 'people'; newPeople?: number; children: React.ReactNode }) {
  const tab = (href: string, label: string, on: boolean) => (
    <Link href={href} aria-current={on ? 'page' : undefined} className={`inline-flex min-h-tap items-center border-b-2 px-3 text-ui-base text-ink ${on ? 'font-semibold' : 'border-transparent font-medium'}`}>
      {label}
    </Link>
  )
  return (
    <div className="min-h-screen bg-surface-subtle text-ink">
      <header className="look-topbar bg-surface">
        <div className="look-toptabs mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-x-2 px-4 pt-3 sm:px-6">
          <Link href="/hq" className="inline-flex min-h-tap items-center gap-2 text-ui-lg font-semibold text-ink">
            <ProductLogo surface="page" className="h-7 max-[359px]:h-6" /> HQ
          </Link>
          <form method="POST" action="/api/hq/logout">
            <Button type="submit" variant="ghost" size="sm" className="px-1">Sign out</Button>
          </form>
          <nav aria-label="HQ" className="-mx-3 flex w-full">
            {tab('/hq', 'Customers', at === 'home')}
            {tab('/hq/people', newPeople > 0 ? `New people (${newPeople})` : 'New people', at === 'people')}
          </nav>
        </div>
      </header>
      <main className="mx-auto flex max-w-5xl flex-col gap-5 px-4 pb-12 pt-5 sm:px-6">{children}</main>
    </div>
  )
}

/** Shown while the lists have not been made (migration 202612300900): what works, what waits. */
export function NotSetUp() {
  return (
    <p role="status" data-tint="gold" className="look-card rounded-card border border-surface-line bg-surface p-4 text-ui-base text-ink">
      <strong>HQ is not set up yet.</strong> You can see each company below. Calls, notes, prices and new people start once HQ&rsquo;s lists are made.
    </p>
  )
}
