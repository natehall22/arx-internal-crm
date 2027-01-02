/**
 * Two warnings worked out on the phone as a photo is added: looks blurry, looks like one already added. Only warnings: nothing is
 * removed or left out because of them. The thresholds are judged by eye and lean to saying nothing.
 */
import type { ReportDoc } from './types'

/** Variance of the Laplacian under this = hardly any edges anywhere in the picture. */
export const BLURRY_UNDER = 30
/** Pictures whose 64-bit fingerprints differ in this many bits or fewer look the same. */
export const SAME_WITHIN = 3

export function blurScore(gray: ArrayLike<number>, width: number, height: number): number {
  let n = 0
  let sum = 0
  let sq = 0
  for (let y = 1; y < height - 1; y++) {
    for (let x = 1; x < width - 1; x++) {
      const i = y * width + x
      const v = gray[i - 1] + gray[i + 1] + gray[i - width] + gray[i + width] - 4 * gray[i]
      n++
      sum += v
      sq += v * v
    }
  }
  return n ? sq / n - (sum / n) ** 2 : 0
}

/** Fingerprint of a 9x8 gray picture: is each pixel darker than its right-hand neighbour. */
export function fingerprint(gray: ArrayLike<number>): string {
  let hex = ''
  for (let y = 0; y < 8; y++) {
    let byte = 0
    for (let x = 0; x < 8; x++) byte = (byte << 1) | (gray[y * 9 + x] < gray[y * 9 + x + 1] ? 1 : 0)
    hex += byte.toString(16).padStart(2, '0')
  }
  return hex
}

export function differingBits(a: string, b: string): number {
  if (a.length !== b.length) return 64
  let n = 0
  for (let i = 0; i < a.length; i++) {
    for (let x = parseInt(a[i], 16) ^ parseInt(b[i], 16); x; x >>= 1) n += x & 1
  }
  return n
}

/** Photos that look like one listed before them (the first of a pair is not marked). */
export function lookAlikes(ids: readonly string[], flags: ReportDoc['flags']): Set<string> {
  const seen: string[] = []
  const out = new Set<string>()
  for (const id of ids) {
    const h = flags?.[id]?.h
    // A plain picture (all one tone) has no fingerprint worth comparing.
    if (!h || h === '0000000000000000') continue
    if (seen.some((s) => differingBits(s, h) <= SAME_WITHIN)) out.add(id)
    else seen.push(h)
  }
  return out
}
