'use client'

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'

import { LeaderHero, onTop } from '@/components/sisu/look/leader'
import { Countdown, Hero, HeroPill, NextStep, PrizePanel, RankRow, SisuFace, ringFor, Versus, WinnerPanel, sisuCard, type Person } from '@/components/sisu/look/pieces'
import { LiveLine, YourRace } from '@/components/sisu/look/race'
import { usePersonPage } from '@/components/sisu/RepProfileModal'
import { useRankSlide } from '@/components/ui/use-rank-slide'
import { MoreMenu } from '@/components/ui/more-menu'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { toast } from '@/components/ui/toast'
import { timeRemainingLabel } from '@/lib/incentive-metrics'
import { CONTEST_PHASE_WORDS as PHASE_WORDS, contestWhen, phaseNow, type ContestPhase } from '@/lib/sisu-contest-display'
import type { ContestBoard } from '@/lib/sisu-contests-db'
import { matchup } from '@/lib/sisu-badges'
import { BOARD_UNITS, firstName, nextStep, type Ranked, type Unit } from '@/lib/sisu-look'
import { contestResult, listNames } from '@/lib/sisu-win'

const POLL_MS = 30_000

const toPerson = (r: ContestBoard['rows'][number]): Person => ({ id: r.userId, name: r.name, value: r.value, rank: r.rank, photo: r.photoUrl, isMe: r.isMe, note: r.team })

const whatCounts = (b: ContestBoard) => b.metricLabel.toLowerCase()

function tagline(b: ContestBoard): string {
  if (b.format === 'team') return `The team with the most ${whatCounts(b)} wins`
  if (b.format === 'season' && !b.parent) return 'Weekly heats crown a champion'
  return `Most ${whatCounts(b)} wins`
}

function howToWin(b: ContestBoard): string[] {
  const when = contestWhen(b.startsAt, b.endsAt, b.timeZone)
  if (b.format === 'season' && !b.parent) return [`${when}.`, 'Each weekly heat: 1st = 3 season points, 2nd = 2, 3rd = 1.', 'Most season points wins. A tie goes to the higher season total.']
  if (b.format === 'team') return [`Most ${whatCounts(b)} as a team, ${when}.`, 'Everyone who puts at least 1 on the board shares the win.', 'A tie for first: both teams win.']
  return [`Most ${whatCounts(b)}, ${when}.`, 'A tie for first: everyone tied wins.']
}

/**
 * The live contest board (phone first): the leader on a dark stage with "Your race" and the newest gain under them, then
 * everyone else; before it starts, with nobody on the board, with teams or with two people, the banner. Names, ranks and counts
 * only (no money on a board). Counts count up from 0 on every open and from the old value when a poll brings a new one; rows
 * slide from the order you last saw (localStorage `sisu-contest:<contest>:order`, the only thing remembered). Polls every
 * 30 s while the contest is live.
 */
export default function ContestBoardClient({ contestId, initial }: { contestId: string; initial?: { available: boolean; message?: string; board?: ContestBoard } }) {
  const [data, setData] = useState(initial ?? null)
  const [error, setError] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const [openPerson, personPage] = usePersonPage()

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/sisu/contests/${contestId}`, { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Could not load the contest')
      setData(json)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the contest')
    }
  }, [contestId])

  useEffect(() => {
    if (!initial) void load()
  }, [initial, load])

  const board = data?.board
  useEffect(() => {
    if (board?.phase !== 'live' && board?.phase !== 'upcoming') return
    const t = setInterval(() => void load(), POLL_MS)
    return () => clearInterval(t)
  }, [board?.phase, load])

  useRankSlide(rootRef, (board?.rows ?? []).map((r) => r.userId).join('|'), `sisu-contest:${contestId}:order`)

  const cancel = async () => {
    if (!(await confirmDialog({ title: 'Cancel this contest?', description: 'Nobody wins: no places, points, prizes or cash.', confirmLabel: 'Cancel contest', cancelLabel: 'Keep it', destructive: true }))) return
    const res = await fetch(`/api/sisu/contests/${contestId}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel' }) })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return toast.error(json.error || 'Could not cancel')
    toast('Cancelled')
    void load()
  }

  if (error && !board) return <p className="rounded-ui border border-red-200 bg-red-50 p-4 text-base text-red-900">{error}</p>
  if (data && !data.available) return <p className="rounded-ui border border-amber-200 bg-amber-50 p-4 text-base text-amber-950">{data.message}</p>
  if (!board) return <p className="p-4 text-base text-ink-muted">Loading…</p>

  // A name or photo opens that person, with their number and place in this contest.
  const onPerson = (id: string) => {
    const r = board.rows.find((x) => x.userId === id)
    if (!r) return
    const meId = board.rows.find((x) => x.isMe)?.userId ?? ''
    openPerson({
      // A contest crosses teams, so places come from the company-wide board.
      scope: 'national',
      id,
      name: r.name,
      photo: r.photoUrl,
      from: {
        period: null,
        label: `in ${board.name}`,
        place: r.value > 0 ? r.rank : null,
        value: r.value,
        unit: BOARD_UNITS[board.metric],
        matchup: matchup(board.rows.map((x) => ({ id: x.userId, name: x.name, value: x.value, photo: x.photoUrl })), id, meId),
      },
    })
  }

  return (
    <div ref={rootRef} className="space-y-4">
      {onStage(board, phaseNow(board.phase, board.startsAt, board.endsAt)) ? <Stage board={board} onPerson={onPerson} /> : <Banner board={board} phase={phaseNow(board.phase, board.startsAt, board.endsAt)} onPerson={onPerson} />}
      <Board board={board} phase={phaseNow(board.phase, board.startsAt, board.endsAt)} onCancel={() => void cancel()} onPerson={onPerson} />
      {personPage}
    </div>
  )
}

const leadersOf = (board: ContestBoard) => onTop(board.rows, (r) => r.value)
/** The dark stage: a live race between people, with a number on the board. Teams and rep vs rep keep their two sides. */
const onStage = (board: ContestBoard, phase: ContestPhase) => phase === 'live' && !board.teams && board.rows.length > 2 && leadersOf(board).length > 0

/** "2 days left"; inside the last day, hours and minutes. */
const timeLeftWords = (endsAt: string) => timeRemainingLabel(endsAt).replace(/^(\d+)d left$/, (_, d) => `${d} ${d === '1' ? 'day' : 'days'} left`)

/** The leader, the viewer's race and the newest gain. */
function Stage({ board, onPerson }: { board: ContestBoard; onPerson: (id: string) => void }) {
  const unit: Unit = BOARD_UNITS[board.metric]
  // A season is ranked by weekly places, so its totals say neither the margin nor how to pass anyone.
  const season = board.format === 'season' && !board.parent
  const leaders = leadersOf(board)
  const next = board.rows.find((r) => !leaders.includes(r))
  const me = board.rows.find((r) => r.isMe)
  const ranked = board.rows.map((r) => ({ id: r.userId, name: r.name, value: r.value, rank: r.rank, photo: r.photoUrl }))
  const race = !season && me ? <YourRace rows={ranked} meId={me.userId} unit={unit} timeLeft={timeLeftWords(board.endsAt)} onTap={onPerson} /> : null
  return (
    <div>
      <LeaderHero
        leaders={leaders.map(toPerson)}
        margin={season || !next ? null : leaders[0].value - next.value}
        unit={unit}
        onTap={onPerson}
        top={
          <header className="flex flex-col items-center gap-1 pt-1">
            <h1 className="break-words text-3xl font-extrabold leading-tight tracking-tight sm:text-4xl">{board.name}</h1> {/* ui-ok: the title sits on the dark stage, where PageHeader cannot go */}
            {board.format === 'blitz' && !board.parent && Date.parse(board.endsAt) - Date.now() < 86_400_000 ? (
              <Countdown until={board.endsAt} seconds label="Time left" />
            ) : (
              <p suppressHydrationWarning className="sisu-accent-text text-2xl font-extrabold">{timeLeftWords(board.endsAt)}</p>
            )}
          </header>
        }
      />
      {race || board.latest ? (
        <div className="sisu-cream keep-light relative -mt-3 space-y-3 rounded-card p-4">
          {race}
          {board.latest ? (
            <div className={race ? 'border-t border-surface-line pt-3' : ''}>
              <LiveLine gain={board.latest} asOf={board.asOf} onTap={onPerson} />
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

function Banner({ board, phase, onPerson }: { board: ContestBoard; phase: ContestPhase; onPerson: (id: string) => void }) {
  const art = board.banner ?? 'trophy'
  // A team's face is not a person.
  if (phase === 'settled') return <WinnerPanel art={art} kicker={`${board.name} · Finished`} {...contestResult(board)} onTap={board.teams ? undefined : onPerson} />
  const counting = phase === 'live' || phase === 'upcoming'
  return (
    <Hero art={art} layout="stack" label="Contest" className={phase === 'cancelled' ? 'grayscale' : ''}>
      {/* The roof runs across the lower left of its picture, so there the words sit at the top. */}
      <div className={`relative -mt-10 flex flex-col items-start gap-2 p-4 lg:mt-0 lg:min-h-[22rem] lg:max-w-[55%] lg:gap-3 lg:p-8 ${art === 'roofline' ? 'lg:justify-start' : 'lg:justify-end'}`}>
        <HeroPill live={phase === 'live'}>{phase === 'live' ? 'LIVE' : phase === 'upcoming' ? 'Starts soon' : phase === 'ended' ? 'Ended' : PHASE_WORDS[phase]}</HeroPill>
        <h1 className="break-words text-3xl font-black leading-tight lg:text-5xl">{board.name}</h1> {/* ui-ok: the title sits on the banner art, where PageHeader cannot go */}
        <p className="text-base font-semibold lg:text-xl">{tagline(board)}</p>
        {counting ? (
          <Countdown until={phase === 'live' ? board.endsAt : board.startsAt} seconds={board.format === 'blitz'} label={phase === 'live' ? 'Time left' : 'Starts in'} />
        ) : (
          <p className="text-base">{contestWhen(board.startsAt, board.endsAt, board.timeZone)}</p>
        )}
      </div>
    </Hero>
  )
}

/** The 1st place prize in its own clean panel under the banner, with its photo when a store prize has the same name. */
function ContestPrize({ board }: { board: ContestBoard }) {
  const top = board.rewards.find((r) => r.place === 1)
  if (!top) return null
  return <PrizePanel image={board.prize?.imageUrl} eyebrow="First place" title={top.label} />
}

function Board({ board, phase, onCancel, onPerson }: { board: ContestBoard; phase: ContestPhase; onCancel: () => void; onPerson: (id: string) => void }) {
  const unit: Unit = BOARD_UNITS[board.metric]
  const season = board.format === 'season' && !board.parent
  const me = board.rows.find((r) => r.isMe)
  const scored = board.rows.some((r) => r.value > 0)
  const finished = phase === 'settled'
  const ranked: Ranked[] = board.rows.map((r) => ({ id: r.userId, name: r.name, value: r.value, rank: r.rank }))

  // What to do next, where there is no stage: teams and rep vs rep. A season's totals can't say how to move.
  let step: { lead: string; rest: string } | null = null
  if (phase === 'live' && me && board.teams) {
    const mine = board.teams.find((t) => t.name === me.team)
    if (mine) step = nextStep(board.teams.map((t) => ({ id: t.teamManagerId, name: t.name === mine.name ? t.name : t.name.replace(/’s team$|'s team$/, ''), value: t.value, rank: t.rank })), mine.teamManagerId, unit)
    if (step) step = { lead: step.lead.replace(/^You’re/, 'Your team is'), rest: step.rest.replace('puts you ahead', 'puts your team ahead') }
  } else if (phase === 'live' && me && !season && !onStage(board, phase)) step = nextStep(ranked, me.userId, unit)

  const teams = board.teams
  const duel = !teams && board.rows.length === 2 && !finished
  // The leaders are on the stage above; nobody else is crowned here.
  const stage = onStage(board, phase)
  const staged = new Set(stage ? leadersOf(board).map((r) => r.userId) : [])
  const winnerIds = new Set(finished && !teams ? contestResult(board).winners.map((w) => w.id) : [])
  const rest = duel ? [] : board.rows.filter((r) => !staged.has(r.userId) && !winnerIds.has(r.userId))

  const standings = board.rows.length > 0 && phase !== 'cancelled'
  const listTitle = <h2 className="px-4 pt-3 text-lg font-bold text-ink">Standings</h2>
  const caption = season ? 'Ranked by weekly heat places. The number is the season total.' : board.valueLabel

  const head = teams ? (
    <section className={`${sisuCard} flex flex-col`} aria-label="Teams">
      <h2 className="px-4 pt-3 text-lg font-bold text-ink">Teams</h2>
      {teams.length === 2 ? (
        <Versus unit={unit} sides={teams.map((t) => ({ id: t.teamManagerId, name: t.name, value: t.value, rank: t.rank, photo: t.photoUrl, note: `${t.members} ${t.members === 1 ? 'person' : 'people'}` }))} />
      ) : (
        <ol className="px-2 pb-2">
          {teams.map((t) => <RankRow key={t.teamManagerId} person={{ id: t.teamManagerId, name: t.name, value: t.value, rank: t.rank, photo: t.photoUrl }} />)}
        </ol>
      )}
    </section>
  ) : duel ? (
    <section className={sisuCard} aria-label="Standings">
      {listTitle}
      <p className="px-4 text-base text-ink">{!scored && phase === 'live' ? 'It just started. Who scores first?' : caption}</p>
      <Versus unit={unit} sides={board.rows.map((r) => ({ ...toPerson(r), note: null }))} onTap={onPerson} />
    </section>
  ) : null

  const list = standings && !duel && rest.length > 0 ? (
    <section className={`${sisuCard} overflow-hidden`} aria-label="Standings">
      {listTitle}
      <p className="px-4 text-base text-ink">{phase === 'live' && !scored ? 'It just started. Who scores first?' : phase === 'upcoming' ? `${board.rows.length} in` : caption}</p>
      <ol className="px-2 pb-1 pt-1">
        {rest.map((r) => (
          <RankRow key={r.userId} person={toPerson(r)} showRank={scored && phase !== 'upcoming'} ring={stage || finished ? ringFor(r.rank, r.value) : undefined} onTap={() => onPerson(r.userId)} />
        ))}
      </ol>
    </section>
  ) : null

  return (
    <>
      {phase === 'ended' ? (
        <div role="status" className="sisu-next rounded-card border border-theme-accent bg-white px-4 py-3 text-base text-ink"> {/* ui-ok: the same accent-tinted notice as the next-step line */}
          <span className="font-bold">Results being checked.</span> The winner shows here when they are in.
        </div>
      ) : null}
      {phase === 'cancelled' ? <p className={`${sisuCard} p-4 text-base text-ink`}>This contest was cancelled. Nobody wins: no places, points, prizes or cash.</p> : null}
      {!stage && phase === 'live' && board.latest ? <div className={`${sisuCard} px-4 py-3 text-ink`}><LiveLine gain={board.latest} asOf={board.asOf} onTap={onPerson} /></div> : null}
      {board.myReward ? <p className="rounded-card border border-emerald-600 bg-emerald-50 px-4 py-3 text-base font-bold text-emerald-950">You won: {board.myReward}</p> : null}
      {phase !== 'cancelled' && (step || board.rewards.some((r) => r.place === 1)) ? (
        <div className="grid grid-cols-1 gap-4">
          {step ? <NextStep {...step} /> : null}
          <ContestPrize board={board} />
        </div>
      ) : null}
      {standings ? (
        <div className={`grid grid-cols-1 items-stretch gap-4 ${head && list ? 'lg:grid-cols-2' : ''}`}>
          {head}
          {list}
        </div>
      ) : phase !== 'cancelled' ? (
        <p className={`${sisuCard} p-4 text-base text-ink`}>Nobody has entered yet.</p>
      ) : null}
      {board.weeks.length > 0 ? <Weeks board={board} /> : null}
      <About board={board} onCancel={onCancel} />
    </>
  )
}

/** A season's weekly heats: who took each one, the one running now, and the ones to come. */
function Weeks({ board }: { board: ContestBoard }) {
  return (
    <section aria-label="Weekly heats">
      <h2 className="text-lg font-bold text-ink">Weekly heats</h2>
      <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {board.weeks.map((w, i) => {
          const phase = phaseNow(w.phase, w.startsAt, w.endsAt)
          const winners = w.winners ?? []
          const daysLeft = Math.max(1, Math.ceil((Date.parse(w.endsAt) - Date.now()) / 86_400_000))
          return (
            <li key={w.id}>
              <Link href={`/sisu/contests/${w.id}`} aria-label={w.name} className={`${sisuCard} flex h-full min-h-[8rem] flex-col items-center justify-center gap-2 p-3 text-center ${phase === 'live' ? 'ring-2 ring-emerald-600' : ''}`}>
                <span className="text-sm font-semibold text-ink">Week {i + 1}{phase === 'live' ? ' · Live' : ''}</span>
                {winners.length ? (
                  <SisuFace name={winners[0].name} photo={winners[0].photoUrl} ring="gold" />
                ) : (
                  <span aria-hidden="true" className="flex h-11 w-11 items-center justify-center rounded-full border-2 border-dashed border-gray-500 text-lg font-black text-ink">{phase === 'settled' ? '–' : '?'}</span>
                )}
                <span className="break-words text-base font-bold text-ink">
                  {winners.length ? listNames(winners.map((x) => firstName(x.name))) : phase === 'live' ? `${daysLeft} ${daysLeft === 1 ? 'day' : 'days'} left` : PHASE_WORDS[phase]}
                </span>
              </Link>
            </li>
          )
        })}
      </ul>
    </section>
  )
}

/** How to win, what each place gets, and where this contest sits. */
function About({ board, onCancel }: { board: ContestBoard; onCancel: () => void }) {
  return (
    <div className={`grid grid-cols-1 items-stretch gap-4 ${board.rewards.length ? 'lg:grid-cols-2' : ''}`}>
      <section className={`${sisuCard} p-4`} aria-label="How to win">
        <div className="flex items-start justify-between gap-2">
          <h2 className="text-lg font-bold text-ink">How to win</h2>
          {board.canCancel ? <MoreMenu items={[{ key: 'cancel', label: 'Cancel contest', onSelect: onCancel }]} /> : null}
        </div>
        <p className="text-sm font-semibold text-ink">{board.formatLabel} · {board.metricLabel}</p>
        {howToWin(board).map((l) => <p key={l} className="mt-1 text-base text-ink">{l}</p>)}
        {board.parent ? (
          <p className="mt-2 text-base text-ink">
            Part of <Link className="inline-flex min-h-[44px] items-center font-semibold underline" href={`/sisu/contests/${board.parent.id}`}>{board.parent.name}</Link>
          </p>
        ) : null}
      </section>
      {board.rewards.length > 0 ? (
        <section className={`${sisuCard} p-4`} aria-label="Prizes">
          <h2 className="text-lg font-bold text-ink">Prizes</h2>
          <ul className="mt-1 divide-y divide-surface-line" aria-label="Rewards">
            {board.rewards.map((r) => (
              <li key={r.place} className="flex min-h-[52px] items-center gap-3 py-2 text-base text-ink">
                <span aria-label={`Place ${r.place}`} className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full font-black ${r.place <= 3 ? `sisu-medallion sisu-metal-${ringFor(r.place, 1)}` : 'border border-surface-line'}`}>{r.place}</span>
                <span className="min-w-0 break-words font-semibold">{r.label}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  )
}
