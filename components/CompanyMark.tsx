'use client'

import * as React from 'react'

/**
 * The company's own mark at the top of every customer-facing page (portal, pay, selections, quotes): the ONE place that decides logo vs name.
 * A logo already carries the company name, so with a logo ONLY the logo shows (its alt text keeps the name for screen readers); the name is
 * text only when there is no logo, or when the logo fails to load (then the name takes its place). Both come from the company's own brand,
 * never a literal. A small client component so the server-rendered portal shell can stay a server component.
 */
export default function CompanyMark({ name, logoHref, className = '' }: { name: string; logoHref: string | null | undefined; className?: string }) {
  const [failed, setFailed] = React.useState<string | null>(null)
  if (logoHref && failed !== logoHref) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={logoHref} alt={name} onError={() => setFailed(logoHref)} className={`h-12 w-auto max-w-[200px] min-w-0 object-contain sm:h-14 ${className}`.trim()} />
  }
  return name ? <span className={`truncate text-lg font-semibold text-[#2c2c2a] ${className}`.trim()}>{name}</span> : null
}
