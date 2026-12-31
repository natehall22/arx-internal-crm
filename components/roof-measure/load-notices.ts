/**
 * Display-only wording for the measure page's Load roof. Nothing here decides or changes a measurement:
 * it only words what the last load already did.
 */

/**
 * The small lidar badge's second line. `lastLoadWasLidar`: null = nothing loaded yet in this session.
 * `tilesWaiting`: this address's laser tiles are not loaded yet, so say why Satellite was used.
 */
export function lidarBadgeNote(lastLoadWasLidar: boolean | null, tilesWaiting = false): { long: string; short: string } {
  if (lastLoadWasLidar === true) return { long: 'Lidar used', short: 'Lidar used' }
  if (lastLoadWasLidar === false && tilesWaiting) return { long: 'Satellite used: laser data not loaded yet', short: 'Satellite, laser not loaded yet' }
  if (lastLoadWasLidar === false) return { long: 'Satellite used', short: 'Satellite' }
  return { long: 'Reference only — not applied', short: 'Ref only' }
}

/** One reason string per section that was not placed (console.warn text, kept in one place). */
export type DraftPlacement = { placed: true } | { placed: false; reason: string }

/**
 * Toast text when the server returned sections but every one we tried to place was skipped.
 * `received` = sections the server returned; `attempted` = those we tried to place (flat/low-slope lidar
 * planes wait as drafts on purpose and are not attempts); `placed` = how many landed on the map.
 */
export function droppedSectionsNotice(args: { received: number; attempted: number; placed: number; lidar: boolean }): string | null {
  const { received, attempted, placed, lidar } = args
  if (received <= 0 || attempted <= 0 || placed > 0) return null
  // The count is the sections we tried to place, not flat drafts waiting on purpose.
  return `${lidar ? 'Lidar' : 'Satellite'} found ${attempted} roof section${attempted === 1 ? '' : 's'} but none could be placed — draw by hand` // roofing-ok: roof measure tool (gated by roofMeasure)
}
