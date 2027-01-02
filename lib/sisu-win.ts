/** Who won a contest, from its stored result only (client-safe): the contest page's finish and the win screen. */
import type { ContestBoard } from '@/lib/sisu-contests-db'
import { BOARD_UNITS, firstName, unitWord } from '@/lib/sisu-look'

export type Winner = { id: string; name: string; value: number; rank: number; photo?: string | null; isMe?: boolean; note?: string | null }

/** "Marcus", "Marcus and Dana", "Marcus, Dana and Sam". */
export const listNames = (names: string[]) => (names.length < 3 ? names.join(' and ') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`)

export function contestResult(b: ContestBoard, nameOf: (fullName: string) => string = firstName): { headline: string; line?: string; winners: Winner[] } {
  const unit = BOARD_UNITS[b.metric]
  const count = (n: number) => `${n.toLocaleString('en-US')} ${unitWord(unit, n)}`
  const nobody = { headline: 'No winner this time', line: 'Nobody put a number on the board.', winners: [] }
  if (b.teams) {
    const top = b.teams.filter((t) => t.rank === 1 && t.value > 0)
    if (!top.length) return nobody
    return { headline: top.length > 1 ? `${listNames(top.map((t) => t.name))} tie` : `${top[0].name} wins`, line: count(top[0].value), winners: top.map((t) => ({ id: t.teamManagerId, name: t.name, value: t.value, rank: 1, photo: t.photoUrl })) }
  }
  const season = b.format === 'season' && !b.parent
  const top = b.rows.filter((r) => r.value > 0 && (r.place === 1 || r.rank === 1))
  if (!top.length) return nobody
  const names = listNames(top.map((r) => nameOf(r.name)))
  return {
    headline: top.length > 1 ? `${names} tie for first` : `${names} wins${season ? ' the season' : ''}`,
    line: top.every((r) => r.value === top[0].value) ? `${count(top[0].value)}${top.length > 1 ? ' each' : ''}` : undefined,
    winners: top.map((r) => ({ id: r.userId, name: r.name, value: r.value, rank: r.rank, photo: r.photoUrl, isMe: r.isMe, note: r.team })),
  }
}
