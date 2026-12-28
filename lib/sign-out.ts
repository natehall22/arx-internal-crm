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
import { listAllPendingPhotos } from '@/lib/inspection-report/pending-store'
import { indexedDbPhotoStore } from '@/lib/job-photo-queue'
import { isMovingPage } from '@/lib/old-address'
import { fetchEffectivePermissions, featuresFromEffectivePermissions } from '@/hooks/useOrgFeatures'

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
export async function unsentOnThisPhone(): Promise<{ doors: number; photos: number; /** a job whose page sends the waiting photos */ jobId?: string }> {
  const me = pageViewerId()
  const split = splitDoors(queuedDoors(), me ? { userId: me, orgId: null } : null)
  const count = async (read: () => Promise<number>) => (typeof indexedDB === 'undefined' ? 0 : withTimeout(read(), PHOTO_COUNT_MS).catch(() => 0))
  let jobId: string | undefined
  const [job, report] = await Promise.all([
    count(async () => {
      const mine = (await indexedDbPhotoStore().list()).filter((p) => !p.owner || p.owner === me)
      jobId = mine[0]?.jobId
      return mine.length
    }),
    count(async () => (await listAllPendingPhotos()).length),
  ])
  return { doors: split.mine.length + split.unclaimed.length, photos: job + report, jobId }
}

const many = (n: number, one: string) => `${n} unsent ${one}${n === 1 ? '' : 's'}`

/** The words of the warning, or null when nothing is waiting. */
export function signOutWarning(left: { doors: number; photos: number }): { title: string; description: string } | null {
  const parts = [left.doors > 0 ? many(left.doors, 'door') : '', left.photos > 0 ? many(left.photos, 'photo') : ''].filter(Boolean)
  if (parts.length === 0) return null
  const one = left.doors + left.photos === 1
  return {
    title: `${parts.join(' and ')} on this phone`,
    description: `If you sign out, ${one ? 'it stays' : 'they stay'} on this phone and ${one ? 'sends' : 'send'} only when you sign in here again. To send now, stay signed in and open the app where you have signal.`,
  }
}

const ASK_MS = 1500

/** May this person open /canvass (company switch and permission)? null = could not find out. Asked while still signed in. */
async function mayCanvass(): Promise<boolean | null> {
  const r = await withTimeout(fetchEffectivePermissions(), ASK_MS).catch(() => null)
  if (!r?.ok || !r.data) return null
  const d = r.data as { fullAccess?: unknown; permissions?: unknown }
  return featuresFromEffectivePermissions(d).canvassing && (d.fullAccess === true || (Array.isArray(d.permissions) && d.permissions.includes('canvass:view')))
}

/**
 * Where the sign-in page leads after a sign-out. Unsent work waits on THIS address, and a plain /login on an old address goes to
 * the new one (lib/old-address.ts), so with anything unsent the way back is a page that sends it: /canvass (it sends every door
 * and photo), else the page they are on when it stays here, else the job page the photos belong to.
 */
export function signInAfterSignOut(o: { left: { doors: number; photos: number; jobId?: string }; page: string; canvass: boolean | null }): string {
  const back = (p: string) => `/login?next=${encodeURIComponent(p)}`
  if (/^\/canvass(\/|$)/.test(o.page)) return back('/canvass')
  if (o.left.doors + o.left.photos === 0) return '/login'
  if (o.canvass ?? o.left.doors > 0) return back('/canvass')
  if (!isMovingPage(o.page)) return back(o.page)
  return o.left.jobId ? back(`/ops/jobs/${encodeURIComponent(o.left.jobId)}`) : '/login'
}

/** False = the person chose to stay signed in. `go` is the page change (injected in tests). */
export async function signOutOfThisPhone(go: (path: string) => void = (path) => { window.location.href = path }): Promise<boolean> {
  const left = await unsentOnThisPhone().catch(() => ({ doors: 0, photos: 0 }))
  const warning = signOutWarning(left)
  if (warning && !(await confirmDialog({ ...warning, confirmLabel: 'Sign out anyway', cancelLabel: 'Stay signed in' }))) return false
  const signIn = signInAfterSignOut({ left, page: window.location.pathname, canvass: warning ? await mayCanvass() : null })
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
  go(signIn)
  return true
}
