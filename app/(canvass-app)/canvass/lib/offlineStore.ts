'use client'

import { create } from 'zustand'
import { persist } from 'zustand/middleware'
import type { CanvassPin } from '../page'
import { DOOR_QUEUE_KEY } from '@/lib/canvass-device'
import { DOOR_OWNER_MISMATCH, doorTagFields, sameDoorOwner, splitDoors, type DoorOwner } from '@/lib/canvass-door-owner'
import { isPermanentKnockFailure } from '@/lib/host-handoff'

const SYNC_LOCK_TTL_MS = 5 * 60 * 1000
const PERSIST_KEY = DOOR_QUEUE_KEY

function readPersistedSyncLockAt(): string | null {
  if (typeof window === 'undefined') return null
  try {
    const raw = localStorage.getItem(PERSIST_KEY)
    if (!raw) return null
    const parsed = JSON.parse(raw) as { state?: { syncLockAt?: string | null } }
    return parsed.state?.syncLockAt ?? null
  } catch {
    return null
  }
}

function isSyncLockActive(lockAt: string | null): boolean {
  if (!lockAt) return false
  return Date.now() - new Date(lockAt).getTime() < SYNC_LOCK_TTL_MS
}

interface OfflineState {
  pendingLeads: CanvassPin[]
  isOnline: boolean
  isSyncing: boolean
  syncLockAt: string | null
  lastSyncAt: string | null
  /** Whose app this is: tags every new door and decides which waiting doors are shown (lib/canvass-door-owner.ts). Never saved. */
  viewer: DoorOwner | null
  /** The SERVER said so in this page load. Doors are sent only then. */
  viewerConfirmed: boolean
  /** The server refused a door because someone else is signed in now: nothing goes until the page is reloaded. */
  signedInAsOther: boolean
  setViewer: (viewer: DoorOwner | null, confirmed: boolean) => void
  noteSignedInAsOther: () => void
  /** The person signed in says the doors with no name on them are theirs. */
  claimUnclaimed: () => void
  /** Clear cache: throws away this person's own waiting doors only. */
  discardMine: () => void
  addLead: (lead: CanvassPin) => void
  removeLead: (id: string) => void
  updateLead: (id: string, data: Partial<CanvassPin>) => void
  syncLeads: () => Promise<void>
  setOnline: (online: boolean) => void
}

export const useOfflineStore = create<OfflineState>()(
  persist(
    (set, get) => ({
      pendingLeads: [],
      isOnline: typeof navigator !== 'undefined' ? navigator.onLine : true,
      isSyncing: false,
      syncLockAt: null,
      lastSyncAt: null,
      viewer: null,
      viewerConfirmed: false,
      signedInAsOther: false,

      setViewer: (viewer, confirmed) => set({ viewer, viewerConfirmed: confirmed && !!viewer }),
      noteSignedInAsOther: () => set({ viewerConfirmed: false, signedInAsOther: true }),

      claimUnclaimed: () => {
        const { viewer, viewerConfirmed } = get()
        if (!viewer || !viewerConfirmed) return
        set((state) => {
          const nobodys = new Set(splitDoors(state.pendingLeads, viewer).unclaimed.map((l) => l.id))
          return { pendingLeads: state.pendingLeads.map((l) => (nobodys.has(l.id) ? { ...l, queued_by: viewer } : l)) }
        })
      },

      discardMine: () => {
        set((state) => {
          const mine = new Set(splitDoors(state.pendingLeads, state.viewer).mine)
          return { pendingLeads: state.pendingLeads.filter((l) => !mine.has(l)) }
        })
      },

      addLead: (lead) => {
        set((state) => ({
          pendingLeads: [{ ...lead, queued_by: lead.queued_by ?? state.viewer }, ...state.pendingLeads],
        }))
      },

      removeLead: (id) => {
        set((state) => ({
          pendingLeads: state.pendingLeads.filter((l) => l.id !== id),
        }))
      },

      updateLead: (id, data) => {
        set((state) => ({
          pendingLeads: state.pendingLeads.map((l) =>
            l.id === id ? { ...l, ...data } : l
          ),
        }))
      },

      syncLeads: async () => {
        const { pendingLeads, removeLead, updateLead, viewer, viewerConfirmed } = get()
        // Only the signed-in person's own doors, and only once the server has said who that is.
        if (!viewer || !viewerConfirmed) return
        const queueSnapshot = splitDoors(pendingLeads, viewer).mine
        if (queueSnapshot.length === 0) return

        const persistedLockAt = readPersistedSyncLockAt()
        if (get().isSyncing || isSyncLockActive(persistedLockAt)) return

        const lockAt = new Date().toISOString()
        set({ isSyncing: true, syncLockAt: lockAt })

        const origin = typeof window !== 'undefined' ? window.location.origin : ''

        try {
          for (const lead of queueSnapshot) {
            const now = get()
            if (!now.viewerConfirmed || !now.viewer || !sameDoorOwner(now.viewer, viewer)) break
            try {
              let clientLeadId = lead.client_lead_id
              if (!clientLeadId) {
                clientLeadId = crypto.randomUUID()
                updateLead(lead.id, { client_lead_id: clientLeadId })
              }

              const res = await fetch(`${origin}/api/canvass/lead`, {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  lat: lead.lat,
                  lng: lead.lng,
                  homeowner_name: lead.homeowner_name,
                  address_text: lead.address_text,
                  phone: lead.phone,
                  email: lead.email,
                  canvass_disposition: lead.disposition,
                  canvass_notes: lead.notes,
                  source: 'canvass',
                  client_lead_id: clientLeadId,
                  // The server files it only when this is who is signed in (409 otherwise: another tab signed in as someone else).
                  ...doorTagFields(lead.queued_by ?? viewer),
                  // The pin's own created_at is when the rep actually knocked (captured
                  // client-side at save time — app/(canvass-app)/canvass/page.tsx), not
                  // when this queued sync happens to run. See knocked_at in
                  // app/api/canvass/lead/route.ts and log_canvass_knock() in
                  // 202608250001_canvass_knocks.sql — without this, a whole batch of
                  // doors knocked offline lands on the sync date instead of knock date.
                  knocked_at: lead.created_at,
                  rep_lat: lead.rep_lat ?? null,
                  rep_lng: lead.rep_lng ?? null,
                  rep_geo_accuracy: lead.rep_geo_accuracy ?? null,
                  rep_geo_captured_at: lead.rep_geo_captured_at ?? null,
                }),
              })

              if (res.ok) {
                removeLead(lead.id)
              } else {
                const errText = await res.text().catch(() => '')
                if (res.status === 409 && errText.includes(DOOR_OWNER_MISMATCH)) {
                  get().noteSignedInAsOther()
                  break // nothing is wrong with the door: it waits for its own person
                }
                console.error('Failed to sync lead:', res.status, errText)
                // Kept on the phone either way; a refusal retrying will not fix is marked so it reads as
                // "needs attention" instead of pending forever. A later success removes the lead as usual.
                updateLead(lead.id, {
                  sync_error: isPermanentKnockFailure(res.status)
                    ? { status: res.status, message: errText.slice(0, 200), at: new Date().toISOString() }
                    : null,
                })
              }
            } catch (e) {
              console.error('Failed to sync lead:', e)
            }
          }

          set({ lastSyncAt: new Date().toISOString() })
        } finally {
          set({ isSyncing: false, syncLockAt: null })
        }
      },

      setOnline: (online) => {
        set({ isOnline: online })
      },
    }),
    {
      name: PERSIST_KEY,
      partialize: (state) => ({
        pendingLeads: state.pendingLeads,
        lastSyncAt: state.lastSyncAt,
        syncLockAt: state.syncLockAt,
      }),
    }
  )
)

// Another tab of the app changed the waiting doors: read them, so this tab never writes an old list over new doors.
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    if (e.key === PERSIST_KEY) void useOfflineStore.persist.rehydrate()
  })
}

// Listen for online/offline events and service-worker background-sync nudges
if (typeof window !== 'undefined') {
  window.addEventListener('online', () => {
    useOfflineStore.getState().setOnline(true)
    useOfflineStore.getState().syncLeads()
  })

  window.addEventListener('offline', () => {
    useOfflineStore.getState().setOnline(false)
  })

  // public/canvass-sw.js registers a 'sync-leads' Background Sync tag and posts this
  // message to wake any open tab when the OS fires it — syncLeads() is safe to call
  // redundantly here since it no-ops under the isSyncing/syncLockAt guard.
  if ('serviceWorker' in navigator) {
    navigator.serviceWorker.addEventListener('message', (event) => {
      if (event.data?.type === 'SYNC_LEADS') {
        useOfflineStore.getState().syncLeads()
      }
    })
  }
}
