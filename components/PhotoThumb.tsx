'use client'

import { useState } from 'react'

/**
 * A photo in a list or grid: the small preview when there is one, else the full picture; lazy either way. A preview that
 * will not load (link expired, file gone) falls back to the full picture, so a grid never shows a broken image. The first
 * preview link is kept: a reloaded list signs new links, and swapping them in would download every preview again.
 */
export default function PhotoThumb({ preview, full, alt, className }: { preview?: string | null; full: string; alt: string; className?: string }) {
  const [held] = useState(preview || null)
  const [failed, setFailed] = useState<string[]>([])
  const src = [held, preview].find((u): u is string => !!u && !failed.includes(u)) ?? full
  // eslint-disable-next-line @next/next/no-img-element -- signed private file, not an optimizable asset
  return <img src={src} alt={alt} loading="lazy" decoding="async" className={className} onError={src === full ? undefined : () => setFailed((f) => [...f, src])} />
}
