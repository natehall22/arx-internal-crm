'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { Ellipsis } from 'lucide-react'

import AddCostSheet from '@/components/ops/AddCostSheet'
import ScheduleJobModal, { fetchScheduleSubs, type ScheduleTrade, type SubContractor } from '@/components/ops/ScheduleJobModal'
import { finalPhotoTagLabel } from '@/lib/final-photo-tags'
import { beforeYouText, type BeforeYouLine } from '@/lib/before-you'
import { formatInstallDays, formatWallClock12h } from '@/lib/job-trades'
import { tradeLabel, type OrgTradeOption, type Trade } from '@/lib/org-trades'
import PhoneLink from '@/components/PhoneLink'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import MoveHistory from '@/components/schedule/MoveHistory'
import RollButton, { postRoll, type RollOutcome } from '@/components/schedule/RollButton'
import { formatDateWeekday } from '@/lib/format'
import type { InstallDays } from '@/lib/job-trades'
import { toast } from '@/components/ui/toast'
import type { RollReason } from '@/lib/work-order-rolls'

/** A row returned by GET /api/ops/jobs/[id]/trades, plus `label` (the company's name for the trade). */
export interface JobTradeView {
  id: string
  work_order_number: string
  trade: Trade
  label: string
  trade_source: 'auto' | 'manual' | null
  status: string
  scheduled_date: string | null
  scheduled_time_start: string | null
  install_days: number | null
  completed_at: string | null
  sub: { id: string; company_name: string; phone: string | null; has_scheduling_email: boolean } | null
  calendar_sync_error: string | null
  has_calendar_event: boolean
  missing_photo_tags: string[]
  /** false = the company requires no job photos (only the total is shown). */
  photos_required?: boolean
  photo_count: number
  crew_link_url: string | null
  /** The crews ahead of this one on the same property (property tools on only). */
  before_you?: BeforeYouLine[]
  /** Times this crew's day was pushed to a later one (0 when never, or the company doesn't use rolling). */
  roll_count?: number
  /** Server says this trade may be rolled (scheduled, and not day 2+ of a multi-day crew). */
  can_roll?: boolean
  /** Its last day passed, it is not done and the job is open (only where Roll is offered). */
  roll_late?: boolean
  /** The day a roll lands on (the server's). */
  roll_to?: string
  /** A multi-day crew past its last day: the "days left" answers. */
  roll_days?: InstallDays[] | null
}

interface Props {
  jobId: string
  jobLabel: string
  /** Job cancelled → read only. */
  readOnly?: boolean
  /** Bumped by the page's and the file header's "Schedule the crew": open the dialog when exactly one crew has no day, else stay on the list. */
  scheduleAsk?: number
  /** Bumped after the page's header rolled a crew: read the crews again. */
  reloadAsk?: number
  /** The job's "Rolled N×" (all its crews), read with the crews. */
  onJobRolls?: (count: number) => void
  /** Called after any change, and with the loaded list, so the page can refresh job status. */
  onTradesChange?: (trades: JobTradeView[], changed: boolean) => void
  /** The crews could not be read: the page stops waiting for them. */
  onLoadFailed?: () => void
  /** Shows "Add cost" on each crew row. Same rule as the cost-lines route: job board + billing access (the page's `canViewJobBilling`). */
  canAddCost?: boolean
  /** Whether this viewer may see cost amounts (the page's `canViewProfitability`); without it the cost is saved with no amount, as everywhere else. */
  canSeeAmounts?: boolean
  /** After a cost is saved from a crew row: the page refreshes the job's cost totals and profit. */
  onCostAdded?: () => void
  /** The crew written on the job itself (older finished jobs have it without a crew row). The header's Crews tile reads the same. */
  recordCrew?: string | null
  /** The "Fix it" keys this card answers: ringed around the crew rows and "Add a trade". */
  'data-fix'?: string
}

function formatTradeDate(iso: string): string {
  // Bare YYYY-MM-DD: anchor at UTC noon and format in UTC so no timezone shifts the day.
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1, d, 12)).toLocaleDateString('en-US', {
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    timeZone: 'UTC',
  })
}

/**
 * Schedule & crews — one row per trade (roofing, gutters, siding, …). Each crew
 * has its own day(s), sub, invite and photo link, and is marked done on its own
 * as it finishes. Replaces the single "who and when" card.
 */
export default function JobTradesCard({ jobId, jobLabel, readOnly = false, onTradesChange, onLoadFailed, canAddCost = false, canSeeAmounts = true, onCostAdded, recordCrew = null, 'data-fix': dataFix, scheduleAsk = 0, reloadAsk = 0, onJobRolls }: Props) {
  const [trades, setTrades] = useState<JobTradeView[]>([])
  const [canEdit, setCanEdit] = useState(false)
  const [rollEnabled, setRollEnabled] = useState(false)
  const [rollToday, setRollToday] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [subs, setSubs] = useState<SubContractor[]>([])
  const [scheduling, setScheduling] = useState<ScheduleTrade | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [addTrade, setAddTrade] = useState<Trade | ''>('')
  /** The company's trades, from the same response (the server reads org_trades). */
  const [orgTrades, setOrgTrades] = useState<OrgTradeOption[]>([])
  /** The crew row whose "Add cost" sheet is open. */
  const [costFor, setCostFor] = useState<JobTradeView | null>(null)
  /** A lot's "say why" before it is marked done without its photos. */
  const [why, setWhy] = useState<{ t: JobTradeView; message: string; checklistOverride: boolean; text: string } | null>(null)
  const [notice, setNotice] = useState<{ tone: 'ok' | 'warn' | 'error'; text: string } | null>(null)

  const load = useCallback(
    async (changed = false) => {
      try {
        const res = await fetch(`/api/ops/jobs/${jobId}/trades`, { cache: 'no-store' })
        const data = await res.json().catch(() => null)
        if (!res.ok) throw new Error(data?.error || 'Failed to load crews')
        const options = (Array.isArray(data?.orgTrades) ? data.orgTrades : []) as OrgTradeOption[]
        const list = ((data?.trades ?? []) as Omit<JobTradeView, 'label'>[]).map((t) => ({
          ...t,
          label: tradeLabel(t.trade, options),
        }))
        setOrgTrades(options)
        setTrades(list)
        setCanEdit(Boolean(data?.canEdit))
        setRollEnabled(Boolean(data?.rollEnabled))
        setRollToday(typeof data?.roll_today === 'string' ? data.roll_today : null)
        onJobRolls?.(Number(data?.job_rolls) || 0)
        setLoadError(null)
        onTradesChange?.(list, changed)
      } catch (e) {
        setLoadError(e instanceof Error ? e.message : 'Failed to load crews')
        onLoadFailed?.()
      } finally {
        setLoading(false)
      }
    },
    [jobId, onTradesChange, onLoadFailed, onJobRolls]
  )

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (reloadAsk) void load(true)
  }, [reloadAsk]) // eslint-disable-line react-hooks/exhaustive-deps

  const editable = canEdit && !readOnly

  async function openSchedule(t: JobTradeView) {
    const list = await fetchScheduleSubs()
    if (list) setSubs(list) // a failed load keeps the last list
    setScheduling({
      id: t.id,
      trade: t.trade,
      label: t.label,
      scheduled_date: t.scheduled_date,
      scheduled_time_start: t.scheduled_time_start,
      install_days: t.install_days,
      assigned_sub_id: t.sub?.id ?? null,
    })
  }

  const askedRef = useRef(0)
  useEffect(() => {
    if (!scheduleAsk || askedRef.current === scheduleAsk || loading) return
    askedRef.current = scheduleAsk
    const unscheduled = trades.filter((t) => t.status !== 'completed' && !t.scheduled_date)
    if (editable && unscheduled.length === 1) void openSchedule(unscheduled[0])
  }, [scheduleAsk, loading]) // eslint-disable-line react-hooks/exhaustive-deps

  async function act(t: JobTradeView, action: 'complete' | 'reopen' | 'remove', override = false, reason?: string, checklistOverride = false) {
    setBusyId(t.id)
    setNotice(null)
    try {
      const res = await fetch(`/api/ops/jobs/${jobId}/trades`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workOrderId: t.id, action, override, ...(reason ? { reason } : {}), ...(checklistOverride ? { checklistOverride: true } : {}) }),
      })
      const data = await res.json().catch(() => null)
      // A lot that needs its four after photos: the office says why before it is marked done anyway (kept in the job's history).
      if (res.status === 400 && action === 'complete' && data?.needsReason) {
        setWhy({ t, message: String(data.error ?? ''), checklistOverride, text: '' })
        return
      }
      // The job's checklist is still open: the office may complete anyway (written to the job's history with who and when).
      if (res.status === 409 && action === 'complete' && typeof data?.checklistOpen === 'string') {
        if (await confirmDialog({ title: 'Checklist not finished — complete anyway?', description: data.checklistOpen, confirmLabel: 'Complete anyway' })) {
          setBusyId(null)
          return act(t, 'complete', override, reason, true)
        }
        return
      }
      if (res.status === 409 && action === 'complete' && Array.isArray(data?.missingPhotoTags)) {
        const missing = (data.missingPhotoTags as string[]).map((tag) => finalPhotoTagLabel(tag)).join(', ')
        if (await confirmDialog({ title: `${t.label} is missing photos: ${missing}.\n\nMark it done anyway?`, confirmLabel: 'Mark done' })) {
          setBusyId(null)
          return act(t, 'complete', true, undefined, checklistOverride)
        }
        return
      }
      if (!res.ok) throw new Error(data?.error || 'Update failed')
      if (data?.calendarWarning) setNotice({ tone: 'warn', text: data.calendarWarning })
      await load(true)
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'Update failed' })
    } finally {
      setBusyId(null)
    }
  }

  /** "Not ready — roll": the next working day for this crew (the server picks it), through the one schedule writer. */
  async function roll(t: JobTradeView, reason: RollReason | null, daysLeft?: InstallDays): Promise<RollOutcome> {
    const out = await postRoll(t, reason, daysLeft)
    if (out.ok) {
      // `rollToday` is sent only with the company's `lateRolls` switch.
      if (rollToday) toast.success(`${t.label} rolled to ${formatDateWeekday(out.to)}`)
      await load(true)
    }
    return out
  }

  async function unschedule(t: JobTradeView) {
    if (!(await confirmDialog({ title: `Take ${t.label} off the schedule?`, description: t.sub ? `${t.sub.company_name} is sent a cancellation.` : undefined, confirmLabel: 'Unschedule', destructive: true })))
      return
    setBusyId(t.id)
    setNotice(null)
    try {
      const res = await fetch('/api/ops/install-schedule/unassign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ workOrderId: t.id }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) throw new Error(data?.error || 'Failed to unschedule')
      if (data?.calendarWarning) setNotice({ tone: 'warn', text: data.calendarWarning })
      await load(true)
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'Failed to unschedule' })
    } finally {
      setBusyId(null)
    }
  }

  async function remove(t: JobTradeView) {
    if (!(await confirmDialog({ title: `Remove ${t.label} from this job?`, confirmLabel: 'Remove', destructive: true }))) return
    await act(t, 'remove')
  }

  async function submitAddTrade() {
    if (!addTrade) return
    setBusyId('add')
    setNotice(null)
    try {
      const res = await fetch(`/api/ops/jobs/${jobId}/trades`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ trade: addTrade }),
      })
      const data = await res.json().catch(() => null)
      if (!res.ok) throw new Error(data?.error || 'Failed to add trade')
      setAddTrade('')
      await load(true)
    } catch (e) {
      setNotice({ tone: 'error', text: e instanceof Error ? e.message : 'Failed to add trade' })
    } finally {
      setBusyId(null)
    }
  }

  async function copyLink(url: string) {
    try {
      await navigator.clipboard.writeText(url)
      setNotice({ tone: 'ok', text: 'Crew photo link copied.' })
    } catch {
      setNotice({ tone: 'warn', text: `Couldn’t copy. The crew photo link: ${url}` })
    }
  }


  return (
    <div id="job-trades" className="bg-white rounded-xl shadow-sm border p-4 sm:p-6 scroll-mt-20">
      <h2 className="sr-only">Crews</h2>

      <div data-fix={dataFix}>
      {loading ? (
        <p className="text-sm text-[#57574f]">Loading…</p>
      ) : loadError ? (
        <p className="text-sm text-red-800">{loadError}</p>
      ) : (
        <ul className="divide-y divide-gray-100">
          {trades.length === 0 && <li className="py-3 text-sm text-[#2c2c2a]">{recordCrew ? `${recordCrew} is on this job. No crew days are set.` : 'No crews on this job yet.'}</li>}
          {trades.map((t) => {
            const done = t.status === 'completed'
            const busy = busyId === t.id
            const requiredDone = 4 - t.missing_photo_tags.length
            return (
              <li key={t.id} data-fix-item={t.id} className="py-4 first:pt-0 last:pb-0 lg:flex lg:flex-wrap lg:items-start lg:justify-between lg:gap-x-4 lg:gap-y-3">
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-base font-semibold text-[#2c2c2a]">{t.label}</span>
                      {done ? (
                        <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-sm font-semibold text-emerald-900">
                          Done
                        </span>
                      ) : t.scheduled_date ? (
                        <span className="rounded-full bg-brand-100 px-2 py-0.5 text-sm font-semibold text-brand-900">
                          Scheduled
                        </span>
                      ) : (
                        <span className="rounded-full bg-amber-100 px-2 py-0.5 text-sm font-semibold text-amber-900">
                          Not scheduled
                        </span>
                      )}
                    </div>
                    {!done && t.before_you && t.before_you.length > 0 && (
                      <p className="mt-1 text-sm text-[#2c2c2a]" data-testid="before-you">
                        <span className="font-semibold">Before you: </span>
                        {t.before_you.map(beforeYouText).join(' · ')}
                      </p>
                    )}
                    {/* A phone: the date and company, then the number and the photo count on one line. */}
                    <div className="mt-1 flex flex-wrap items-center gap-x-3 text-sm text-[#2c2c2a]">
                      {(t.scheduled_date || t.sub) && (
                        <span className="max-sm:basis-full">
                          {t.scheduled_date ? `${formatTradeDate(t.scheduled_date)} · ${formatInstallDays(t.install_days)}${t.install_days === 0.5 && t.scheduled_time_start ? ` · starts ${formatWallClock12h(t.scheduled_time_start)}` : ''}` : ''}
                          {t.scheduled_date && t.sub ? ' · ' : ''}
                          {t.sub ? <span>{t.sub.company_name}</span> : null}
                        </span>
                      )}
                      {t.sub?.phone && <PhoneLink value={t.sub.phone} className="inline-flex min-h-tap items-center text-brand-800 hover:underline" />}
                      {t.scheduled_date && t.photos_required === false && t.photo_count > 0 && (
                        <span className="sm:basis-full">Photos: {t.photo_count}</span>
                      )}
                      {t.scheduled_date && t.photos_required !== false && (
                        <span className={`sm:basis-full ${requiredDone === 4 ? 'text-emerald-800' : ''}`}>
                          Photos {requiredDone}/4{t.photo_count > requiredDone ? ` · ${t.photo_count} total` : ''}
                        </span>
                      )}
                    </div>
                    {t.sub && !t.sub.has_scheduling_email && !done && (
                      <p className="mt-0.5 text-sm font-medium text-[#9a3412]">No scheduling email — sub isn&apos;t sent the invite</p>
                    )}
                    {t.calendar_sync_error && (
                      <p className="mt-0.5 text-sm font-medium text-[#9a3412]">Calendar invite failed — reschedule to retry</p>
                    )}
                    {rollEnabled && (t.roll_count ?? 0) > 0 ? <MoveHistory workOrderId={t.id} rolls={t.roll_count ?? 0} className="mt-1 block" late={rollToday !== null} /> : null}
                  </div>
                </div>

                {editable && (
                  <div className="relative mt-3 flex flex-wrap justify-end gap-2 max-lg:justify-start lg:mt-0 lg:shrink-0">
                    {!done && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void openSchedule(t)}
                        className="min-h-[44px] rounded-lg border border-gray-300 px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink"
                      >
                        {t.scheduled_date ? 'Change' : 'Schedule'}
                      </button>
                    )}
                    {!done && t.scheduled_date && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void act(t, 'complete')}
                        className="min-h-[44px] rounded-lg border border-gray-300 px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:ring-1 disabled:ring-inset disabled:ring-gray-400"
                      >
                        Mark done
                      </button>
                    )}
                    {!done && t.roll_late && t.can_roll && t.roll_to ? (
                      <RollButton compact label={`Roll to ${formatDateWeekday(t.roll_to)}`} days={t.roll_days} onRoll={(r, d) => roll(t, r, d)} />
                    ) : null}
                    {done && (
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => void act(t, 'reopen')}
                        className="min-h-[44px] rounded-lg border border-gray-300 px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
                      >
                        Reopen
                      </button>
                    )}
                    {(!done || canAddCost) && (
                      <details data-testid="crew-more">
                        <summary aria-label="More" className="flex h-11 w-11 cursor-pointer list-none items-center justify-center rounded-lg border border-gray-300 text-[#2c2c2a] [&::-webkit-details-marker]:hidden">
                          <Ellipsis aria-hidden="true" className="h-5 w-5" strokeWidth={1.75} />
                        </summary>
                        {/* A menu over the rows below: left edge on a phone, right edge on a desktop. */}
                        <div className="job-menu absolute left-0 top-full z-30 mt-1 w-60 max-w-full rounded-box border border-surface-line bg-surface p-2 shadow-lg lg:left-auto lg:right-0 lg:max-w-none">
                          {t.crew_link_url && !done && (
                            <button
                              type="button"
                              onClick={() => void copyLink(t.crew_link_url as string)}
                              className="min-h-[44px] rounded-lg border border-gray-300 px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50"
                            >
                              Copy crew photo link
                            </button>
                          )}
                          {rollEnabled && !done && !t.roll_late && t.can_roll && t.scheduled_date ? <RollButton compact onRoll={(r) => roll(t, r)} /> : null}
                          {!done && t.scheduled_date && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void unschedule(t)}
                              className="min-h-[44px] rounded-lg px-3 text-sm font-medium text-[#2c2c2a] hover:text-red-700 disabled:bg-gray-200 disabled:text-ink disabled:cursor-not-allowed"
                            >
                              {busy ? 'Unscheduling…' : 'Unschedule'}
                            </button>
                          )}
                          {!done && !t.scheduled_date && (
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => void remove(t)}
                              className="min-h-[44px] rounded-lg px-3 text-sm font-medium text-[#2c2c2a] hover:text-red-700 disabled:bg-gray-200 disabled:text-ink disabled:cursor-not-allowed"
                            >
                              {busy ? 'Removing…' : 'Remove'}
                            </button>
                          )}
                          {canAddCost && (
                            <button
                              type="button"
                              onClick={() => setCostFor(t)}
                              className="min-h-[44px] rounded-ui border border-gray-300 px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50"
                            >
                              Add cost
                            </button>
                          )}
                        </div>
                      </details>
                    )}
                  </div>
                )}
                {!editable && canAddCost && (
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => setCostFor(t)}
                      className="min-h-[44px] rounded-ui border border-gray-300 px-3 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50"
                    >
                      Add cost
                    </button>
                  </div>
                )}
              </li>
            )
          })}
        </ul>
      )}

      {editable && !loading && !loadError && (
        <div className="mt-4 flex flex-col gap-2 border-t border-gray-100 pt-4 sm:flex-row sm:flex-wrap sm:items-center">
          <label htmlFor="add-trade" className="sr-only">
            Add a trade
          </label>
          <select
            id="add-trade"
            value={addTrade}
            onChange={(e) => setAddTrade(e.target.value as Trade | '')}
            className="min-h-[44px] w-full min-w-0 max-w-full rounded-lg border border-gray-300 bg-white px-3 text-base text-[#2c2c2a] sm:w-auto sm:min-w-[11rem] sm:max-w-xs sm:flex-1"
          >
            <option value="">Add a trade…</option>
            {orgTrades
              .filter((tr) => tr.active)
              .map((tr) => (
                <option key={tr.slug} value={tr.slug}>
                  {tr.label}
                </option>
              ))}
          </select>
          <button
            type="button"
            disabled={!addTrade || busyId === 'add'}
            onClick={() => void submitAddTrade()}
            className="min-h-[44px] w-full shrink-0 rounded-lg border border-gray-300 px-4 text-sm font-medium text-[#2c2c2a] hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300 sm:w-auto"
          >
            + Add
          </button>
        </div>
      )}
      </div>

      {notice && (
        <p
          role="status"
          className={`mt-3 break-words rounded-lg px-3 py-2 text-sm ${
            notice.tone === 'ok'
              ? 'bg-emerald-50 text-emerald-900'
              : notice.tone === 'warn'
                ? 'bg-amber-50 text-amber-900'
                : 'bg-red-50 text-red-900'
          }`}
        >
          {notice.text}
        </p>
      )}


      {why && (
        <Dialog open onOpenChange={(o) => !o && setWhy(null)}>
          <DialogContent title={`Why is ${why.t.label} done without all four photos?`} description={why.message}>
            <textarea aria-label="Reason" rows={3} value={why.text} onChange={(e) => setWhy({ ...why, text: e.target.value })} className="w-full rounded-lg border border-gray-300 bg-white px-3 py-2 text-base text-ink" />
            <DialogFooter>
              <Button variant="secondary" onClick={() => setWhy(null)}>Cancel</Button>
              <Button
                disabled={!why.text.trim()}
                onClick={() => {
                  const w = why
                  setWhy(null)
                  void act(w.t, 'complete', true, w.text.trim(), w.checklistOverride)
                }}
              >
                Mark done
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}

      {scheduling && (
        <ScheduleJobModal
          trade={scheduling}
          rollToday={rollToday}
          jobLabel={jobLabel}
          subs={subs}
          onClose={() => setScheduling(null)}
          onSave={() => {
            setScheduling(null)
            void load(true)
          }}
        />
      )}
      {costFor && (
        <AddCostSheet
          jobId={jobId}
          canSeeAmounts={canSeeAmounts}
          prefill={{ description: costFor.label, supplier: costFor.sub?.company_name ?? '', cost_type: costFor.sub ? 'subcontractor' : 'labor' }}
          onClose={() => setCostFor(null)}
          onSaved={() => {
            setCostFor(null)
            onCostAdded?.()
          }}
        />
      )}
    </div>
  )
}
