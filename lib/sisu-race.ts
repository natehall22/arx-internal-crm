/** "Your race" and the live line, in words (client-safe, display only): values and ranks arrive from the board. */
import { firstName, type Ranked, type Unit } from '@/lib/sisu-look'

/**
 * The viewer's own race: the person just ahead, or for the leader the one chasing. null = not on the board, alone, or
 * nobody has a number yet. Never says anyone's place from the bottom. At 0 the rival is someone with a number, not
 * another 0.
 */
export function raceFor<T extends Ranked>(rows: readonly T[], meId: string, unit: Unit): { me: T; rival: T; line: string } | null {
  const me = rows.find((r) => r.id === meId)
  if (!me || rows.length < 2 || !rows.some((r) => r.value > 0)) return null
  const others = rows.filter((r) => r.id !== me.id)
  const words = unit.more ?? unit
  const count = (n: number) => `${n.toLocaleString('en-US')} more ${n === 1 ? words.one : words.many}`
  const level = others.find((r) => r.value === me.value)
  if (level && me.value > 0) return { me, rival: level, line: `Tied with ${firstName(level.name)}. ${count(1)} to pass.` }
  const above = others.filter((r) => r.value > me.value).sort((a, b) => a.value - b.value)[0]
  if (above) return { me, rival: above, line: `${count(above.value - me.value + 1)} to pass ${firstName(above.name)}` }
  const chaser = [...others].sort((a, b) => b.value - a.value)[0]
  return { me, rival: chaser, line: `${firstName(chaser.name)} needs ${count(me.value - chaser.value + 1)} to pass you` }
}

/** "2 min ago", from the server's own two times (never the phone's clock). */
export function agoWords(at: string, asOf: string): string {
  const min = Math.max(0, Math.floor((Date.parse(asOf) - Date.parse(at)) / 60_000))
  if (min < 1) return 'just now'
  return min < 60 ? `${min} min ago` : `${Math.floor(min / 60)} hr ago`
}
