'use client'

/** A small drawn trophy for places with no photo (a prize without a picture, an empty list). Colors come from the company's look. */
import { useId } from 'react'

export function Trophy({ className }: { className?: string }) {
  const metal = `cup-${useId().replace(/:/g, '')}`
  const fill = `url(#${metal})`
  return (
    <svg aria-hidden="true" focusable="false" viewBox="0 0 100 112" className={`sisu-vars ${className ?? ''}`}>
      <defs>
        <linearGradient id={metal} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0" style={{ stopColor: 'var(--sisu-metal-light)' }} />
          <stop offset="0.45" style={{ stopColor: 'var(--sisu-glow)' }} />
          <stop offset="1" style={{ stopColor: 'var(--sisu-metal-deep)' }} />
        </linearGradient>
      </defs>
      <path d="M22 14H8c0 22 9 33 24 34l-3-8c-9-3-13-9-13-18h8zM78 14h14c0 22-9 33-24 34l3-8c9-3 13-9 13-18h-8z" fill={fill} />
      <path d="M20 6h60v24c0 20-13 34-30 34S20 50 20 30z" fill={fill} />
      <rect x="17" y="2" width="66" height="9" rx="4" fill={fill} />
      <path d="M27 14h9v18c0 9 3 16 8 21-11-4-17-13-17-25z" fill="#fff" fillOpacity="0.55" />
      <path d="M43 62h14l3 22H40z" fill={fill} />
      <rect x="31" y="83" width="38" height="8" rx="3" fill={fill} />
      <rect x="24" y="90" width="52" height="20" rx="4" style={{ fill: 'var(--sisu-night)' }} />
      <rect x="37" y="97" width="26" height="7" rx="2" fill={fill} />
      <path d="M50 19l5 10 11 1.500-8 7.500 2 11-10-5.500-10 5.500 2-11-8-7.500 11-1.500z" style={{ fill: 'var(--sisu-night)' }} fillOpacity="0.28" />
    </svg>
  )
}
