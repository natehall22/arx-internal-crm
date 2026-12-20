/** The words every crew day route answers for a link that no longer resolves. */
export const CREW_LINK_GONE = 'This link is no longer active — ask the office for a new one.'

/**
 * The 404 body every /api/crew/day write answers when `activeCrewDay` is null. A phone's queued tap (lib/time-clock-queue.ts)
 * gives up on `permanent: true` and keeps trying on `permanent: false`. A texted link that died is final. A signed-in lead's
 * My day (`me.<crew>`) whose session ran out while the tap sat offline (or whose company lookup is down for a moment) is
 * NOT: the phone keeps the tap and sends it after sign-in. A real session that is refused (deactivated, another company's
 * person, not lead any more) is final, so one dead tap never holds up the queue behind it.
 */
export async function crewLinkGone(token: string): Promise<{ error: string; permanent: boolean }> {
  const { MY_DAY_TOKEN_PREFIX } = await import('@/lib/service-plans')
  if (!token.startsWith(MY_DAY_TOKEN_PREFIX)) return { error: CREW_LINK_GONE, permanent: true }
  const { sessionState } = await import('@/lib/auth')
  const s = await sessionState()
  const signedOut = s === 'signed_out' || s === 'unavailable'
  return signedOut ? { error: 'Signed out — sign in again to send this tap.', permanent: false } : { error: CREW_LINK_GONE, permanent: true }
}
