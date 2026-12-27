/** Server reads for the project pages. The rules are in lib/projects-list.ts. */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadCrewDaySettings } from '@/lib/crew-day-db'
import { loadOrgTimeZone } from '@/lib/cron-orgs'
import { resolveIsFieldRole, type EffectivePermissionsResult } from '@/lib/effective-permissions'
import { hasFinancials } from '@/lib/financials-access'
import { loadStatusSince } from '@/lib/job-changes'
import { collectionInvoiceFields, loadJobInvoiceFacts, type JobInvoiceFacts } from '@/lib/job-invoice-tax'
import type { JobTradeFacts } from '@/lib/job-trades'
import { loadJobTradeFacts } from '@/lib/job-trades-db'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { loadBoardPayments } from '@/lib/ops-board-money'
import { attachBoardCatchUps } from '@/lib/job-catch-up-db'
import { isStuck, jobGroup, rowAging, whenBucket, workClock } from '@/lib/ops-groups'
import { loadWorkBoardSettings } from '@/lib/work-board-settings'
import { activeTrades, loadOrgTrades, sortTradeSlugs, tradeLabel } from '@/lib/org-trades'
import { canViewAllProjects, canViewManagedProjects, isRepLikeCustomerRecordRole } from '@/lib/permissions'
import { countedJobs, nextDate, projectOwedCents, projectState, projectTradeChips, projectValueCents, type DatedJob, type ProjectJobRow, type ProjectListRow, type ProjectTradeSource, type TradeChip } from '@/lib/projects-list'
import { daysBetweenYmd, ymdInZone } from '@/lib/service-plans'
import { orgDb } from '@/lib/supabase/org-db'
import { IN_CHUNK, fetchSupabaseAllPages } from '@/lib/supabase-fetch-all-pages'
import { chunks } from '@/lib/id-chunks'

/** One project's trades as words ("Roofing · Gutters"), for the project page. A failed read shows a dash, never a guess. */
export async function projectTradeNames(admin: SupabaseClient, orgId: string, project: ProjectTradeSource & { id: string }): Promise<string> {
  try {
    const { data, error } = await admin.from('production_jobs').select('id, status, job_type').eq('org_id', orgId).eq('project_id', project.id)
    if (error) throw new Error(error.message)
    const jobs = (data ?? []) as ProjectJobRow[]
    const orgTrades = await loadOrgTrades(admin, orgId)
    const facts = await loadJobTradeFacts(admin, orgId, jobs.map((j) => j.id), orgTrades)
    return projectTradeChips({ ...project, production_jobs: jobs }, facts, orgTrades).map((t) => t.label).join(' · ') || '—'
  } catch (e) {
    console.error('[projects] trades failed', e)
    return '—'
  }
}

type Caller = { id: string; org_id: string; role: string; custom_role_id?: string | null; region_id?: string | null; team_id?: string | null }

/** What of the work and money a person may see on the list. Each answer is an existing rule; nothing is decided here. */
export type ProjectsAccess = {
  /** Dates, crews, days in status and the price: everyone the project page opens for, except a field role (by role or custom role name). */
  work: boolean
  /** Owed on a row: job billing (`money:record`), the gate of the job page's Payments box. */
  owed: boolean
  /** Dollar totals on the tiles: company financials (`reports:financials`), as the Jobs board's totals. */
  totals: boolean
}

export async function projectsAccess(admin: SupabaseClient, profile: Caller, permissions: EffectivePermissionsResult): Promise<ProjectsAccess> {
  if (await resolveIsFieldRole(admin, profile)) return { work: false, owed: false, totals: false }
  return { work: true, owed: await callerCanAccessJobBilling(admin, profile).catch(() => false), totals: hasFinancials(permissions) }
}

type Person = { id: string; full_name: string | null; region_id: string | null; team_id: string | null }

/** Whose projects this person sees: null = the whole company's. Managers: their region or team; everyone else: their own. */
function scopedPeople(profile: Caller, people: readonly Person[]): string[] | null {
  if (canViewAllProjects(profile.role)) return null
  if (!canViewManagedProjects(profile.role)) return [profile.id]
  const role = String(profile.role || '').toLowerCase()
  const mine = role === 'regional_manager' && profile.region_id
    ? people.filter((u) => u.region_id === profile.region_id)
    : (role === 'manager' || role === 'sales_manager') && profile.team_id ? people.filter((u) => u.team_id === profile.team_id) : []
  return Array.from(new Set([profile.id, ...mine.map((u) => u.id)]))
}

type JobRow = DatedJob & { sale_date: string | null; started_at: string | null; completed_at: string | null; materials_status: string | null; catch_up?: { stuck: boolean; reasons?: string[] }; sale_amount: number | null; allow_close_with_balance: boolean | null; close_balance_by: string | null; assigned_crew?: { name: string | null } | null; assigned_sub?: { company_name: string | null } | null }
type ProjectRow = Omit<ProjectTradeSource, 'production_jobs'> & { id: string; created_at: string; address_text: string | null; status: string | null; opportunity_id: string | null; owner_user_id: string | null; customers: { name: string | null } | null; leads: { homeowner_name: string | null } | null; production_jobs?: JobRow[] | JobRow | null }

const PROJECT_COLUMNS =
  'id, created_at, address_text, project_type, scope_of_work, status, opportunity_id, owner_user_id, customers(name), leads(homeowner_name), production_jobs(id, status, job_type, scheduled_date, sale_date, started_at, completed_at, materials_status, sale_amount, allow_close_with_balance, close_balance_by, assigned_crew:crews(name), assigned_sub:sub_contractors(company_name))'

/** What the board's group and stuck rules read (`assigned_*`, dates, money fields); the loaded job has every one of them. */
type BoardJob = Parameters<typeof isStuck>[0]

const one = <T,>(v: T | T[] | null | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

/** The projects this person may list, newest first, past the database's 1,000-row stop. */
async function readProjects(admin: SupabaseClient, profile: Caller, people: string[] | null): Promise<ProjectRow[]> {
  const db = orgDb(admin, profile.org_id)
  const read = (column?: 'owner_user_id' | 'opportunity_id', ids: string[] = []) =>
    fetchSupabaseAllPages<ProjectRow>((from, to) => {
      const q = db.from('projects').select(PROJECT_COLUMNS)
      return (column ? q.in(column, ids) : q).order('created_at', { ascending: false }).order('id').range(from, to)
    })
  if (!people) return read()
  // Closers: only deals they own, not where they appear only as setter. Managers: their people's, either way.
  const columns = !canViewManagedProjects(profile.role) && isRepLikeCustomerRecordRole(profile.role) ? (['owner_user_id'] as const) : (['owner_user_id', 'setter_user_id'] as const)
  const deals = await Promise.all(columns.flatMap((column) => chunks(people, IN_CHUNK).map((ids) =>
    fetchSupabaseAllPages<{ id: string }>((from, to) => db.from('opportunities').select('id').in(column, ids).order('id').range(from, to)))))
  const dealIds = Array.from(new Set(deals.flat().map((d) => d.id)))
  const parts = await Promise.all([...chunks(people, IN_CHUNK).map((ids) => read('owner_user_id', ids)), ...chunks(dealIds, IN_CHUNK).map((ids) => read('opportunity_id', ids))])
  const byId = new Map(parts.flat().map((p) => [p.id, p]))
  return Array.from(byId.values()).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
}

export type ProjectsListData = { rows: ProjectListRow[]; trades: TradeChip[]; error: string | null }

/**
 * Everything the Projects list shows, read in batches (never one read per project). The money is the Jobs board's: the same payments and
 * invoice loaders and THE collection rule, so Owed is the job page's number. What the person may not see is never put on a row.
 */
export async function loadProjectsList(admin: SupabaseClient, profile: Caller, access: ProjectsAccess, now: Date = new Date()): Promise<ProjectsListData> {
  const orgId = profile.org_id
  const db = orgDb(admin, orgId)
  // Company reads that do not depend on the projects start now.
  const company = Promise.all([loadOrgTrades(admin, orgId), loadOrgTimeZone(admin, orgId), loadCrewDaySettings(admin, orgId), loadWorkBoardSettings(admin, orgId)])
  company.catch(() => undefined)
  const everyone = fetchSupabaseAllPages<Person>((from, to) => db.from('users').select('id, full_name, region_id, team_id').order('id').range(from, to))
  everyone.catch(() => undefined)

  let projects: ProjectRow[]
  try {
    // Only a manager's list depends on who is on the team; nobody else waits for the names.
    projects = await readProjects(admin, profile, scopedPeople(profile, canViewManagedProjects(profile.role) ? await everyone : []))
  } catch (e) {
    console.error('[projects] list failed', e)
    return { rows: [], trades: [], error: 'Projects could not be loaded. Reload to try again.' }
  }
  const jobs = projects.flatMap((p) => ([] as JobRow[]).concat(p.production_jobs ?? []))
  const jobIds = jobs.map((j) => j.id)
  const live = jobs.filter((j) => j.status !== 'cancelled').map((j) => j.id)
  const dealIds = Array.from(new Set(projects.map((p) => p.opportunity_id).filter((x): x is string => !!x)))

  const [orgTrades, timeZone, crewDay, board] = await company
  const names = new Map((await everyone.catch((): Person[] => [])).map((u) => [u.id, u.full_name]))
  const clock = workClock(now, timeZone, crewDay.weekStartDay)
  let error: string | null = null
  // A finished job with no price is only "still to collect" when it is billed by the hour: the one invoice fact the stuck rule needs.
  const invoiceIds = access.owed ? live : access.work ? jobs.filter((j) => j.status === 'complete' && !(Number(j.sale_amount) > 0)).map((j) => j.id) : []
  const [facts, dealOwners, since, payments, invoices] = await Promise.all([
    loadJobTradeFacts(admin, orgId, jobIds, orgTrades).catch((e: Error) => {
      console.error('[projects] trades failed:', e.message)
      error = 'Trades and crews could not be checked. Reload to try again.'
      return new Map<string, JobTradeFacts>()
    }),
    Promise.all(chunks(dealIds, IN_CHUNK).map((ids) => db.from('opportunities').select('id, owner_user_id').in('id', ids))).then(
      (parts) => new Map(parts.flatMap((r) => ((r.data ?? []) as unknown as Array<{ id: string; owner_user_id: string | null }>).map((o) => [o.id, o.owner_user_id] as const)))
    ),
    access.work ? loadStatusSince(admin, orgId, jobs.filter((j) => j.status !== 'cancelled' && j.status !== 'collected')) : new Map<string, string>(),
    access.owed ? loadBoardPayments(admin, live) : null,
    invoiceIds.length > 0 ? loadJobInvoiceFacts(admin, invoiceIds).catch((e: Error) => { console.error('[projects] invoices failed:', e.message); return null }) : new Map<string, JobInvoiceFacts>(),
    // The board's catch-up summary is part of its stuck rule; off = one settings read. Sets `catch_up` on the jobs.
    access.work ? attachBoardCatchUps(admin, orgId, profile as Parameters<typeof attachBoardCatchUps>[2], jobs, now) : null,
  ])
  const moneyRead = access.owed && payments && invoices ? { payments } : null
  if (access.owed && !moneyRead) error = 'What is owed could not be loaded. Reload to try again.'

  const rows = projects.map((p): ProjectListRow => {
    const { bucket, status, jobId } = projectState(p)
    const counted = countedJobs(p).map((j) => {
      const invoice = collectionInvoiceFields(invoices?.get(j.id))
      return {
        ...j,
        crew: one(j.assigned_sub)?.company_name ?? one(j.assigned_crew)?.name ?? null,
        collected_cents: moneyRead?.payments.collected[j.id] ?? 0,
        invoice_tax_cents: invoice.invoiceTaxCents,
        tm_invoiced_cents: invoice.timeAndMaterialsInvoicedCents,
        tm_pending: invoice.timeAndMaterialsPending,
      }
    })
    const next = access.work ? nextDate(counted, facts, clock.todayYmd) : null
    const from = jobId ? since.get(jobId) : undefined
    const day = (instant: string) => Math.max(0, daysBetweenYmd(ymdInZone(new Date(instant), timeZone), clock.todayYmd))
    const soldOn = status === 'sold' ? counted.find((j) => j.id === jobId)?.sale_date?.slice(0, 10) : undefined
    const days = !access.work ? null : from ? day(from) : soldOn ? Math.max(0, daysBetweenYmd(soldOn, clock.todayYmd)) : null
    // THE Jobs board's rule with the owner's days per stage, job by job, so both screens turn stuck on the same day.
    const stuck = access.work ? counted.filter((j) => j.status === 'on_hold' || isStuck(j as BoardJob, jobGroup(j as BoardJob, true), clock, board.targets)) : []
    const counting = stuck.map((j) => rowAging(j as BoardJob, jobGroup(j as BoardJob, true), clock, board.targets).days ?? -1)
    return {
      id: p.id,
      customer: one(p.customers)?.name || one(p.leads)?.homeowner_name || 'No name',
      address: p.address_text,
      closer: names.get((p.opportunity_id && dealOwners.get(p.opportunity_id)) || '') ?? names.get(p.owner_user_id ?? '') ?? null,
      bucket,
      status,
      days,
      stuck: stuck.length > 0,
      sitting: Math.max(days ?? -1, ...counting) >= 0 ? Math.max(days ?? -1, ...counting) : null,
      trades: projectTradeChips(p, facts, orgTrades),
      next,
      thisWeek: next !== null && !next.started && whenBucket(next.date, clock) === 'w0',
      ...(access.work ? { valueCents: projectValueCents(counted) } : {}),
      ...(access.owed ? { owedCents: moneyRead ? projectOwedCents(counted) : null } : {}),
    }
  })
  // The filter offers the company's own trades: the ones that are on, plus any already on a listed project.
  const slugs = [...activeTrades(orgTrades).map((t) => t.slug), ...rows.flatMap((r) => r.trades.map((t) => t.slug))]
  return { rows, trades: sortTradeSlugs(slugs, orgTrades).map((slug) => ({ slug, label: tradeLabel(slug, orgTrades) })), error }
}
