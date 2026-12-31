'use client'

/**
 * Sign out of this phone: the ONE path behind every "Sign out" button (the menu and the canvass settings). First it says what
 * the person has not sent yet (doors knocked and photos taken with no signal), because those wait on this phone for the same
 * person; then everything else that belongs to them is forgotten and the session ends.
 */
import { DOOR_QUEUE_KEY, forgetCanvassOnThisPhone, pageViewerId } from '@/lib/canvass-device'
import { splitDoors, type QueuedDoor } from '@/lib/canvass-door-owner'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { clearMotionMemory } from '@/lib/count-motion'
import { forgetCrewDataOnSignOut } from '@/lib/crew-sign-out'
import { withTimeout } from '@/lib/host-handoff'
import { markSessionChanged } from '@/lib/nav-cache'
import { unsentReportCount } from '@/lib/inspection-report/autosave'
import { listAllPendingPhotos } from '@/lib/inspection-report/pending-store'
import { indexedDbPhotoStore } from '@/lib/job-photo-queue'

function queuedDoors(): QueuedDoor[] {
  try {
    const raw = JSON.parse(localStorage.getItem(DOOR_QUEUE_KEY) ?? 'null') as { state?: { pendingLeads?: QueuedDoor[] } } | null
    return Array.isArray(raw?.state?.pendingLeads) ? raw.state.pendingLeads : []
  } catch {
    return []
  }
}

const PHOTO_COUNT_MS = 1500

/** What the person leaving has not sent yet. A phone whose photo storage can't be read counts no photos (never blocks sign-out). */
export async function unsentOnThisPhone(): Promise<{ doors: number; photos: number; reports?: number }> {
  const me = pageViewerId()
  const split = splitDoors(queuedDoors(), me ? { userId: me, orgId: null } : null)
  const count = async (read: () => Promise<number>) => (typeof indexedDB === 'undefined' ? 0 : withTimeout(read(), PHOTO_COUNT_MS).catch(() => 0))
  const [job, report] = await Promise.all([
    count(async () => (await indexedDbPhotoStore().list()).filter((p) => !p.owner || p.owner === me).length),
    count(async () => (await listAllPendingPhotos()).length),
  ])
  const reports = me ? unsentReportCount(me) : 0
  return { doors: split.mine.length + split.unclaimed.length, photos: job + report, ...(reports ? { reports } : {}) }
}

const many = (n: number, one: string) => `${n} unsent ${one}${n === 1 ? '' : 's'}`

/** The words of the warning, or null when nothing is waiting. */
export function signOutWarning(left: { doors: number; photos: number; reports?: number }): { title: string; description: string } | null {
  const reports = left.reports ?? 0
  const parts = [left.doors > 0 ? many(left.doors, 'door') : '', left.photos > 0 ? many(left.photos, 'photo') : '', reports > 0 ? many(reports, 'report change') : ''].filter(Boolean)
  if (parts.length === 0) return null
  const one = left.doors + left.photos + reports === 1
  return {
    title: `${parts.join(' and ')} on this phone`,
    description: `If you sign out, ${one ? 'it stays' : 'they stay'} on this phone and ${one ? 'sends' : 'send'} only when you sign in here again. To send now, stay signed in and open the app where you have signal.`,
  }
}

/** False = the person chose to stay signed in. */
export async function signOutOfThisPhone(): Promise<boolean> {
  const warning = signOutWarning(await unsentOnThisPhone().catch(() => ({ doors: 0, photos: 0 })))
  if (warning && !(await confirmDialog({ ...warning, confirmLabel: 'Sign out anyway', cancelLabel: 'Stay signed in' }))) return false
  // Remembered screen numbers, crew day pages and canvass leftovers belong to the person leaving (a shared phone).
  clearMotionMemory()
  markSessionChanged()
  await forgetCrewDataOnSignOut().catch(() => undefined)
  await forgetCanvassOnThisPhone()
  try {
    // The session lives in an httpOnly cookie the browser client cannot clear: the server route expires it.
    await fetch('/api/auth/logout', { method: 'POST' })
  } catch (error) {
    console.error('Logout error:', error)
  }
  window.location.href = '/login'
  return true
}
