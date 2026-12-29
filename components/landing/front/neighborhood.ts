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

/** The work area on the picture, in the same percent: round all six houses, just inside the land's edge. */
export const AREA: [number, number][] = [[4.3, 48.2], [7.7, 34.7], [22.6, 17.5], [45.5, 10.8], [68.4, 10.8], [76.7, 16.5], [86.5, 25.2], [92.7, 35.4], [95.9, 51.4], [89.2, 75.5], [80.5, 81.7], [31.0, 87.6], [16.8, 80.6]]

/** The same area on the phone, in its map's own units (282 wide): every house and pin inside, clear of the screen's edges. */
export const PHONE_AREA: [number, number][] = [[10, 156], [48, 72], [138, 56], [230, 76], [272, 180], [272, 270], [204, 302], [62, 304], [10, 232]]
