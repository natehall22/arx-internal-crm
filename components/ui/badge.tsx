import * as React from 'react'

import { cn } from '@/lib/cn'
import { statusMeta, statusPillClass, TONE_CLASS, type StatusDomain, type StatusTone } from '@/lib/status'

export function Badge({ tone = 'neutral', className, ...props }: React.HTMLAttributes<HTMLSpanElement> & { tone?: StatusTone }) {
  return (
    <span
      className={cn('inline-flex min-h-7 items-center gap-1.5 rounded-[8px] px-2.5 py-0.5 text-ui-sm font-medium before:h-1.5 before:w-1.5 before:shrink-0 before:rounded-full before:bg-current', TONE_CLASS[tone], className)}
      {...props}
    />
  )
}

/** The status pill: label and color come from lib/status.ts only. */
export function StatusPill({ domain, value, className, label: word }: { domain: StatusDomain; value: string | null | undefined; className?: string; /** A record whose stored status reads under another word (an online approval is "Approved", not "Signed"). */ label?: string }) {
  const { label, tone } = statusMeta(domain, value)
  return <Badge tone={tone} className={cn(statusPillClass(domain, value), className)}>{word ?? label}</Badge>
}
