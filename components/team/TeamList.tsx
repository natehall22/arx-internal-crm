import { ChevronDown } from 'lucide-react'
import Link from 'next/link'
import type { ReactNode } from 'react'

import { Card } from '@/components/ui/card'
import { cn } from '@/lib/cn'
import { initialsOf, type TeamStatusTone } from '@/lib/team-status'
import type { TeamPerson } from '@/lib/team-status-server'

export const TEAM_TONE: Record<TeamStatusTone, string> = { green: 'text-green-800', amber: 'text-amber-900', blue: 'text-blue-800', red: 'text-red-800', muted: 'text-ink-muted' }

const SIZES = { sm: 'h-9 w-9 text-ui-sm', md: 'h-11 w-11 text-ui-base', xl: 'h-20 w-20 text-2xl' }

/** Initials on a soft accent circle (one calm color for everyone), or a glyph for a company or crew. */
export function Avatar({ name, online, idle, size, glyph, photo }: { name: string; /** Their photo's app address; the initials stay underneath, so one that does not load still shows who it is. */ photo?: string | null; online: boolean; /** The app is open but they are not working: a blue dot, never the working green. */ idle?: boolean; size: keyof typeof SIZES; glyph?: ReactNode }) {
  return (
    <span className={cn('look-avatar relative inline-flex shrink-0 items-center justify-center rounded-full bg-accent-soft font-semibold text-ink', SIZES[size])}>
      {glyph ?? <span>{initialsOf(name)}</span>}
      {photo ? <img src={photo} alt="" loading="lazy" className="absolute inset-0 h-full w-full rounded-full object-cover" /> : null}
      {online ? <span aria-label="Screen open" title="Screen open" className={cn('absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-surface', idle ? 'bg-blue-600' : 'bg-green-600')} /> : null}
    </span>
  )
}

function Row({ p }: { p: TeamPerson }) {
  return (
    <li className="flex min-h-[52px] items-center gap-3 border-t border-surface-line py-1">
      <Avatar name={p.name} online={p.status.online} idle={p.status.tier === 'online'} size="sm" />
      <div className="min-w-0 flex-1">
        <p className="truncate font-semibold text-ink">{p.name}{p.role ? <span className="font-normal text-ink"> · {p.role}</span> : null}</p>
        <p className={cn('text-ui-sm font-semibold', TEAM_TONE[p.status.tone])}>{p.status.text}</p>
      </div>
    </li>
  )
}

/**
 * Who's where (lib/team-status.ts): Today's "Team right now" list (status only). Server-rendered; the page decides who may see it.
 * Whoever is working or active shows first (up to `limit`); everyone with no recent activity (no running clock or appointment, and no knock, clock-out or open app in the last hour) is one closed row that opens.
 */
export function TeamList({ people, limit, everyoneHref }: { people: TeamPerson[]; limit?: number; everyoneHref?: string }) {
  const on = people.filter((p) => p.status.tier !== 'offline')
  const off = people.filter((p) => p.status.tier === 'offline')
  const shown = limit ? on.slice(0, limit) : on
  return (
    <section aria-label="Team right now">
      <Card className="px-4 py-2 sm:px-5">
      <div className="flex items-center justify-between">
        <h2 className="text-ui-lg font-semibold text-ink">Team right now</h2>
        {everyoneHref ? <Link href={everyoneHref} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4">Everyone</Link> : null}
      </div>
      {people.length === 0 ? <p className="py-2 text-ui-sm text-ink-muted">No one on the team yet.</p> : null}
      {shown.length ? <ul>{shown.map((p) => <Row key={p.userId} p={p} />)}</ul> : null}
      {off.length ? (
        <details className="group border-t border-surface-line" data-team-off>
          <summary className="flex min-h-[52px] cursor-pointer list-none items-center gap-3 font-semibold text-ink [&::-webkit-details-marker]:hidden">
            <span className="flex-1">{off.length} with no recent activity</span>
            <ChevronDown aria-hidden="true" className="h-5 w-5 text-ink-muted group-open:rotate-180" strokeWidth={1.75} />
          </summary>
          <ul>{off.map((p) => <Row key={p.userId} p={p} />)}</ul>
        </details>
      ) : null}
      </Card>
    </section>
  )
}
