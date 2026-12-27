'use client'

import { useState } from 'react'
import { ChevronRight } from 'lucide-react'

/** On a phone what is inside stays folded behind one button; from lg it is simply there. */
export default function PhoneFold({ label, children }: { label: string; children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  return (
    <>
      <button type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="look-card flex min-h-12 w-full items-center gap-3 rounded-card border border-surface-line bg-surface px-4 py-2 text-left shadow-card lg:hidden">
        <span className="look-card-title min-w-0 flex-1 text-ui-section font-semibold text-ink">{label}</span>
        <ChevronRight aria-hidden="true" className={`h-5 w-5 shrink-0 text-ink transition-transform ${open ? 'rotate-90' : ''}`} strokeWidth={1.75} />
      </button>
      <div className={`space-y-4 ${open ? '' : 'max-lg:hidden'}`}>{children}</div>
    </>
  )
}
