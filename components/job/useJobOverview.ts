'use client'

/**
 * What the Overview says about each record, read from the routes each card already uses (every permission stays theirs).
 * A read that was refused leaves its tile out; one that failed says so; neither is ever shown as zero.
 */
import { useEffect, useState } from 'react'

import type { ChangeOrderLite, PoLite, StageLite } from '@/lib/job-overview'
import type { JobPermit, PermitStage } from '@/lib/job-permits'

/** undefined = still reading, null = not this person's to see, 'failed' = could not read. */
export type Read<T> = T | null | 'failed' | undefined

export const ok = <T,>(r: Read<T>): r is T => r !== undefined && r !== null && r !== 'failed'

async function read<T>(url: string, pick: (d: Record<string, unknown>) => T | null | undefined): Promise<T | null | 'failed'> {
  try {
    const res = await fetch(url, { cache: 'no-store' })
    if (res.status === 401 || res.status === 403 || res.status === 404) return null
    if (!res.ok) return 'failed'
    return pick((await res.json()) as Record<string, unknown>) ?? 'failed'
  } catch {
    return 'failed'
  }
}

const list = <T,>(v: unknown): T[] | null => (Array.isArray(v) ? (v as T[]) : null)

export type ActivityLine = { id: string; at: string; who: string; text: string }
export type OverviewInvoices = { invoices: Array<{ id: string; status: string; due_at?: string | null }>; owed: Record<string, number> }
export type OverviewCosts = { lines: number; total: number | null }
export type OverviewBudget = { totalBudget: number; totalActual: number }

/** The permit list with the company's own day; no permits before the database update is in. */
export type OverviewPermits = { permits: JobPermit[]; todayYmd: string; stages: PermitStage[] }

export type JobOverviewData = {
  orders: Read<PoLite[]>
  invoices: Read<OverviewInvoices>
  documents: Read<number>
  /** The papers filed on the customer (the file's Files shows them too); null = not asked, or not this person's. */
  customerDocs: Read<{ count: number; contracts: number }>
  photos: Read<number>
  costs: Read<OverviewCosts>
  stages: Read<StageLite[]>
  budget: Read<OverviewBudget>
  permits: Read<OverviewPermits>
  history: Read<ActivityLine[]>
  thread: Read<ActivityLine[]>
}

const EMPTY: JobOverviewData = { orders: undefined, invoices: undefined, documents: undefined, customerDocs: undefined, photos: undefined, costs: undefined, stages: undefined, budget: undefined, permits: undefined, history: undefined, thread: undefined }

export function useJobOverview(a: {
  jobId: string
  /** Read (again) each time this turns true: the Overview is showing. */
  active: boolean
  billing: boolean
  /** Bumped when money changed: read again. */
  version: number
  costs: boolean
  /** The plan's job costs: purchase orders and the cost ledger. Off = neither is read. */
  jobCosts: boolean
  projectTools: boolean
  /** Inside the customer file: its customer's own papers count as documents too. */
  customerId: string | null
  /** The Customer File's conversation for this deal; null = the job's own notes (the page already holds them). */
  threadDealId: string | null
}): JobOverviewData {
  const [data, setData] = useState<JobOverviewData>(EMPTY)
  const { jobId, active, billing, version, costs, jobCosts, projectTools, threadDealId, customerId } = a
  useEffect(() => {
    if (!active) return
    let live = true
    const put = <K extends keyof JobOverviewData>(key: K, p: Promise<JobOverviewData[K]> | null) => {
      void (p ?? Promise.resolve(null as JobOverviewData[K])).then((v) => { if (live) setData((d) => ({ ...d, [key]: v })) })
    }
    const job = `/api/ops/jobs/${jobId}`
    put('orders', jobCosts ? read(`/api/ops/purchase-orders?jobId=${jobId}`, (d) => list<PoLite>(d.orders)) : null)
    put('invoices', billing ? read(`${job}/invoices`, (d) => (Array.isArray(d.invoices) ? { invoices: d.invoices as OverviewInvoices['invoices'], owed: (d.owed ?? {}) as Record<string, number> } : null)) : null)
    put('documents', read(`${job}/documents`, (d) => list<{ status?: string }>(d.documents)?.filter((x) => x.status !== 'superseded').length))
    put('customerDocs', customerId ? read(`/api/customers/${customerId}/documents`, (d) => {
      const rows = list<{ category?: string }>(d.documents)
      return rows ? { count: rows.length, contracts: rows.filter((x) => x.category === 'contract').length } : null
    }) : null)
    put('photos', read(`${job}/photos`, (d) => list(d.photos)?.length))
    put('costs', costs && jobCosts ? read(`${job}/cost-lines`, (d) => {
      const s = d.summary as { total?: number; lineCount?: number } | null | undefined
      return Array.isArray(d.costLines) ? { lines: s?.lineCount ?? d.costLines.length, total: typeof s?.total === 'number' ? s.total : null } : null
    }) : null)
    put('stages', projectTools ? read(`${job}/schedule`, (d) => list<StageLite>(d.stages)) : null)
    put('budget', projectTools && costs ? read(`${job}/budget`, (d) => {
      const v = d.view as { totalBudget?: number; totalActual?: number } | undefined
      return v && typeof v.totalBudget === 'number' && typeof v.totalActual === 'number' ? { totalBudget: v.totalBudget, totalActual: v.totalActual } : null
    }) : null)
    put('permits', read(`${job}/permits`, (d) => (d.ready === true && Array.isArray(d.permits) ? { permits: d.permits as JobPermit[], todayYmd: String(d.todayYmd), stages: (d.stages ?? []) as PermitStage[] } : { permits: [], todayYmd: '', stages: [] })))
    put('history', read(`${job}/history?page=0`, (d) => list<{ id: string; at: string; by: string | null; lines: string[]; note: string | null }>(d.entries)?.slice(0, 3).map((h) => ({ id: `h-${h.id}`, at: h.at, who: h.by ?? 'Automatic', text: [...h.lines, h.note].filter(Boolean).join('; ') }))))
    put('thread', threadDealId ? read(`/api/threads/${threadDealId}/messages?scope=deal&surface=job&humanOnly=1`, (d) => list<{ id: string; created_at: string; author_name: string | null; body: string; deleted_at?: string | null }>(d.messages)?.filter((m) => !m.deleted_at && m.body).slice(0, 3).map((m) => ({ id: `m-${m.id}`, at: m.created_at, who: m.author_name ?? 'Someone', text: m.body }))) : null)
    return () => { live = false }
  }, [jobId, active, billing, version, costs, jobCosts, projectTools, threadDealId, customerId])
  return data
}

/** The newest three across notes and history. */
export function recentLines(...sources: Array<Read<ActivityLine[]>>): ActivityLine[] {
  return sources.flatMap((s) => (ok(s) ? s : [])).sort((x, y) => y.at.localeCompare(x.at)).slice(0, 3)
}

export type { ChangeOrderLite }
