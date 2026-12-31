'use client'

import { useSubWords } from '@/hooks/useSubWords'
import { useState } from 'react'

import { ROLL_REASONS, ROLL_REASON_LABELS, personMoveKind, type RollReason } from '@/lib/work-order-rolls'

import { HALF_DAY_STARTS, INSTALL_DAY_OPTIONS, formatInstallDays, type InstallDays } from '@/lib/job-trades'
import { subServicesMatchTrade, type Trade } from '@/lib/org-trades'
import { Button, Dialog, DialogContent, DialogFooter } from '@/components/ui'
import { toast } from '@/components/ui/toast'
import PapersWarning from '@/components/subs/PapersWarning'
import { isNewWork, lastWorkDay, papersWarning, type CrewPapers } from '@/lib/trade-papers'

/** One trade (crew) of a job, as the modal needs it. */
export interface ScheduleTrade {
  id: string
  trade: Trade
  /** The company's name for the trade. */
  label: string
  scheduled_date: string | null
  scheduled_time_start: string | null
  install_days: number | null
  assigned_sub_id: string | null
}

export interface SubContractor {
  id: string
  company_name: string
  services: string[]
  /** Paper dates (switch `tradePapers`): warns when one runs out before this work is done. */
  papers?: CrewPapers
}

/** The crews the modal offers (GET /api/ops/scheduling-assignees). null = could not load (callers keep what they had). Shared by every opener. */
export async function fetchScheduleSubs(): Promise<SubContractor[] | null> {
  try {
    const res = await fetch('/api/ops/scheduling-assignees')
    if (!res.ok) return null
    const data = await res.json()
    return Array.isArray(data.subs) ? (data.subs as SubContractor[]) : null
  } catch {
    return null
  }
}

interface Props {
  trade: ScheduleTrade
  jobLabel: string
  subs: SubContractor[]
  onClose: () => void
  onSave: () => void
  /** Opened from the Developments board: the server then also requires the board's gate (owners, admins, operations). */
  from?: 'development_board'
  /** The company's today, only where rolls are on: moving a crew later once its day has come then asks why (optional). */
  rollToday?: string | null
}

/** Browser-local today as YYYY-MM-DD (input `min` only). */
function todayIsoLocal(): string {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

/**
 * Schedule (or reschedule / reassign) ONE trade: date, crew time on site
 * (½, 1, 1½, 2 days — ops-selected), a start time for a ½ day, and the sub.
 * Goes through the single install write path, which syncs that trade's invite.
 */
export default function ScheduleJobModal({ trade, jobLabel, subs, onClose, onSave, from, rollToday }: Props) {
  const w = useSubWords()
  const [selectedSubId, setSelectedSubId] = useState(trade.assigned_sub_id || '')
  const [scheduledDate, setScheduledDate] = useState(trade.scheduled_date || '')
  const [installDays, setInstallDays] = useState<InstallDays>(
    (INSTALL_DAY_OPTIONS as readonly number[]).includes(Number(trade.install_days))
      ? (Number(trade.install_days) as InstallDays)
      : 1
  )
  const [halfDayStart, setHalfDayStart] = useState((trade.scheduled_time_start || '08:00').slice(0, 5))
  const [showAllSubs, setShowAllSubs] = useState(false)
  const [reason, setReason] = useState<RollReason | null>(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const matchingSubs = subs.filter((sub) => subServicesMatchTrade(sub.services, { slug: trade.trade, label: trade.label }))
  const visibleSubs = showAllSubs ? subs : matchingSubs
  const hiddenCount = subs.length - matchingSubs.length
  const picked = subs.find((s) => s.id === selectedSubId)
  const papersOut = picked && scheduledDate ? papersWarning(picked.company_name, picked.papers, lastWorkDay(scheduledDate, installDays)) : null
  // The owner's setting: work already on the schedule stays as it is; a new crew, day or longer job is refused.
  const refused = !!papersOut?.refused && isNewWork({ crew: trade.assigned_sub_id, day: trade.scheduled_date, days: trade.install_days }, { crew: selectedSubId, day: scheduledDate, days: installDays })

  const isRoll = !!rollToday && !!trade.scheduled_date && !!scheduledDate && personMoveKind(trade.scheduled_date, scheduledDate, rollToday) === 'roll'

  const handleSave = async () => {
    if (!scheduledDate) return setError('Pick a date')
    if (!selectedSubId) return setError(`Pick a ${w('sub-contractor', 'one', { lower: true })}`)
    setError(null)
    setSaving(true)
    try {
      const response = await fetch('/api/ops/install-schedule/assign', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          workOrderId: trade.id,
          subId: selectedSubId,
          scheduledDate,
          installDays,
          ...(installDays === 0.5 ? { scheduledTimeStart: halfDayStart } : {}),
          ...(from ? { from } : {}),
          ...(isRoll && reason ? { reason } : {}),
        }),
      })
      const result = await response.json().catch(() => null)
      if (!response.ok) throw new Error(result?.error || 'Failed to schedule')

      // Say what actually happened. The trade is scheduled either way — the
      // calendar invite is best-effort, and claiming one was sent when it wasn't
      // is worse than saying nothing.
      if (result?.calendar === 'synced' && !result?.subNotified && !result?.quiet) {
        toast('Scheduled, but the sub was not notified — add a scheduling email to their record to send invites.')
      } else if (result?.calendar === 'no_token') {
        toast.error('Scheduled. No calendar invite was sent — no Google account is connected for install scheduling.')
      } else if (result?.calendar === 'failed') {
        toast.error('Scheduled, but the Google Calendar invite failed to send. Notify the sub directly.')
      }
      onSave()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Failed to schedule')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !saving && onClose()}>
      <DialogContent title={`${trade.scheduled_date ? 'Change' : 'Schedule'} ${trade.label}`} description={jobLabel} data-testid="schedule-modal">
        <div className="space-y-5">
          <div>
            <label htmlFor="trade-date" className="block text-sm font-medium text-[#2c2c2a] mb-2">
              Start date *
            </label>
            <input
              id="trade-date"
              type="date"
              value={scheduledDate}
              onChange={(e) => setScheduledDate(e.target.value)}
              className="w-full min-h-[44px] px-4 py-2 border border-gray-300 rounded-lg text-[#2c2c2a]"
              min={trade.scheduled_date && trade.scheduled_date < todayIsoLocal() ? undefined : todayIsoLocal()}
            />
          </div>

          <div>
            <span className="block text-sm font-medium text-[#2c2c2a] mb-2">Crew time on site *</span>
            <div className="grid grid-cols-4 gap-2" role="radiogroup" aria-label="Crew time on site">
              {INSTALL_DAY_OPTIONS.map((d) => (
                <button
                  key={d}
                  type="button"
                  role="radio"
                  aria-checked={installDays === d}
                  onClick={() => setInstallDays(d)}
                  className={`min-h-[44px] rounded-lg border text-sm font-medium ${
                    installDays === d
                      ? 'border-brand-700 bg-brand-700 text-white'
                      : 'border-gray-300 bg-white text-[#2c2c2a] hover:bg-gray-50'
                  }`}
                >
                  {formatInstallDays(d)}
                </button>
              ))}
            </div>
            {installDays === 1.5 && (
              <p className="mt-2 text-xs text-[#57574f]">Blocks both days on the crew&apos;s calendar.</p>
            )}
          </div>

          {isRoll && (
            <div>
              <span className="block text-sm font-medium text-[#2c2c2a] mb-2">This counts as a roll. Why? (optional)</span>
              <div className="flex flex-wrap gap-2" role="group" aria-label="Why is it rolling?">
                {ROLL_REASONS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    aria-pressed={reason === r}
                    onClick={() => setReason((was) => (was === r ? null : r))}
                    className={`min-h-[44px] rounded-lg border px-3 text-sm font-medium ${reason === r ? 'border-brand-700 bg-brand-700 text-white' : 'border-gray-300 bg-white text-[#2c2c2a] hover:bg-gray-50'}`}
                  >
                    {ROLL_REASON_LABELS[r]}
                  </button>
                ))}
              </div>
            </div>
          )}

          {installDays === 0.5 && (
            <div>
              <label htmlFor="trade-start" className="block text-sm font-medium text-[#2c2c2a] mb-2">
                Start time
              </label>
              <select
                id="trade-start"
                value={halfDayStart}
                onChange={(e) => setHalfDayStart(e.target.value)}
                className="w-full min-h-[44px] px-4 py-2 border border-gray-300 rounded-lg text-[#2c2c2a]"
              >
                {HALF_DAY_STARTS.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
              <p className="mt-2 text-xs text-[#57574f]">Sent as a 4-hour block.</p>
            </div>
          )}

          <div>
            <span className="block text-sm font-medium text-[#2c2c2a] mb-2">{w('Sub-contractor *', 'one', { suffix: ' *' })}</span>
            <div className="space-y-2">
              {visibleSubs.length === 0 ? (
                <div className="text-center py-5 bg-gray-50 rounded-lg">
                  <p className="text-[#2c2c2a] text-sm">No {w('sub-contractors', 'many', { lower: true })} are tagged for {trade.label}.</p>
                  <a href="/admin/subs" className="text-brand-800 text-sm hover:underline">
                    Manage {w('sub-contractors', 'many', { lower: true })} →
                  </a>
                </div>
              ) : (
                visibleSubs.map((sub) => (
                  <label
                    key={sub.id}
                    className={`flex min-h-[48px] items-center gap-3 p-3 border rounded-lg cursor-pointer transition ${
                      selectedSubId === sub.id ? 'border-orange-500 bg-orange-50' : 'border-gray-200 hover:border-gray-300'
                    }`}
                  >
                    <input
                      type="radio"
                      name="sub"
                      checked={selectedSubId === sub.id}
                      onChange={() => setSelectedSubId(sub.id)}
                      className="sr-only"
                    />
                    <div className="flex-1 min-w-0">
                      <div className="font-medium text-[#2c2c2a] truncate">{sub.company_name}</div>
                      {sub.services && sub.services.length > 0 && (
                        <div className="text-xs text-[#57574f] truncate">{sub.services.join(', ')}</div>
                      )}
                    </div>
                    {selectedSubId === sub.id && <span className="text-orange-700 font-bold" aria-hidden>✓</span>}
                  </label>
                ))
              )}
            </div>
            {hiddenCount > 0 && (
              <button
                type="button"
                onClick={() => setShowAllSubs((v) => !v)}
                className="mt-2 min-h-[44px] text-sm text-brand-800 hover:underline"
              >
                {showAllSubs ? `Only ${trade.label} subs` : `Show all subs (${hiddenCount} more)`}
              </button>
            )}
          </div>

          <PapersWarning note={papersOut?.text ?? null} />

          {error && (
            <p className="rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-800" role="alert">
              {error}
            </p>
          )}
        </div>

        <DialogFooter>
          <Button type="button" variant="secondary" onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" onClick={handleSave} disabled={saving || refused}>
            {saving ? 'Saving…' : 'Save'}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
