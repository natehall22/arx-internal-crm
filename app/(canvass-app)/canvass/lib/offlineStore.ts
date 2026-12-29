'use client'

import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import type { CanvassPin } from '../page'
import { DOOR_QUEUE_KEY } from '@/lib/canvass-device'
import { DOOR_OWNER_MISMATCH, doorTagFields, EDIT_QUEUED_BY, ownerOfDoor, sameDoorOwner, splitDoors, type DoorOwner } from '@/lib/canvass-door-owner'
import { changedFields, editBody, newEdit, readOwnSave, type EditField } from '@/lib/canvass-queued-edit'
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

const parse = (text: string): Record<string, unknown> => {
  try {
    const v = JSON.parse(text)
    return v && typeof v === 'object' ? v : {}
  } catch {
    return {}
  }
}

/** The phone's own id of a door the server has not answered for yet. */
export const LOCAL_PIN_PREFIX = 'offline_'
/** How many "phone id → lead id" answers are remembered (a sheet still open on a door that was just sent). */
const SENT_IDS_KEPT = 100

/** Someone else's newer values stayed when this person's change arrived. */
export type KeptNewer = { id: string; by: DoorOwner; where: string; fields: string[] }

/**
 * The waiting doors and changes as pins for the map and the sheet: each changed pin once, with every waiting change on it
 * (oldest first, so the newest value of a field shows).
 */
export function waitingPins(items: CanvassPin[]): CanvassPin[] {
  const pins = new Map<string, CanvassPin>()
  for (const door of items) if (!door.edit) pins.set(door.id, { ...door, synced: false })
  for (const item of [...items].reverse()) {
    if (!item.edit) continue
    const { of, changed, knocked_at } = item.edit
    const pin = pins.get(of) ?? { ...item, id: of, edit: undefined, queued_by: undefined }
    pins.set(of, { ...pin, ...changed, updated_at: knocked_at, synced: false, sync_error: item.sync_error ?? pin.sync_error })
  }
  return Array.from(pins.values())
}

/** False after a save the phone had no room for. */
let onDisk = true
/**
 * localStorage, except that a full phone does not throw: a throw in the middle of sending would stop the queue for good, and sending is
 * what makes room. New items check `onDisk` (see `keep`).
 */
const phoneStorage = createJSONStorage(() => {
  const disk = window.localStorage
  return {
    getItem: (k) => disk.getItem(k),
    removeItem: (k) => disk.removeItem(k),
    setItem: (k, v) => {
      try {
        disk.setItem(k, v)
        onDisk = true
      } catch (e) {
        onDisk = false
        console.error('The phone could not save the waiting doors:', e)
      }
    },
  }
})

interface OfflineState {
  /** Everything waiting on this phone, newest first: new doors, and changes to saved pins (`edit`, lib/canvass-queued-edit.ts). */
  pendingLeads: CanvassPin[]
  /** Phone id → lead id of doors already sent. */
  sentIds: Record<string, string>
  keptNewer: KeptNewer[]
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
  /** False = the phone has no room and nothing was kept: the rep must be told, with the sheet still open. */
  addLead: (lead: CanvassPin) => boolean
  /** A change to a pin already on the map, saved with no signal. False as in addLead. `pin` = as the sheet was opened; `at` = when the rep tapped Save; `geo` = where they stood. */
  addEdit: (pin: CanvassPin, form: Partial<Record<EditField, string | null>>, at: string, geo?: Partial<CanvassPin>) => boolean
  dismissKeptNewer: (id: string) => void
  removeLead: (id: string) => void
  updateLead: (id: string, data: Partial<CanvassPin>) => void
  syncLeads: () => Promise<void>
  setOnline: (online: boolean) => void
}

export const useOfflineStore = create<OfflineState>()(
  persist(
    (set, get) => {
      /** Add to the queue, or (no room on the phone) leave it exactly as it was and say so. */
      const keep = (add: (state: OfflineState) => Partial<OfflineState>): boolean => {
        const before = get().pendingLeads
        set(add)
        if (onDisk) return true
        set({ pendingLeads: before })
        return false
      }
      return {
      pendingLeads: [],
      sentIds: {},
      keptNewer: [],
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
          return { pendingLeads: state.pendingLeads.map((l) => (!nobodys.has(l.id) ? l : l.edit ? { ...l, edit: { ...l.edit, by: viewer } } : { ...l, queued_by: viewer })) }
        })
      },

      discardMine: () => {
        set((state) => {
          const mine = new Set(splitDoors(state.pendingLeads, state.viewer).mine)
          return { pendingLeads: state.pendingLeads.filter((l) => !mine.has(l)) }
        })
      },

      addLead: (lead) =>
        keep((state) => ({
          pendingLeads: [{ ...lead, queued_by: lead.queued_by ?? state.viewer }, ...state.pendingLeads],
        })),

      addEdit: (pin, form, at, geo = {}) =>
        keep((state) => {
          // The door was sent while its sheet was open: the change belongs to the lead it became.
          const of = state.sentIds[pin.id] ?? pin.id
          const earlier = state.pendingLeads.flatMap((l) => (l.edit?.of === of ? [l.edit] : []))
          const item: CanvassPin = {
            ...pin, ...geo,
            id: `edit_${crypto.randomUUID()}`, client_lead_id: undefined, synced: false, sync_error: null,
            queued_by: EDIT_QUEUED_BY, edit: newEdit({ earlier, of, by: state.viewer, pin, form, at }),
          }
          // The server refused this new door, so nothing of it is saved: its details are corrected in the door itself too, or it
          // would hold this change forever. Its result stays what the rep found on that knock.
          const { disposition: _ownResult, ...details } = changedFields(pin, form)
          const doors = state.pendingLeads.map((l) => (!l.edit && l.id === of && l.sync_error ? { ...l, ...details, sync_error: null } : l))
          return { pendingLeads: [item, ...doors] }
        }),

      dismissKeptNewer: (id) => set((state) => ({ keptNewer: state.keptNewer.filter((k) => k.id !== id) })),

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

        /** A new door is saved: changes waiting for it now go to the lead it became. */
        const sentDoor = (door: CanvassPin, answer: Record<string, unknown>) => {
          const leadId = typeof answer.lead_id === 'string' ? answer.lead_id : null
          set((state) => {
            const rest = state.pendingLeads.filter((l) => l.id !== door.id)
            if (!leadId) {
              // No id in the answer: with a change waiting, the door goes again (the server files it once) to learn it.
              return rest.some((l) => l.edit?.of === door.id) ? {} : { pendingLeads: rest }
            }
            return {
              pendingLeads: rest.map((l) => (l.edit?.of === door.id ? { ...l, edit: { ...l.edit, of: leadId } } : l)),
              sentIds: Object.fromEntries([...Object.entries(state.sentIds), [door.id, leadId]].slice(-SENT_IDS_KEPT)),
            }
          })
        }

        /** A change is saved. */
        const sentEdit = (sent: CanvassPin, answer: Record<string, unknown>) => {
          const own = readOwnSave(answer.own_save)
          set((state) => {
            // Newest first: only changes made AFTER this one may count its save as their own. An older one that was refused and goes
            // again must not win over it.
            const place = state.pendingLeads.findIndex((l) => l.id === sent.id)
            return {
              pendingLeads: state.pendingLeads
                .map((l, i) => (own && i < place && l.edit && l.edit.of === sent.edit?.of ? { ...l, edit: { ...l.edit, own } } : l))
                .filter((l) => l.id !== sent.id),
            }
          })
          const fields = Array.isArray(answer.kept_newer) ? answer.kept_newer.filter((f): f is string => typeof f === 'string') : []
          if (fields.length === 0) return
          const note: KeptNewer = { id: sent.id, by: viewer, where: sent.address_text?.split(',')[0]?.trim() || 'a pin', fields }
          set((state) => ({ keptNewer: [...state.keptNewer, note].slice(-20) }))
        }

        try {
          // New doors first, then changes from the oldest on, so a pin ends as the rep left it.
          const order = [...queueSnapshot.filter((l) => !l.edit), ...queueSnapshot.filter((l) => l.edit).reverse()].map((l) => l.id)
          /** Pins whose earlier change did not get through: their later ones wait for it. */
          const held = new Set<string>()
          for (const id of order) {
            const now = get()
            if (!now.viewerConfirmed || !now.viewer || !sameDoorOwner(now.viewer, viewer)) break
            const lead = now.pendingLeads.find((l) => l.id === id) // as it is now: an earlier send may have changed it
            if (!lead) continue
            const edit = lead.edit
            if (edit) {
              // Its door has no answer yet: next time.
              if (held.has(edit.of) || now.pendingLeads.some((l) => !l.edit && l.id === edit.of)) continue
              if (edit.of.startsWith(LOCAL_PIN_PREFIX)) {
                updateLead(id, { sync_error: { status: 0, message: 'The door this change belongs to is not on this phone any more.', at: new Date().toISOString() } })
                continue
              }
            }
            try {
              const tag = doorTagFields(ownerOfDoor(lead) ?? viewer)
              const rep = {
                rep_lat: lead.rep_lat ?? null,
                rep_lng: lead.rep_lng ?? null,
                rep_geo_accuracy: lead.rep_geo_accuracy ?? null,
                rep_geo_captured_at: lead.rep_geo_captured_at ?? null,
              }
              let body: Record<string, unknown>
              if (edit) {
                body = { lead_id: edit.of, ...tag, ...editBody(edit, Date.now()), ...rep }
              } else {
                let clientLeadId = lead.client_lead_id
                if (!clientLeadId) {
                  clientLeadId = crypto.randomUUID()
                  updateLead(lead.id, { client_lead_id: clientLeadId })
                }
                body = {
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
                  ...tag,
                  // The pin's own created_at is when the rep actually knocked (captured
                  // client-side at save time — app/(canvass-app)/canvass/page.tsx), not
                  // when this queued sync happens to run. See knocked_at in
                  // app/api/canvass/lead/route.ts and log_canvass_knock() in
                  // 202608250001_canvass_knocks.sql — without this, a whole batch of
                  // doors knocked offline lands on the sync date instead of knock date.
                  knocked_at: lead.created_at,
                  ...rep,
                }
              }

              const res = await fetch(`${origin}/api/canvass/lead`, {
                method: 'POST',
                credentials: 'include',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(body),
              })
              const text = await res.text().catch(() => '')
              const answer = parse(text)

              if (res.ok) {
                if (edit) sentEdit(lead, answer)
                else sentDoor(lead, answer)
              } else {
                if (res.status === 409 && text.includes(DOOR_OWNER_MISMATCH)) {
                  get().noteSignedInAsOther()
                  break // nothing is wrong with the door: it waits for its own person
                }
                console.error('Failed to sync lead:', res.status, text)
                const refused = isPermanentKnockFailure(res.status)
                if (edit && !refused) held.add(edit.of)
                // Kept on the phone either way; a refusal retrying will not fix is marked so it reads as
                // "needs attention" instead of pending forever. A later success removes the lead as usual.
                updateLead(lead.id, {
                  sync_error: refused
                    ? {
                        status: res.status,
                        message: (typeof answer.error === 'string' ? answer.error : text).slice(0, 200),
                        at: new Date().toISOString(),
                        ...(typeof answer.code === 'string' ? { code: answer.code } : {}),
                      }
                    : null,
                })
              }
            } catch (e) {
              if (edit) held.add(edit.of)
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
      }
    },
    {
      name: PERSIST_KEY,
      storage: phoneStorage,
      partialize: (state) => ({
        pendingLeads: state.pendingLeads,
        sentIds: state.sentIds,
        keptNewer: state.keptNewer,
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
