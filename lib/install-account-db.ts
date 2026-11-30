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

export type InstallAccountState = {
  current: InstallAccountOption | null
  /** Set but not usable now (person gone / inactive / calendar disconnected): shown so the owner sees why. */
  currentProblem: string | null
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
  let currentProblem: string | null = null
  if (currentId) {
    const { data: u } = await db.from('users').select('id, full_name, email, active').eq('id', currentId).maybeSingle()
    if (!u) currentProblem = 'The saved account is not a person in this company. Pick another.'
    else {
      current = await optionFor(admin, u as UserRow)
      if (!current) currentProblem = `${nameOf(u as UserRow)} has no calendar connected. Connect it again or pick someone else.`
      else if ((u as UserRow).active === false) currentProblem = `${nameOf(u as UserRow)} is no longer active. Pick another.`
    }
  }

  const options: InstallAccountOption[] = []
  if (withOptions) {
    const { data: users } = await db.from('users').select('id, full_name, email, active').eq('active', true).order('full_name')
    const rows = (users ?? []) as UserRow[]
    const connected = await calendarConnectedUserIds(admin, rows.map((r) => r.id))
    const found = await Promise.all(rows.filter((r) => connected.has(r.id)).map((r) => optionFor(admin, r)))
    for (const o of found) if (o) options.push(o)
  }
  return { current, currentProblem, options }
}

export type SaveInstallAccountResult =
  | { ok: true; unchanged?: boolean }
  | { ok: false; status: 400 | 404 | 409 | 500; error: string }

export async function saveInstallAccount(admin: SupabaseClient, orgId: string, userId: string): Promise<SaveInstallAccountResult> {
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
    // Events live on the old account's calendar; the new account's token could neither move nor remove them.
    const count = await upcomingInstallEventCount(admin, orgId)
    if (count === null) return { ok: false, status: 500, error: 'Could not check upcoming installs. Try again.' }
    if (count > 0) {
      return {
        ok: false,
        status: 409,
        error: `${count} upcoming install${count === 1 ? ' is' : 's are'} on the current account's calendar. Move or unschedule them first, then change the account.`,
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
