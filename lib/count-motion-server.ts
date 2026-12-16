import { cookies } from 'next/headers'

import { MOTION_COOKIE, motionFor, parseMotionCookie } from '@/lib/count-motion'

/**
 * Server pages: the counts this person last saw (the motion cookie, lib/count-motion.ts), so the server draws the SAME starting
 * value the browser counts from. Another person's cookie on a shared browser, or a malformed one, is nothing remembered.
 */
export function motionStartFor(userId: string): Record<string, number> {
  try {
    return motionFor(parseMotionCookie(cookies().get(MOTION_COOKIE)?.value ?? null), userId)
  } catch {
    return {}
  }
}
