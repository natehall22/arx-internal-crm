/**
 * Whose door is it? Every door saved on a phone carries the person and company it was knocked under (`queued_by`), and goes out
 * only while that same person is signed in. Pure rules, shared by the phone's queue (canvass/lib/offlineStore.ts) and the route
 * that files the door (POST /api/canvass/lead), so both answer the same way.
 *
 * Doors queued before the tag existed (2026-12-26): the page already wrote `owner_user_id` (the rep whose name was on the screen),
 * so that is the tag. A login belongs to one company, so the person alone settles the company. With neither, nobody knows whose
 * it is: it is never sent on a guess, the person signed in is asked ("unclaimed").
 */
export type DoorOwner = { userId: string; orgId: string | null }

/** The parts of a queued pin these rules read. */
export type QueuedDoor = { queued_by?: DoorOwner | null; owner_user_id?: string | null; /** A waiting change to a saved pin (lib/canvass-queued-edit.ts): its own person, never the pin's. */ edit?: { by: DoorOwner | null } }

/**
 * What a waiting change carries in `queued_by`. Its real person is `edit.by`. A copy of the app from before changes could wait (an old
 * tab, a rolled-back release) reads this as "another login's door": it keeps it and does not send it as a NEW door.
 */
export const EDIT_QUEUED_BY: DoorOwner = { userId: 'edit', orgId: null }

export function ownerOfDoor(door: QueuedDoor): DoorOwner | null {
  if (door.edit) return door.edit.by
  if (door.queued_by?.userId) return door.queued_by
  return door.owner_user_id ? { userId: door.owner_user_id, orgId: null } : null
}

/** Same person, and the same company whenever both sides know it. */
export function sameDoorOwner(a: DoorOwner, b: DoorOwner): boolean {
  return a.userId === b.userId && (!a.orgId || !b.orgId || a.orgId === b.orgId)
}

export type SplitDoors<T> = {
  /** Knocked by the person signed in: shown on their map, sent when there is signal. */
  mine: T[]
  /** Knocked under another login (any company): kept, counted, never shown or sent. */
  others: T[]
  /** No name on them: kept until the person signed in says they are theirs. */
  unclaimed: T[]
}

/** `viewer` null = nobody known on this page: nothing is anyone's to show or send. */
export function splitDoors<T extends QueuedDoor>(doors: T[], viewer: DoorOwner | null): SplitDoors<T> {
  const out: SplitDoors<T> = { mine: [], others: [], unclaimed: [] }
  for (const d of doors) {
    const owner = ownerOfDoor(d)
    if (!owner) out.unclaimed.push(d)
    else if (viewer && sameDoorOwner(owner, viewer)) out.mine.push(d)
    else out.others.push(d)
  }
  return out
}

/** The tag as it travels to the server with each door. */
export function doorTagFields(owner: DoorOwner | null): { knocked_by_user_id?: string; knocked_by_org_id?: string } {
  if (!owner) return {}
  return { knocked_by_user_id: owner.userId, ...(owner.orgId ? { knocked_by_org_id: owner.orgId } : {}) }
}

/** The refusal's code: the phone keeps the door and stops sending until it knows who is signed in. */
export const DOOR_OWNER_MISMATCH = 'DOOR_OWNER_MISMATCH'

/** Server: the door says it was knocked by someone other than the session. No tag (the iPhone app, an old open page) = no opinion. */
export function doorTagMismatch(body: Record<string, unknown>, session: { id: string; org_id: string | null }): boolean {
  const user = body.knocked_by_user_id
  const org = body.knocked_by_org_id
  return (user != null && user !== session.id) || (org != null && org !== session.org_id)
}
