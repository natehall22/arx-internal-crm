/**
 * The door section's neighborhood: the picture and where things sit on it. To swap the picture, replace
 * pictures/neighborhood.webp (1600 wide) and neighborhood-small.webp (900 wide), transparent around the land and with no pins
 * or lines in it, then move the numbers here onto its houses. The phone's map takes its houses from the same numbers, so
 * the two stay matched.
 */
import large from './pictures/neighborhood.webp'
import small from './pictures/neighborhood-small.webp'

export const NEIGHBORHOOD = { large, small }

/** The real default pin colors and names (CanvassMap.tsx, LeadModal.tsx). */
export const RESULTS = {
  hot: ['Hot Lead', '#EF4444'],
  back: ['Go Back', '#F59E0B'],
  away: ['Not Home', '#9CA3AF'],
  no: ['Not Interested', '#6B7280'],
  set: ['Scheduled', '#10B981'],
} as const

/** Where each pin's point touches its roof, in percent of the picture. The last one is the house that gets booked. */
export const HOUSES: { x: number; y: number; result: keyof typeof RESULTS }[] = [
  { x: 30.3, y: 18.0, result: 'away' },
  { x: 52.2, y: 14.1, result: 'back' },
  { x: 74.6, y: 21.2, result: 'set' },
  { x: 21.6, y: 38.1, result: 'no' },
  { x: 36.2, y: 59.8, result: 'set' },
  { x: 82.3, y: 50.5, result: 'hot' },
]
export const PICKED = HOUSES.length - 1

/** The work area drawn around the houses, in the same percent. */
export const AREA: [number, number][] = [[11.4, 36.5], [22.6, 19.8], [33.0, 16.5], [43.4, 13.2], [62.2, 13.2], [70.9, 16.9], [89.2, 30.7], [91.3, 42.4], [95.0, 52.5], [92.5, 68.6], [85.0, 79.5], [68.4, 78.7], [58.0, 68.6], [48.4, 78.0], [30.1, 82.4], [21.0, 71.5], [15.1, 54.0]]
