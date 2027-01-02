/** One-tap captions per section: typing on a roof is the enemy. They are offered, never filled in: a person picks each one. They say what is seen, never what caused it. */
import type { ReportSection } from './types'

// roofing-ok: captions of the roof report tool only
const HAIL = ['Mark — circled and measured', 'Mark measured with tape for diameter', 'Soft-metal dent', 'Multiple marks on this slope']
// roofing-ok: captions of the roof report tool only
const WIND = ['Crease along shingle course', 'Shingle bond broken at crease line', 'Lifted / displaced shingle']
// roofing-ok: captions of the roof report tool only
const PENETRATIONS = ['Pipe boot — cracked', 'Dent on vent', 'Flashing damage']
// roofing-ok: captions of the roof report tool only
const OVERVIEW = ['Overview of this area', 'General roof condition', 'Granule loss', 'Granule accumulation in gutter']
const SIDE = [
  // roofing-ok: captions of the roof report tool only
  'Overview of this slope',
  // roofing-ok: captions of the roof report tool only
  'Mark — circled and measured',
  // roofing-ok: captions of the roof report tool only
  'Crease along shingle course',
  // roofing-ok: captions of the roof report tool only
  'Lifted / displaced shingle',
  // roofing-ok: captions of the roof report tool only
  'Pipe boot — cracked',
  // roofing-ok: captions of the roof report tool only
  'Flashing damage',
  'Close-up of damage',
]

export function chipsForSection(s: Pick<ReportSection, 'dividerTitle' | 'headerLabel'>): string[] {
  const t = `${s.dividerTitle} ${s.headerLabel}`.toLowerCase()
  if (t.includes('hail')) return HAIL
  if (t.includes('wind')) return WIND
  if (t.includes('penetration') || t.includes('pipe') || t.includes('vent') || t.includes('flashing')) return PENETRATIONS
  // roofing-ok: captions of the roof report tool only
  if (t.includes('count')) return ['Marked spots on this slope', 'Test square — spots circled']
  if (t.includes('overview') || t.includes('gutter') || t.includes('age')) return OVERVIEW
  if (/\b(front|back|rear|left|right|side|slope|elevation|north|south|east|west|garage|porch)\b/.test(t)) return SIDE
  return ['Documented condition', 'Close-up of damage']
}
