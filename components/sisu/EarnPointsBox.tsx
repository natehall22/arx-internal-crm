'use client'

import Link from 'next/link'

import { card, linkBtn, pts, shortDate } from '@/components/sisu/store-shared'
import type { EarnContest } from '@/lib/sisu-store-db'
import type { EarnInfo } from '@/lib/sisu-work-points-db'

/** "How you earn points": the one explanation, on My Sisu and in the prize store. Display only; the server worked it out. */
export default function EarnPointsBox({ work, earn, earnTop = 0, timeZone, balance }: { work?: EarnInfo | null; earn: EarnContest[]; earnTop?: number; timeZone?: string; /** My Sisu: the person's own points. The store shows them above. */ balance?: { available: number; held: number } | null }) {
  const on = !!work?.on
  return (
    <section aria-label="How you earn points" className={`${card} text-ink`}>
      {balance ? (
        <div className="mb-3 border-b border-surface-line pb-3">
          <div className="flex items-center justify-between gap-3">
            <p className="whitespace-nowrap text-base"><span className="text-2xl font-bold tabular-nums">{pts(balance.available)}</span> points</p>
            <Link href="/sisu/store" className={`${linkBtn} inline-flex shrink-0 items-center`}>Prize store</Link>
          </div>
          {balance.held > 0 ? <p className="text-sm">{pts(balance.held)} more held for a prize</p> : null}
        </div>
      ) : null}
      <h2 className="text-lg font-bold">How you earn points</h2>
      {work && !work.earns ? <p className="mt-1 text-base">Owners and office staff don&apos;t earn points. This is what the team sees.</p> : null}
      {on ? (
        <>
          {work!.focus.map((f) => <p key={f} className="mt-2 rounded-ui bg-theme-accent-fill px-3 py-2 text-base font-semibold text-theme-on-accent">Focus: {f}</p>)}
          <ul className="mt-2 divide-y divide-surface-line">
            {work!.actions.map((a) => (
              <li key={a.metric} className="flex items-baseline justify-between gap-3 py-2 text-base">
                <span className="min-w-0 break-words">
                  {a.label}
                  <span className="block text-sm">{a.points !== a.usual ? `usually ${pts(a.usual)}, ` : ''}up to {pts(a.cap)} a day</span>
                </span>
                <span className="shrink-0 whitespace-nowrap font-bold tabular-nums">{pts(a.points)} {a.points === 1 ? 'point' : 'points'}</span>
              </li>
            ))}
          </ul>
          <p className="mt-1 text-sm">Added {work!.waitDays} full days after the work, so cancelled work drops out first.</p>
        </>
      ) : (
        <p className="mt-1 text-base">Points come from winning places in contests.</p>
      )}
      <Link href={earn.length === 1 ? `/sisu/contests/${earn[0].id}` : '/sisu/contests'} aria-label="Contests that pay points" className="mt-2 flex min-h-[44px] items-center justify-between gap-3 border-t border-surface-line pt-2 text-base">
        <span className="min-w-0 break-words">
          {earn.length === 0
            ? on ? 'Contest places can pay points too. None is paying right now.' : 'No contest is paying points right now. See contests.'
            : earn.length === 1
              ? `${earn[0].name}: up to ${pts(earnTop)} points, ends ${shortDate(earn[0].endsAt, timeZone)}`
              : `${earn.length} contests pay up to ${pts(earnTop)} points. Next ends ${shortDate(earn[0].endsAt, timeZone)}`}
        </span>
        <span aria-hidden="true" className="text-2xl">›</span>
      </Link>
      {work?.canEdit ? <Link href="/admin/sisu/points" className={`${linkBtn} inline-flex items-center`}>{on ? 'Change points or focus' : 'Set points for work'}</Link> : null}
    </section>
  )
}
