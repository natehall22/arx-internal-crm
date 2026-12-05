'use client'

import * as React from 'react'
import Link from 'next/link'

import { PhotoBanner } from '@/components/ui/photo-banner'
import { Badge, Button, Card, CardContent, CardHeader, CardTitle } from '@/components/ui'
import NewCustomerPlan from '@/components/service-plans/NewCustomerPlan'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import { packageQuotable } from '@/lib/quotes/package-quote'
import { includedSummary, packagePrice } from '@/lib/service-packages'
import type { ServicePlanTemplate } from '@/lib/service-plans'

type Load = { ready: boolean; canEdit: boolean; templates: ServicePlanTemplate[] }

/**
 * Settings → Jobs & plans → Packages: the annual membership packages (plan templates that carry included services) as cards —
 * name, price a month, term, short description. A card opens the full-page editor (/admin/packages/<id>). Data: the same
 * /api/admin/service-plan-templates every template uses; nothing here is a second store.
 */
export default function PackagesCard() {
  const features = useOrgFeatures()
  // Quote = the existing "New customer" sheet (who and where, then lead -> deal -> quote builder), with this package carried through to the builder.
  const startRef = React.useRef<(() => void) | null>(null)
  const [quoteFor, setQuoteFor] = React.useState<{ id: string } | null>(null)
  React.useEffect(() => {
    if (quoteFor) startRef.current?.()
  }, [quoteFor])
  const [data, setData] = React.useState<Load | null>(null)
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => {
    void (async () => {
      const res = await fetch('/api/admin/service-plan-templates', { cache: 'no-store' }).catch(() => null)
      if (!res || !res.ok) return setFailed(true)
      setData((await res.json()) as Load)
    })()
  }, [])
  if (failed) return <p className="text-ui-base text-ink">Packages couldn’t load. Refresh to try again.</p>
  if (!data) return null
  const packages = data.templates.filter((t) => (t.included_services?.length ?? 0) > 0)
  return (
    <Card>
      <NewCustomerPlan hideTrigger startRef={startRef} planTemplate={quoteFor?.id ?? null} />
      <CardHeader>
        <CardTitle>Membership packages</CardTitle>
        {data.ready && data.canEdit ? (
          <Link href="/admin/packages/new">
            <Button size="sm">+ Add package</Button>
          </Link>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {!data.ready ? <p className="text-ui-base text-ink">Packages turn on once the database update for them is applied.</p> : null}
        <p className="text-ui-base text-ink">Annual memberships: one flat monthly price for a list of included services. Sell one like any plan; it makes the visits for you.</p>
        {packages.length === 0 ? (
          <p className="text-ui-base text-ink">No packages yet.</p>
        ) : (
          // One column on a phone, 2-3 across on a desktop; every card the same height (the buttons sit at the bottom).
          <ul className="grid grid-cols-1 items-stretch gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {packages.map((t) => {
              const price = packagePrice(t)
              const included = includedSummary(t.included_services)
              return (
                <li key={t.id} className="flex flex-col overflow-hidden rounded-ui border border-surface-line bg-surface">
                  {t.image_url ? <PhotoBanner src={t.image_url} alt={t.name} /> : null}
                  <div className="flex flex-1 flex-col gap-1 p-4">
                    <p className="break-words text-ui-lg font-semibold text-ink">
                      {t.name} {!t.active ? <Badge>Not offered</Badge> : null}
                    </p>
                    <p className="text-3xl font-bold text-ink">{price != null ? `$${price.toLocaleString('en-US')}` : 'No price'}<span className="text-ui-base font-normal"> /mo</span></p>
                    <p className="text-ui-sm text-ink">{t.term_months ?? 12} month term</p>
                    {t.description ? <p className="break-words text-ui-base text-ink">{t.description}</p> : null}
                    {included ? <p className="break-words text-ui-sm font-semibold text-ink">{included}</p> : null}
                    <div className="mt-auto flex flex-wrap gap-2 pt-3">
                      {packageQuotable(t, features) ? (
                        <Button className="flex-1" onClick={() => setQuoteFor({ id: t.id })}>Quote</Button>
                      ) : null}
                      <Button asChild variant="secondary" className="flex-1">
                        <Link href={`/admin/packages/${t.id}`}>Edit</Link>
                      </Button>
                    </div>
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
