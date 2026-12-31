'use client'

/**
 * Category colors with symbols (one company switch, lib/company-look.ts `softColorsOn`). The root layout says whether it is on;
 * off (and in any tree with no provider) every reader below answers as if it did not exist, so the markup is unchanged.
 */
import { createContext, useContext, type ReactNode } from 'react'
import { AlertTriangle, CalendarCheck, CheckCircle2, CircleDollarSign, Clock, FileText, Hammer, Sun, type LucideIcon } from 'lucide-react'

import { cn } from '@/lib/cn'
import type { Meaning } from '@/lib/company-look'

const BoxColorsContext = createContext(false)

export function BoxColorsProvider({ on, children }: { on: boolean; children: ReactNode }) {
  return <BoxColorsContext.Provider value={on}>{children}</BoxColorsContext.Provider>
}

export const useBoxColors = () => useContext(BoxColorsContext)

const SYMBOLS: Record<Meaning, LucideIcon | null> = {
  booked: CalendarCheck, today: Sun, progress: Hammer, done: CheckCircle2, waiting: Clock, owed: CircleDollarSign,
  contract: FileText, sales: FileText, profit: FileText, late: AlertTriangle, other: null,
}

/** The symbol before a box's name: the same meaning as its color. `calm` = nothing late (zero): no red. */
export function BoxSymbol({ meaning, calm = false }: { meaning: Meaning; calm?: boolean }) {
  const Icon = SYMBOLS[meaning]
  if (!Icon) return null
  return <Icon aria-hidden="true" data-symbol={meaning} className={cn('h-5 w-5 shrink-0 print:hidden', meaning === 'late' && !calm ? 'text-red-800' : 'text-ink')} strokeWidth={1.9} />
}

/** A box's name with its symbol in front. No meaning, or switched off = the name exactly as given. */
export function Named({ meaning, calm, children }: { meaning: Meaning | null; calm?: boolean; children: ReactNode }) {
  const on = useBoxColors()
  if (!on || !meaning || !SYMBOLS[meaning]) return <>{children}</>
  return (
    <span className="flex min-w-0 items-center gap-1.5">
      <BoxSymbol meaning={meaning} calm={calm} />
      <span className="min-w-0">{children}</span>
    </span>
  )
}
