import { format } from 'date-fns'
import { ArrowRight } from 'lucide-react'
import Link from 'next/link'
import { Fragment } from 'react'

import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { EmptyState } from '@/components/ui/empty-state'
import { PageHeader } from '@/components/ui/page-header'
import UpdatePicture from '@/components/whats-new/UpdatePicture'
import { PRODUCT_NAME } from '@/lib/product'
import { FIRST_UPDATES, KIND_LABEL, tabHref, UPDATE_TABS, updatesOnTab, type ProductUpdate, type UpdateTab } from '@/lib/product-updates'
import { parseDateValue } from '@/lib/timezone'
import { cn } from '@/lib/cn'
import { SIGN_IN_PARAM } from '@/lib/whats-new-landing'

/**
 * The What's new page body: tabs by address, the company's current announcement for this role, then one card per product update
 * this person can open (the newest one large). The server has already filtered `updates`.
 */
export default function WhatsNewView({
  updates,
  tab,
  older,
  announcement,
  base,
  fromSignIn = false,
}: {
  updates: ProductUpdate[]
  tab: UpdateTab
  older: boolean
  announcement: { title: string; lines: string[] } | null
  /** The address the tabs stay on (the phone-test harness has its own; the app leaves it out). */
  base?: string
  /** Sign-in brought them here: offer the way on. */
  fromSignIn?: boolean
}) {
  const onTab = updatesOnTab(updates, tab)
  const shown = older ? onTab : onTab.slice(0, FIRST_UPDATES)
  const href = (t: UpdateTab, all = false) => {
    const to = tabHref(t, all, base)
    return fromSignIn ? `${to}${to.includes('?') ? '&' : '?'}from=${SIGN_IN_PARAM}` : to
  }
  const month = (u: ProductUpdate) => format(parseDateValue(u.date), 'MMMM yyyy')
  return (
    <>
      <PageHeader
        title="What's new"
        subtitle={`The latest improvements to ${PRODUCT_NAME}.`}
        className="pb-0"
        primary={fromSignIn ? (
          <Button asChild size="lg" className="max-sm:w-full">
            <Link href="/today">Go to Today <ArrowRight className="h-5 w-5" aria-hidden /></Link>
          </Button>
        ) : undefined}
      />
      <nav aria-label="Kind of update" className="flex border-b border-surface-line">
        {UPDATE_TABS.map((t) => (
          <Link
            key={t.key}
            href={href(t.key)}
            scroll={false}
            aria-current={tab === t.key ? 'page' : undefined}
            className={cn(
              'inline-flex min-h-tap items-center whitespace-nowrap border-b-2 px-1 text-ui-sm text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent min-[360px]:px-3 sm:px-4',
              tab === t.key ? 'font-bold [border-bottom-color:var(--theme-accent-ink,var(--theme-accent,#6a6119))]' : 'border-transparent font-medium'
            )}
          >
            {t.label}
          </Link>
        ))}
      </nav>

      {announcement && tab === 'all' ? (
        <Card className="p-4 sm:p-5" data-testid="company-announcement">
          <p className="text-ui-sm font-semibold text-ink">From your company</p>
          <h2 className="mt-1 break-words text-ui-lg font-bold text-ink">{announcement.title}</h2>
          <ul className="m-0 mt-1 list-disc space-y-1 pl-5 text-ui-base text-ink">
            {announcement.lines.map((l, i) => <li key={i} className="break-words">{l}</li>)}
          </ul>
        </Card>
      ) : null}

      {shown.length === 0 ? (
        <EmptyState title={UPDATE_TABS.find((t) => t.key === tab)!.empty} />
      ) : (
        shown.map((u, i) => (
          <Fragment key={u.id}>
            {/* Older updates sit under their month; the first of them is named even when the month has not changed. */}
            {i > 0 && (i === FIRST_UPDATES || month(u) !== month(shown[i - 1])) ? <h2 className="mt-2 text-ui-section font-semibold text-ink">{month(u)}</h2> : null}
            <UpdateCard update={u} featured={i === 0} />
          </Fragment>
        ))
      )}

      {shown.length < onTab.length ? (
        <Button asChild variant="secondary" className="self-center">
          <Link href={href(tab, true)} scroll={false}>Show older</Link>
        </Button>
      ) : null}
    </>
  )
}

function UpdateCard({ update: u, featured }: { update: ProductUpdate; featured: boolean }) {
  return (
    <Card
      data-testid="update-card"
      data-featured={featured || undefined}
      className={cn('grid grid-cols-1 items-center gap-4 lg:grid-cols-2 lg:gap-8', featured ? '!border-2 !border-[var(--theme-accent,#a8925a)] p-4 sm:p-7' : 'p-4 sm:p-5')}
    >
      <article className="min-w-0">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-ui-sm text-ink">
          <time dateTime={u.date}>{format(parseDateValue(u.date), 'MMMM d, yyyy')}</time>
          <span className="rounded-ui bg-accent-soft px-2.5 py-1 font-semibold">{KIND_LABEL[u.kind]}</span>
        </div>
        <h2 className={cn('mt-3 text-balance font-bold text-ink', featured ? 'text-ui-title sm:text-4xl' : 'text-ui-lg sm:text-2xl')}>{u.headline}</h2>
        <p className={cn('mt-2 text-pretty text-ink', featured ? 'text-ui-lg' : 'text-ui-base')}>{u.sentence}</p>
        {featured ? (
          <Button asChild size="lg" className="mt-4">
            <Link href={u.href} prefetch={false}>{u.linkLabel} <ArrowRight className="h-5 w-5" aria-hidden /></Link>
          </Button>
        ) : (
          <Link href={u.href} prefetch={false} className="mt-1 inline-flex min-h-tap items-center gap-1.5 rounded-ui text-ui-base font-semibold text-accent underline underline-offset-4 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
            {u.linkLabel} <ArrowRight className="h-4 w-4" aria-hidden />
          </Link>
        )}
      </article>
      <div className={cn('w-full min-w-0', featured ? '' : 'lg:max-w-md lg:justify-self-end')}>
        <UpdatePicture picture={u.picture} large={featured} />
      </div>
    </Card>
  )
}
