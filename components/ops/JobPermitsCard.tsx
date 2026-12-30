'use client'

/**
 * The job's permits (Production tab). One permit or none: the same line and three buttons as always, one tap per real event. Several, or
 * a company with project tools (home builders): one line per permit, details on tap. Rules: lib/job-permits.ts; writes: the /permit and
 * /permits routes. Before the database update is in, only the line and its buttons show.
 */
import { ChevronRight, MoreHorizontal } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'

import JobPermitPanel from '@/components/ops/JobPermitPanel'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { MoreMenu, type MoreMenuItem } from '@/components/ui/more-menu'
import { toast } from '@/components/ui/toast'
import { formatMoney } from '@/lib/format'
import { failedNotes, failedWithoutReinspection, permitBadge, permitNeeds, waitingForResult, type JobPermit, type JobPermitsPayload } from '@/lib/job-permits'
import type { PermitAction } from '@/lib/job-status-events'
import { ymdLabel } from '@/lib/ymd-label'

type OldPermit = { permit_required: boolean; permit_status: string; permit_number: string | null }

/** What a permit's line says between its name and its badge (computers; a phone shows the name and the badge). */
function permitLine(p: JobPermit, data: Extract<JobPermitsPayload, { ready: true }>): string {
  const [failed] = failedWithoutReinspection(p.inspections)
  if (failed) return [`${failed.type} permit inspection ${ymdLabel(failed.date)}.`, ...failedNotes(p, failed, data.stages, data.todayYmd)].join(' ')
  const [unsaid] = waitingForResult(p.inspections, data.todayYmd)
  if (unsaid) return `${unsaid.type} permit inspection was ${ymdLabel(unsaid.date)}`
  const next = p.inspections.find((i) => i.result === 'scheduled')
  if (next) return `${next.type} permit inspection ${ymdLabel(next.date)}`
  const passed = p.inspections.filter((i) => i.result === 'passed').length
  return passed ? `${passed} permit ${passed === 1 ? 'inspection' : 'inspections'} passed` : p.pulledBy ? `Pulled by ${p.pulledBy}` : ''
}

export default function JobPermitsCard({ jobId, jobStatus, old, builder, onChanged, onCostAdded }: { jobId: string; jobStatus: string; old: OldPermit; /** Project tools on: the list is always drawn and "Add permit" is a button. */ builder: boolean; onChanged: () => Promise<unknown> | void; /** A fee went into the job's costs: whatever shows costs reads them again. */ onCostAdded?: () => void }) {
  const [data, setData] = useState<JobPermitsPayload | null>(null)
  const [failed, setFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const tapping = useRef(false)
  const [showRemoved, setShowRemoved] = useState(false)
  // `n` keeps the open form (and what is typed in it) when the job's old permit becomes a row and gets its id.
  const [open, setOpen] = useState<{ n: number; id: string | null; isNew: boolean } | null>(null)
  const opened = useRef(0)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/ops/jobs/${jobId}/permits`, { cache: 'no-store' })
      if (!res.ok) throw new Error(String(res.status))
      const d = (await res.json()) as JobPermitsPayload
      setData(d.ready === true ? d : { ready: false })
      setFailed(false)
    } catch {
      setFailed(true)
    }
  }, [jobId])
  useEffect(() => void load(), [load])

  const changed = useCallback(async () => {
    await Promise.all([load(), onChanged()])
  }, [load, onChanged])

  const tap = async (action: PermitAction, permitNumber?: string) => {
    if (tapping.current) return
    tapping.current = true
    setBusy(true)
    try {
      const res = await fetch(`/api/ops/jobs/${jobId}/permit`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, permit_number: permitNumber }) })
      if (!res.ok) toast.error(((await res.json().catch(() => null)) as { error?: string } | null)?.error || 'Could not save. Try again.')
    } catch (error) {
      console.error('Error saving permit:', error)
      toast.error('Could not save. Try again.')
    }
    await changed()
    tapping.current = false
    setBusy(false)
  }

  /** One tap, as always; it asks only when a fee of this permit is in the job's costs, because that stays. */
  const notNeeded = async () => {
    const costs = live.flatMap((p) => [p, ...p.inspections]).filter((x) => x.inCosts)
    const total = costs.every((x) => x.costAmount !== null) ? formatMoney(costs.reduce((sum, x) => sum + (x.costAmount ?? 0), 0)) : 'The permit fee'
    if (costs.length && !(await confirmDialog({ title: 'No permit needed?', description: `${total} already in job costs stays there. To take it off, remove the cost on the Money tab.`, confirmLabel: 'No permit needed' }))) return
    await tap('not_needed')
  }

  const cancelled = jobStatus === 'cancelled'
  const list = data?.ready ? data : null
  const live = list ? list.permits.filter((p) => !p.removed).sort((a, b) => permitBadge(a, list.todayYmd).rank - permitBadge(b, list.todayYmd).rank) : []
  const removed = list ? list.permits.filter((p) => p.removed) : []
  const several = live.length > 1
  const asRows = !!list && (several || (builder && live.length === 1))
  const mayEdit = !cancelled && (list ? list.canEdit : true)
  const show = (id: string | null, isNew = false) => {
    lastOpen.current = null
    setOpen({ n: ++opened.current, id, isNew })
  }
  // The old permit gets its id a moment before the list is read again: keep showing the one that is open.
  const lastOpen = useRef<JobPermit | null>(null)
  if (open && !open.isNew && list) lastOpen.current = list.permits.find((p) => p.id === open.id) ?? lastOpen.current
  const openPermit = open && !open.isNew ? lastOpen.current : null
  // The add button is on the card for a builder or a job that already has several; everybody else finds it under More.
  const addShown = mayEdit && !!list && (builder || several)
  const menu: MoreMenuItem[] = !list ? [] : [
    ...(!asRows && live.length === 1 ? [{ key: 'details', label: 'Permit details', onSelect: () => show(live[0].id) }] : []),
    ...(mayEdit && !addShown ? [{ key: 'add', label: live.length ? 'Add another permit' : 'Add a permit with details', onSelect: () => show(null, true) }] : []),
    ...(removed.length ? [{ key: 'removed', label: showRemoved ? 'Hide removed permits' : `Show removed permits (${removed.length})`, onSelect: () => setShowRemoved((v) => !v) }] : []),
  ]
  const needs = list && !asRows ? permitNeeds(live, list.todayYmd, jobStatus, list.stages) : []
  const outline = 'min-h-[44px] px-4 py-2 border border-gray-300 text-[#2c2c2a] rounded-lg text-sm font-medium hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300'

  const row = (p: JobPermit) => {
    const badge = list ? permitBadge(p, list.todayYmd) : null
    return (
      <li key={p.id ?? 'old'}>
        <button type="button" onClick={() => show(p.id)} className="flex min-h-[48px] w-full min-w-0 items-center gap-x-3 text-left text-ink hover:bg-inset">
          {/* On a phone the badge drops under a name that does not fit beside it: the name is never cut. */}
          <span className="flex min-w-0 flex-1 items-center gap-x-3 gap-y-1 max-sm:flex-wrap max-sm:py-1">
            <span className="min-w-0 text-base font-semibold max-sm:grow max-sm:break-words sm:shrink-0 sm:max-w-[50%] sm:truncate">{p.type}{p.number ? <span className="font-normal"> #{p.number}</span> : null}</span>
            <span className="min-w-0 flex-1 truncate text-ui-sm max-sm:hidden">{p.removed || !list ? '' : permitLine(p, list)}</span>
            {p.removed || !badge ? <Badge>Removed</Badge> : <Badge tone={badge.tone} className="shrink-0">{badge.label}</Badge>}
          </span>
          <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0" strokeWidth={1.75} />
        </button>
      </li>
    )
  }

  return (
    <div data-job-tab="crews" id="job-permit" className="flex scroll-mt-32 flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-white p-4 shadow-sm lg:scroll-mt-20" data-fix="permit_pending permit_reinspect permit_result permit_expiring">
      <h2 className="text-base sm:text-lg font-semibold text-gray-900 max-sm:flex-1">{several ? 'Permits' : 'Permit'}</h2>
      {asRows ? <span className="flex-1 max-sm:hidden" /> : (
        <p className="min-w-0 flex-1 basis-40 text-sm text-[#2c2c2a] max-sm:order-last max-sm:flex-none max-sm:basis-full">
          {!old.permit_required
            ? 'No permit on file.'
            : old.permit_status === 'approved'
              ? `Permit approved${old.permit_number ? ` · #${old.permit_number}` : ''}`
              : old.permit_status === 'denied'
                ? 'Permit denied'
                : `Permit applied for${old.permit_number ? ` · #${old.permit_number}` : ''} — waiting on approval`}
        </p>
      )}
      <div className="flex flex-wrap items-center gap-2 max-sm:justify-end">
        {mayEdit && !several && (
          <>
            {!old.permit_required && (
              <button type="button" onClick={() => void tap('applied')} disabled={busy} className={outline}>We applied for a permit</button>
            )}
            {old.permit_required && old.permit_status !== 'approved' && (
              <button
                type="button"
                onClick={() => {
                  const number = window.prompt('Permit number (optional)', old.permit_number || '')
                  if (number === null) return
                  void tap('approved', number)
                }}
                disabled={busy}
                className={outline}
              >
                Permit approved
              </button>
            )}
            {old.permit_required && (
              <button type="button" onClick={() => void notNeeded()} disabled={busy} className="min-h-[44px] px-4 py-2 max-sm:px-0 text-sm font-medium text-[#2c2c2a] underline underline-offset-2 disabled:no-underline disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed">
                {busy ? 'Saving…' : 'No permit needed'}
              </button>
            )}
          </>
        )}
        {addShown ? <Button variant="secondary" size="sm" onClick={() => show(null, true)}>Add permit</Button> : null}
        {menu.length ? <MoreMenu items={menu} label="More for permits" icon={<MoreHorizontal className="h-5 w-5" strokeWidth={1.75} />} /> : null}
      </div>

      {failed ? (
        <p role="alert" className="flex basis-full flex-wrap items-center gap-x-3 text-sm font-medium text-ink">
          Couldn’t load the permit details.
          <Button variant="secondary" size="sm" onClick={() => void load()}>Try again</Button>
        </p>
      ) : null}
      {needs.length ? (
        <ul className="order-last w-full min-w-0 space-y-1" data-testid="permit-needs">
          {needs.map((n) => (
            <li key={n.message}>
              <button type="button" onClick={() => show(live[0].id)} className="flex min-h-[44px] w-full items-center gap-3 text-left text-sm font-semibold text-ink hover:bg-inset">
                <span className="min-w-0 flex-1 break-words">{n.message}</span>
                <ChevronRight aria-hidden="true" className="h-5 w-5 shrink-0" strokeWidth={1.75} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {asRows || (showRemoved && removed.length > 0) ? (
        <ul className="order-last w-full min-w-0 divide-y divide-surface-line" data-testid="permit-list">
          {asRows ? live.map(row) : null}
          {showRemoved ? removed.map(row) : null}
        </ul>
      ) : null}

      {list && open && (open.isNew || openPermit) ? (
        <JobPermitPanel
          key={open.n}
          jobId={jobId}
          permit={openPermit}
          data={list}
          readOnly={!mayEdit}
          onClose={() => setOpen(null)}
          onAdopted={(id) => setOpen((o) => (o ? { ...o, id } : o))}
          onChanged={changed}
          onCostAdded={onCostAdded}
        />
      ) : null}
    </div>
  )
}
