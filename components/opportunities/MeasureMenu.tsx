'use client'

import { MoreMenu } from '@/components/ui/more-menu'
import { buttonVariants } from '@/components/ui/button'

/** The Customer File's one "Measure roof" button: a list when the deal can also measure the walls, else the link itself. */
export default function MeasureMenu({ roofHref, exteriorHref }: { roofHref: string | null; exteriorHref: string | null }) {
  // Only drawn with the roofMeasure switch on (OpportunityView).
  if (roofHref && exteriorHref) {
    // roofing-ok: behind the roofMeasure feature switch
    return <MoreMenu label="Measure roof" items={[{ key: 'roof', label: 'Roof', href: roofHref }, { key: 'exterior', label: 'Exterior walls', href: exteriorHref }]} />
  }
  const href = roofHref ?? exteriorHref
  if (!href) return null
  // roofing-ok: behind the roofMeasure feature switch
  return <a href={href} className={buttonVariants({ variant: 'secondary' })}>{roofHref ? 'Measure roof' : 'Measure exterior'}</a>
}
