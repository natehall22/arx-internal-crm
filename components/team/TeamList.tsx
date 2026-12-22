import Link from 'next/link'

import { cn } from '@/lib/cn'
import { initialsOf, type TeamStatusTone } from '@/lib/team-status'
import type { TeamPerson } from '@/lib/team-status-server'

const TONE: Record<TeamStatusTone, string> = { green: 'text-green-800', amber: 'text-amber-900', blue: 'text-blue-800', red: 'text-red-800', muted: 'text-ink-muted' }

function Avatar({ name, online, size }: { name: string; online: boolean; size: 'sm' | 'md' }) {
  return (
    <span className={cn('relative inline-flex shrink-0 items-center justify-center rounded-full bg-stone-800 font-bold text-amber-100', size === 'md' ? 'h-11 w-11 text-ui-sm' : 'h-9 w-9 text-ui-sm')}>
      {initialsOf(name)}
      {online ? <span aria-label="Screen open" title="Screen open" className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white bg-green-600" /> : null}
    </span>
  )
}

/**
 * Who's where (lib/team-status.ts): `compact` = Today's "Team right now" list (status only), `grid` = the Team page's cards with
 * hours this week. Server-rendered; the page decides who may see it (`canViewTeamStatus`).
 */
export function TeamList({ people, variant, limit, everyoneHref }: { people: TeamPerson[]; variant: 'compact' | 'grid'; limit?: number; everyoneHref?: string }) {
  const shown = limit ? people.slice(0, limit) : people
  if (variant === 'compact') {
    return (
      <section aria-label="Team right now" className="rounded-ui border border-surface-line bg-surface px-4 py-2">
        <div className="flex items-center justify-between">
          <h2 className="text-ui-lg font-bold text-ink">Team right now</h2>
          {everyoneHref ? <Link href={everyoneHref} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-brand-800 hover:underline">Everyone</Link> : null}
        </div>
        {shown.length === 0 ? <p className="py-2 text-ui-sm text-ink-muted">No one on the team yet.</p> : (
          <ul>
            {shown.map((p) => (
              <li key={p.userId} className="flex min-h-[52px] items-center gap-3 border-t border-surface-line py-1">
                <Avatar name={p.name} online={p.status.online} size="sm" />
                <div className="min-w-0 flex-1">
                  <p className="truncate font-semibold text-ink">{p.name}{p.role ? <span className="font-normal text-ink-muted"> · {p.role}</span> : null}</p>
                  <p className={cn('text-ui-sm font-semibold', TONE[p.status.tone])}>{p.status.text}</p>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>
    )
  }
  return (
    <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
      {shown.map((p) => (
        <li key={p.userId} className={cn('flex flex-col gap-2 rounded-ui border bg-surface p-4', p.status.alert ? 'border-red-300' : 'border-surface-line')}>
          <div className="flex items-center gap-3">
            <Avatar name={p.name} online={p.status.online} size="md" />
            <div className="min-w-0 flex-1">
              <p className="truncate font-bold text-ink">{p.name}</p>
              {p.role ? <p className="text-ui-sm text-ink-muted">{p.role}</p> : null}
            </div>
          </div>
          <p className={cn('text-ui-sm font-semibold', TONE[p.status.tone])}>{p.status.text}</p>
          {p.hours !== null ? <p className="flex justify-between border-t border-surface-line pt-2 text-ui-sm text-ink-muted"><span>This week</span><b className="text-ink">{p.hours}</b></p> : null}
        </li>
      ))}
    </ul>
  )
}
