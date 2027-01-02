'use client'

/** The Sisu pages in every state, with made-up people, inside the same page frames as the real routes. Harness only. */
import { useState, type ComponentProps, type CSSProperties } from 'react'

import { LeaderboardSection } from '@/app/sisu/IncentivesClient'
import ContestBoardClient from '@/components/sisu/ContestBoardClient'
import ContestsClient from '@/components/sisu/ContestsClient'
import StoreClient from '@/components/sisu/StoreClient'
import WinScreen from '@/components/sisu/WinScreen'
import { HARNESS_FACE, HARNESS_SISU_CONTESTS, HARNESS_SISU_STORE, harnessSisuState } from '@/e2e/fixtures'
import { lookStyle, sisuStyle, type CompanyLook } from '@/lib/company-look'

const LOOKS: Record<string, CompanyLook> = {
  navy: { preset: 'custom', primary: '#24357a', accent: '#f4bf45', card: '#f4f6fa' },
  // Far too light to hold white text: it is darkened in code.
  pale: { preset: 'custom', primary: '#f5e663', accent: '#8899ff', card: '#ffffff' },
  blue: { preset: 'custom', primary: '#0b3a75', accent: '#3b9be8', card: '#f3f8ff' },
  green: { preset: 'custom', primary: '#14532d', accent: '#4cbb6c', card: '#f4fbf4' },
}

const row = (user_id: string, full_name: string, primary_metric: number, rank: number, previous_rank: number) => ({
  user_id, full_name, role: 'setter', primary_metric, doors_knocked: 0, rank, previous_rank, rank_change: previous_rank - rank, badge_count: 0, photo_url: HARNESS_FACE(user_id),
})
const BOARD = [row('u2', 'Marcus Reed', 14, 1, 1), row('u3', 'Dana Kim', 12, 2, 3), row('u4', 'Tyler Brooks', 11, 3, 2), row('u5', 'Luis Moreno', 8, 4, 4), row('u1', 'Riley Morgan', 7, 5, 7), row('u6', 'Kate Hollingsworth-Vandermeer', 5, 6, 5)]

function Leaderboard({ zero, bare }: { zero: boolean; bare: boolean }) {
  const [tab, setTab] = useState<'setters' | 'closers' | 'points'>('closers')
  const setters = zero ? BOARD.map((r) => ({ ...r, primary_metric: 0, rank: 1 })) : BOARD.map((r) => (bare ? { ...r, photo_url: null } : r))
  return <>
    <h1 className="text-2xl font-black text-ink">Leaderboard</h1>
    <LeaderboardSection leaderboard={{ setters: [], closers: setters, asOf: new Date().toISOString() }} loading={false} error={false} activeRoleTab={tab} setActiveRoleTab={setTab} currentUserId="u1" leaderboardAsOf={new Date()} />
  </>
}

/** A final result for the win screen: the sales contest, placed. */
function harnessWin() {
  const { board } = harnessSisuState('sales')
  const rows = (board.rows as Array<Record<string, unknown>>).map((r, i) => ({ ...r, place: i < 3 ? i + 1 : null }))
  return { ...board, phase: 'settled', rows, rewards: [{ place: 1, label: 'Travel mug' }], prize: { name: 'Travel mug', imageUrl: '/harness-photos/tumbler.jpg' } }
}

export default function SisuLook({ page = 'contest', state = 'live', colors }: { page?: string; state?: string; colors?: string }) {
  const style = colors && LOOKS[colors] ? ({ ...lookStyle(LOOKS[colors]), ...sisuStyle(LOOKS[colors]) } as CSSProperties) : undefined
  const frame = page === 'contests' || page === 'board' ? 'max-w-7xl' : 'max-w-5xl'
  return (
    <div data-look={style ? 'themed' : undefined} style={style} className="min-h-screen bg-surface-subtle text-ink">
      <main className={`mx-auto px-4 py-4 sm:px-6 lg:px-8 ${frame}`}>
        {page === 'contest' ? (
          <ContestBoardClient contestId="c1" initial={(state === 'bare' ? harnessSisuState('nophoto', { prizePhoto: false }) : harnessSisuState(state)) as unknown as ComponentProps<typeof ContestBoardClient>['initial']} />
        ) : page === 'contests' ? (
          <ContestsClient initial={(state === 'empty' ? { ...HARNESS_SISU_CONTESTS, contests: [] } : HARNESS_SISU_CONTESTS) as unknown as ComponentProps<typeof ContestsClient>['initial']} />
        ) : page === 'win' ? (
          <WinScreen initial={harnessWin() as unknown as ComponentProps<typeof WinScreen>['initial']} />
        ) : page === 'board' ? (
          <Leaderboard zero={state === 'zero'} bare={state === 'bare'} />
        ) : (
          <StoreClient initial={(state === 'empty' ? { ...HARNESS_SISU_STORE, items: [], mine: [], activity: [], canGet: null, next: null, earn: [], points: { balance: 0, held: 0, available: 0, history: [] } } : state === 'bare' ? { ...HARNESS_SISU_STORE, items: HARNESS_SISU_STORE.items.map((i) => ({ ...i, image_url: null })) } : HARNESS_SISU_STORE) as unknown as ComponentProps<typeof StoreClient>['initial']} />
        )}
      </main>
    </div>
  )
}
