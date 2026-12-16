'use client'

import { useEffect, useRef, useState } from 'react'

import TeamScoreboardView, { scoreboardFlags, type TeamMemberStat } from '@/components/dashboard/TeamScoreboardView'
import { Card } from '@/components/ui/card'
import { useRankSlide } from '@/components/ui/use-rank-slide'
import { TIME_FRAME_PROSE_LABELS } from '@/lib/time-frames'
import type { ClientOrgProfile } from '@/lib/org-profile'

type Stats = { setterStats: TeamMemberStat[]; closerStats: TeamMemberStat[]; teamMemberCount: number; distinctDealCounts: { sitOpportunitiesInPeriod: number; saleOpportunitiesInPeriod: number } | null }

/**
 * The Team scoreboard as a role-dashboard card: the SAME scoreboard the classic dashboard draws (TeamScoreboardView), fed by the
 * SAME endpoint (/api/dashboard/team-stats, this week), which keeps its own permission and scope. Ranks slide from the order
 * this person last saw. Shown only to people `canSeeTeamScoreboard` allows (checked on the server before the card is listed).
 */
export default function TeamScoreboardCard({ role, orgProfile, canvassing, userId, memoryPrefix }: { role: string; orgProfile: ClientOrgProfile; canvassing: boolean; userId: string; /** The numbers count from what this person last saw (CardGrid passes it; none = no memory). */ memoryPrefix?: string }) {
  const [stats, setStats] = useState<Stats | null>(null)
  const [failed, setFailed] = useState(false)
  const box = useRef<HTMLDivElement | null>(null)
  useEffect(() => {
    let live = true
    fetch('/api/dashboard/team-stats?timeframe=week')
      .then(async (r) => {
        if (!r.ok) throw new Error(String(r.status))
        const d = await r.json()
        if (!live) return
        const setterStats = (d.setterStats ?? []) as TeamMemberStat[]
        const closerStats = (d.closerStats ?? []) as TeamMemberStat[]
        setStats({ setterStats, closerStats, teamMemberCount: typeof d.teamMemberCount === 'number' ? d.teamMemberCount : setterStats.length + closerStats.length, distinctDealCounts: d.distinctDealCounts && typeof d.distinctDealCounts.sitOpportunitiesInPeriod === 'number' ? d.distinctDealCounts : null })
      })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [])
  const signature = stats ? [...stats.setterStats, ...stats.closerStats].map((m) => m.id).join(',') : ''
  useRankSlide(box, signature, stats ? `${userId}:team-scoreboard:order` : undefined)
  if (failed) {
    return (
      <Card className="p-4" data-card="classic-team-scoreboard">
        <h2 className="text-base sm:text-lg font-semibold text-gray-900">Team scoreboard</h2>
        <p className="text-sm text-gray-800 mt-1">Couldn’t load this card.</p>
      </Card>
    )
  }
  const flags = scoreboardFlags(role)
  return (
    <div ref={box} data-card="classic-team-scoreboard" className="[&>div]:mb-0">
      <TeamScoreboardView
        orgProfile={orgProfile}
        canvassing={canvassing}
        {...flags}
        filteredSetterStats={stats?.setterStats ?? []}
        filteredCloserStats={stats?.closerStats ?? []}
        teamMemberCount={stats?.teamMemberCount ?? 0}
        distinctDealCounts={stats?.distinctDealCounts ?? null}
        loadingStats={stats === null}
        periodLabel={TIME_FRAME_PROSE_LABELS.week}
        memoryPrefix={memoryPrefix ? `${memoryPrefix}:scoreboard` : undefined}
      />
    </div>
  )
}
