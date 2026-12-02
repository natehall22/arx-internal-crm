'use client'

import { useEffect, useRef, useState } from 'react'

/** A small "More" menu for the Customer File header's less-used actions. Children stay mounted while closed (a dialog opened from one keeps its state). */
export default function HeaderMore({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const box = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const away = (e: PointerEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', away)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', away); document.removeEventListener('keydown', esc) }
  }, [open])
  return (
    <div ref={box} className="relative">
      <button type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)} className="inline-flex h-11 min-w-[44px] items-center justify-center rounded-lg border border-gray-300 bg-white px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50">
        More
      </button>
      <div role="menu" className={`${open ? '' : 'hidden'} absolute right-0 z-20 mt-1 min-w-[12rem] rounded-lg border border-gray-300 bg-white py-1 shadow-lg`} onClick={() => setOpen(false)}>
        {children}
      </div>
    </div>
  )
}
