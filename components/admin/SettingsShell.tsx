import * as React from 'react'

import SettingsBackLink from '@/components/admin/SettingsBackLink'
import { Card } from '@/components/ui/card'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell, type PageWidth } from '@/components/ui/page-shell'
import { cn } from '@/lib/cn'

/**
 * The one Settings page layout: back link top left, title with one line under it, the main button right of the title,
 * 24px between sections. Built from the app's page frame (PageShell) and title (PageHeader).
 */
export default function SettingsShell({ title, subtitle, primary, actions, width = 'detail', back, children }: {
  title: React.ReactNode
  subtitle?: string
  primary?: React.ReactNode
  actions?: React.ReactNode
  width?: PageWidth
  /** A nested page's real parent (default: Settings). */
  back?: { href: string; label: string }
  children: React.ReactNode
}) {
  return (
    <PageShell width={width} className="gap-6 sm:gap-6">
      <div>
        <SettingsBackLink {...back} />
        <PageHeader title={title} subtitle={subtitle} actions={actions} primary={primary} className="pb-0" />
      </div>
      {children}
    </PageShell>
  )
}

/** A white section box: 20px title, 24px padding (16 on a phone), 16px inside. */
export function SettingsSection({ title, description, action, className, children, ...props }: Omit<React.HTMLAttributes<HTMLDivElement>, 'title'> & {
  title?: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
}) {
  return (
    <Card className={cn('flex min-w-0 flex-col gap-4 p-4 sm:p-6', className)} {...props}>
      {title || action ? (
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="min-w-0">
            {title ? <h2 className="look-card-title text-xl font-semibold text-ink">{title}</h2> : null}
            {description ? <p className="mt-1 text-ui-sm text-ink">{description}</p> : null}
          </div>
          {action}
        </div>
      ) : null}
      {children}
    </Card>
  )
}
