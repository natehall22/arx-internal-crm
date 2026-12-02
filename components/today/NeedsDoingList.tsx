import Link from 'next/link'

import { Badge } from '@/components/ui/badge'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { ReminderDoneButton } from '@/components/reminders/ReminderDoneButton'
import { ReminderVisitButton } from '@/components/reminders/ReminderVisitButton'
import { NEEDS_GROUP_AFTER, type NeedsItem, type NeedsSeverity, type TodayNeeds } from '@/lib/needs-doing-pure'

const SEVERITY_TEXT: Record<NeedsSeverity, string> = { blocks_pay: 'Blocks pay', late: 'Late', today: 'Today', soon: 'Soon' }
const SEVERITY_TONE: Record<NeedsSeverity, 'danger' | 'warning' | 'neutral' | 'info'> = { blocks_pay: 'danger', late: 'warning', today: 'neutral', soon: 'info' }

function NeedRow({ item, showGroup }: { item: NeedsItem; showGroup: boolean }) {
  const q = item.queueItem
  const body = (
    <>
      <span className="flex flex-wrap items-center gap-2">
        <span className="font-semibold text-ink">{item.title}</span>
        {item.severity !== 'today' && item.kind !== 'failed' ? <Badge tone={SEVERITY_TONE[item.severity]}>{SEVERITY_TEXT[item.severity]}</Badge> : null}
        {showGroup && item.group ? <span className="text-ui-sm text-ink-muted">{item.group}</span> : null}
      </span>
      {item.detail ? <span className="text-ui-sm text-ink-muted">{item.detail}</span> : null}
    </>
  )
  return (
    <li className={item.action?.reminderId ? 'flex flex-wrap items-center gap-2' : undefined}>
      {item.action?.href ? (
        <Link href={item.action.href} className="flex min-h-tap min-w-0 flex-1 flex-col justify-center py-2 hover:bg-surface-subtle">{body}</Link>
      ) : (
        <div className="flex min-h-tap min-w-0 flex-1 flex-col justify-center py-2">{body}</div>
      )}
      {item.action?.reminderId && q?.visit ? <ReminderVisitButton reminderId={item.action.reminderId} {...q.visit} /> : null}
      {item.action?.reminderId ? <ReminderDoneButton id={item.action.reminderId} /> : null}
    </li>
  )
}

/**
 * Today's ONE ranked list (design-main-pages.md §1): most urgent first, one action per row. A short list is flat; past
 * NEEDS_GROUP_AFTER rows it gets a heading per queue (groups ordered by their most urgent row). A queue that could not load
 * is its own "couldn't load" row. Replaces the grid of equal-weight queue cards.
 */
export function NeedsDoingList({ needs, empty }: { needs: TodayNeeds; empty?: React.ReactNode }) {
  const { items, more, upcoming } = needs
  if (items.length === 0 && upcoming.length === 0 && more.length === 0) return empty ? <>{empty}</> : null
  const grouped = items.length > NEEDS_GROUP_AFTER
  const groups = grouped ? Array.from(items.reduce((m, i) => m.set(i.group ?? '', [...(m.get(i.group ?? '') ?? []), i]), new Map<string, NeedsItem[]>())) : []
  return (
    <section aria-label="Needs doing" className="flex flex-col gap-3">
      <h2 className="text-ui-lg font-semibold text-ink">Needs doing</h2>
      {grouped ? (
        groups.map(([name, rows]) => (
          <Card key={name}>
            <CardHeader>
              <CardTitle>{name}</CardTitle>
              <Badge tone="warning">{rows.length + (more.find((m) => m.group === name)?.count ?? 0)}</Badge>
            </CardHeader>
            <CardContent>
              <ul className="divide-y divide-surface-line">{rows.map((i) => <NeedRow key={i.key} item={i} showGroup={false} />)}</ul>
              <MoreLine more={more} group={name} />
            </CardContent>
          </Card>
        ))
      ) : (
        <Card>
          <CardContent>
            <ul className="divide-y divide-surface-line">{items.map((i) => <NeedRow key={i.key} item={i} showGroup />)}</ul>
            {more.map((m) => <MoreLine key={m.group} more={more} group={m.group} />)}
          </CardContent>
        </Card>
      )}
      {upcoming.length > 0 ? (
        <details>
          <summary className="min-h-tap cursor-pointer py-2 text-ui-sm font-semibold text-ink">Upcoming ({upcoming.length})</summary>
          <ul className="divide-y divide-surface-line">{upcoming.map((i) => <NeedRow key={i.key} item={i} showGroup />)}</ul>
        </details>
      ) : null}
    </section>
  )
}

function MoreLine({ more, group }: { more: TodayNeeds['more']; group: string }) {
  const m = more.find((x) => x.group === group)
  return m ? <p className="pt-2 text-ui-sm text-ink-muted">+ {m.count} more in {group}</p> : null
}
