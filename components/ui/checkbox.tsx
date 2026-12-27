import * as React from 'react'

import { cn } from '@/lib/cn'

/** One checkbox size for settings cards (24px, never squeezed by long text next to it in a flex row). */
export const Checkbox = React.forwardRef<HTMLInputElement, Omit<React.InputHTMLAttributes<HTMLInputElement>, 'type'>>(({ className, ...p }, ref) => (
  <input ref={ref} type="checkbox" className={cn('h-6 w-6 shrink-0 accent-[var(--theme-accent-ink,#2c2c2a)]', className)} {...p} />
))
Checkbox.displayName = 'Checkbox'
