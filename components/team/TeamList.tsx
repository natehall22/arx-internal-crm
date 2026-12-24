import Link from 'next/link'
import type { ReactNode } from 'react'

import { Card } from '@/components/ui/card'
import { cn } from '@/lib/cn'
import { initialsOf, type TeamStatusTone } from '@/lib/team-status'
import type { TeamPerson } from '@/lib/team-status-server'

export const TEAM_TONE: Record<TeamStatusTone, string> = { green: 'text-green-800', amber: 'text-amber-900', blue: 'text-blue-800', red: 'text-red-800', muted: 'text-ink-muted' }

/** Dark enough for white initials (4.5:1 or better). */
const TINTS = ['bg-blue-700', 'bg-emerald-700', 'bg-amber-700', 'bg-purple-700', 'bg-rose-700', 'bg-teal-700', 'bg-indigo-700', 'bg-slate-700']
const SIZES = { sm: 'h-9 w-9 text-ui-sm', md: 'h-11 w-11 text-ui-base', xl: 'h-20 w-20 text-2xl' }

/** The same id always gets the same color. */
export function avatarTint(key: string): string {
  let h = 0
  for (let i = 0; i < key.length; i++) h = (h * 31 + key.charCodeAt(i)) >>> 0
  return TINTS[h % TINTS.length]
}

/** Initials, or a glyph for a company or crew. `tintKey` = a per-record color (Directory); without it, the one dark disc. */
export function Avatar({ name, online, size, tintKey, glyph }: { name: string; online: boolean; size: keyof typeof SIZES; tintKey?: string; glyph?: ReactNode }) {
  return (
    <span className={cn('relative inline-flex shrink-0 items-center justify-center rounded-full font-bold', tintKey ? cn(avatarTint(tintKey), 'text-white') : 'bg-stone-800 text-amber-100', SIZES[size])}>
      {glyph ?? initialsOf(name)}
      {online ? <span aria-label="Screen open" title="Screen open" className="absolute -bottom-0.5 -right-0.5 h-3 w-3 rounded-full border-2 border-white bg-green-600" /> : null}
    </span>
  )
}

/** Who's where (lib/team-status.ts): Today's "Team right now" list (status only). Server-rendered; the page decides who may see it. */
export function TeamList({ people, limit, everyoneHref }: { people: TeamPerson[]; limit?: number; everyoneHref?: string }) {
  const shown = limit ? people.slice(0, limit) : people
  return (
    <section aria-label="Team right now">
      <Card className="px-4 py-2 sm:px-5">
      <div className="flex items-center justify-between">
        <h2 className="text-ui-lg font-semibold text-ink">Team right now</h2>
        {everyoneHref ? <Link href={everyoneHref} className="inline-flex min-h-tap items-center text-ui-sm font-semibold text-ink underline underline-offset-4">Everyone</Link> : null}
      </div>
      {shown.length === 0 ? <p className="py-2 text-ui-sm text-ink-muted">No one on the team yet.</p> : (
        <ul>
          {shown.map((p) => (
            <li key={p.userId} className="flex min-h-[52px] items-center gap-3 border-t border-surface-line py-1">
              <Avatar name={p.name} online={p.status.online} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate font-semibold text-ink">{p.name}{p.role ? <span className="font-normal text-ink-muted"> · {p.role}</span> : null}</p>
                <p className={cn('text-ui-sm font-semibold', TEAM_TONE[p.status.tone])}>{p.status.text}</p>
              </div>
            </li>
          ))}
        </ul>
      )}
      </Card>
    </section>
  )
}
