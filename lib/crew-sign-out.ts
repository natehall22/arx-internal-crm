'use client'

/**
 * Sign-out on this phone forgets the crew day data that belongs to the person leaving (a shared truck phone): every saved
 * crew page and who is signed in (lib/service-worker-scope.ts `forgetAllCrewPages`), and the outbox's sent / failed lists.
 * Waiting taps stay: a texted link's taps go as before; a My day tap is tagged with its person and waits until that person
 * signs in again (lib/time-clock-queue.ts `owner`); queued My day photos likewise (lib/crew-photo-queue.ts). Never throws.
 */
import { forgetAllCrewPages } from '@/lib/service-worker-scope'
import { useTimeClockQueue } from '@/lib/time-clock-queue'

export async function forgetCrewDataOnSignOut(): Promise<void> {
  try {
    useTimeClockQueue.getState().forgetOnSignOut()
  } catch {
    // storage refused
  }
  await forgetAllCrewPages()
}
