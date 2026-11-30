/**
 * The company's install-scheduling account (`orgs.install_scheduling_user_id`): who crews share their calendar with and
 * whose calendar install events are written to. ONE reader (the picker + the share steps) and ONE writer (owners only).
 * Rules: a person of THIS company, active, with a calendar connected (Google or Outlook); moving from one account to
 * another is refused while future install events sit on the current one (same rule and count as lib/calendar/switch-guard.ts).
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { calendarConnectedUserIds, getCalendarConnectionStatus } from '@/lib/calendar/connection'
import type { CalendarProviderId } from '@/lib/calendar/provider'
import { upcomingInstallEventCount } from '@/lib/calendar/switch-guard'
import { orgDb } from '@/lib/supabase/org-db'

export type InstallAccountOption = {
  userId: string
  name: string
  provider: CalendarProviderId
  /** The Outlook account's own address (can differ from the CRM login); null for Google. */
  accountEmail: string | null
  /** What crews are told to share with: the Outlook address, else the CRM login email. */
  shareEmail: string | null
}

export type InstallAccountProblem = { kind: 'missing' | 'disconnected' | 'inactive'; name: string | null }

export type InstallAccountState = {
  /** The saved account when it is a person of this company with a calendar (even if inactive — see `problem`). */
  current: InstallAccountOption | null
  /** Saved but not usable now (person gone / inactive / calendar disconnected). */
  problem: InstallAccountProblem | null
  /** The same, in words for the card. */
  currentProblem: string | null
  /** Future install events written to a calendar — shown while an account is saved so the owner knows what a change leaves behind. */
  upcomingInstalls: number | null
  options: InstallAccountOption[]
}

type UserRow = { id: string; full_name?: string | null; email?: string | null; active?: boolean | null }

const nameOf = (u: UserRow) => (u.full_name || u.email || 'Unnamed').trim()

async function optionFor(admin: SupabaseClient, u: UserRow): Promise<InstallAccountOption | null> {
  const status = await getCalendarConnectionStatus(admin, u.id)
  if (!status) return null
  const accountEmail = status.provider === 'microsoft' ? status.account_email : null
  return {
    userId: u.id,
    name: nameOf(u),
    provider: status.provider,
    accountEmail,
    shareEmail: status.provider === 'microsoft' ? accountEmail : u.email ?? null,
  }
}

export async function loadInstallAccountState(admin: SupabaseClient, orgId: string, withOptions: boolean): Promise<InstallAccountState> {
  const db = orgDb(admin, orgId)
  const { data: org } = await admin.from('orgs').select('install_scheduling_user_id').eq('id', orgId).maybeSingle()
  const currentId: string | null = org?.install_scheduling_user_id ?? null

  let current: InstallAccountOption | null = null
  let problem: InstallAccountProblem | null = null
  let currentProblem: string | null = null
  if (currentId) {
    const { data: u } = await db.from('users').select('id, full_name, email, active').eq('id', currentId).maybeSingle()
    if (!u) {
      problem = { kind: 'missing', name: null }
      currentProblem = 'The saved account is not a person in this company. Pick another.'
    } else {
      current = await optionFor(admin, u as UserRow)
      const name = nameOf(u as UserRow)
      if (!current) {
        problem = { kind: 'disconnected', name }
        currentProblem = `${name}'s calendar isn't connected. Reconnect it or pick someone else.`
      } else if ((u as UserRow).active === false) {
        problem = { kind: 'inactive', name }
        currentProblem = `${name} is no longer active. Pick someone else.`
      }
    }
  }
  const upcomingInstalls = currentId && withOptions ? await upcomingInstallEventCount(admin, orgId) : null

  const options: InstallAccountOption[] = []
  if (withOptions) {
    const { data: users } = await db.from('users').select('id, full_name, email, active').eq('active', true).order('full_name')
    const rows = (users ?? []) as UserRow[]
    const connected = await calendarConnectedUserIds(admin, rows.map((r) => r.id))
    const found = await Promise.all(rows.filter((r) => connected.has(r.id)).map((r) => optionFor(admin, r)))
    for (const o of found) if (o) options.push(o)
  }
  return { current, problem, currentProblem, upcomingInstalls, options }
}

export type SaveInstallAccountResult =
  | { ok: true; unchanged?: boolean }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string; canOverride?: boolean; upcomingInstalls?: number }

const MIN_REASON = 5

export async function saveInstallAccount(
  admin: SupabaseClient,
  orgId: string,
  userId: string,
  opts: { actorId?: string; overrideReason?: string } = {}
): Promise<SaveInstallAccountResult> {
  if (typeof userId !== 'string' || !/^[0-9a-f-]{36}$/i.test(userId)) return { ok: false, status: 400, error: 'Pick a person from the list.' }
  const db = orgDb(admin, orgId)
  const { data: u } = await db.from('users').select('id, full_name, email, active').eq('id', userId).maybeSingle()
  if (!u) return { ok: false, status: 404, error: 'That person is not in this company.' }
  if ((u as UserRow).active === false) return { ok: false, status: 400, error: `${nameOf(u as UserRow)} is not active.` }
  const option = await optionFor(admin, u as UserRow)
  if (!option) return { ok: false, status: 400, error: `${nameOf(u as UserRow)} has no calendar connected. They connect it first, then you can pick them.` }

  const { data: org } = await admin.from('orgs').select('install_scheduling_user_id').eq('id', orgId).maybeSingle()
  if (!org) return { ok: false, status: 404, error: 'Company not found.' }
  const currentId: string | null = org.install_scheduling_user_id ?? null
  if (currentId === userId) return { ok: true, unchanged: true }

  if (currentId) {
    // The block exists because events live on the CURRENT account's calendar and the new account's token could neither move
    // nor remove them. It never traps the owner: a current account that cannot be used (gone, inactive, disconnected) has
    // nothing the guard protects, and for a working one the owner can override with a typed reason.
    const state = await loadInstallAccountState(admin, orgId, false)
    if (!state.problem) {
      const count = await upcomingInstallEventCount(admin, orgId)
      if (count === null) return { ok: false, status: 500, error: 'Could not check upcoming installs. Try again.' }
      if (count > 0) {
        const reason = (opts.overrideReason ?? '').trim()
        if (reason.length < MIN_REASON) {
          return {
            ok: false,
            status: 409,
            canOverride: true,
            upcomingInstalls: count,
            error: `${count} upcoming install${count === 1 ? ' is' : 's are'} on ${state.current?.name ?? 'the current account'}'s calendar. Their invites stay on that calendar and will not follow the change. Move or unschedule them first, or change it anyway and say why.`,
          }
        }
        console.warn('install account changed over upcoming installs', JSON.stringify({ orgId, actorId: opts.actorId ?? null, from: currentId, to: userId, upcomingInstalls: count, reason: reason.slice(0, 300) }))
      }
    }
  }

  const { error } = await admin.from('orgs').update({ install_scheduling_user_id: userId }).eq('id', orgId)
  if (error) {
    console.error('saveInstallAccount failed', error.message)
    return { ok: false, status: 500, error: 'Could not save. Try again.' }
  }
  return { ok: true }
}
