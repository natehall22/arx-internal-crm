import * as React from 'react'

import { cn } from '@/lib/cn'

/** Nothing here yet: says what will appear, and the one button that starts it. `icon` = a lucide icon in a soft chip. */
export function EmptyState({ title, body, action, icon, className }: { title: string; body?: string; action?: React.ReactNode; icon?: React.ReactNode; className?: string }) {
  return (
    <div className={cn('ui-empty flex flex-col items-center gap-2 rounded-card border border-surface-line bg-surface px-6 py-12 text-center shadow-card', className)}>
      {icon ? <span aria-hidden="true" className="mb-2 inline-flex h-12 w-12 items-center justify-center rounded-box bg-accent-soft text-accent">{icon}</span> : null}
      <p className="text-balance text-ui-lg font-semibold text-ink">{title}</p>
      {body ? <p className="max-w-sm text-pretty text-ui-base text-ink-muted">{body}</p> : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  )
}
