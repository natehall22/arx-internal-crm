'use client'

import { useState } from 'react'

import { Moon } from 'lucide-react'

import { crewBtn, crewCard } from '@/components/crew/ui'
import { truckLeftText } from '@/lib/crew-flow'

const btn = crewBtn

/**
 * End day, always at the bottom of the crew page. A job still running asks first ("Lot X still open — finish or leave for tomorrow?"),
 * then a three-line summary (stops done, pallets used vs loaded, hours) and one End day tap (the existing day_end for everyone on the
 * clock). Subs have no clock: the summary only.
 */
export default function EndDayCard({
  stopsDone,
  stopsTotal,
  palletsUsed,
  palletsLoaded,
  hoursText,
  openStopLabel,
  onFinishOpen,
  onEndDay,
  ended,
}: {
  stopsDone: number
  stopsTotal: number
  palletsUsed: number | null
  palletsLoaded: number | null
  hoursText: string | null
  /** A job clock still running ("Lot 14 · Oak Ridge"); null = none. */
  openStopLabel: string | null
  onFinishOpen: () => void
  /** End the day (null = no clock on this page: nothing to end). */
  onEndDay: (() => Promise<void>) | null
  ended: boolean
}) {
  const [step, setStep] = useState<'idle' | 'ask' | 'confirm'>('idle')
  const left = palletsUsed != null ? truckLeftText(palletsLoaded, palletsUsed) : null
  // No day to end (no clock on this page): the header already counts the stops, so only pallets or hours are worth a line, unboxed.
  if (!onEndDay && !ended && palletsUsed == null && !hoursText) return null
  return (
    <section aria-label="End day" className={`flex flex-col gap-2 text-[#2c2c2a] ${onEndDay || ended ? crewCard : ''}`} data-testid="end-day">
      {/* One slim bar (owner 2026-12-22): the summary on one line, then End day. */}
      <p className="text-base" data-testid="end-day-summary">
        {[`${stopsDone} of ${stopsTotal} stop${stopsTotal === 1 ? '' : 's'} done`, palletsUsed != null ? `Pallets used ${palletsUsed}${palletsLoaded != null ? ` of ${palletsLoaded} loaded · ${left}` : ''}` : null, hoursText].filter(Boolean).join(' · ')}
      </p>
      {ended ? <p className="text-base font-bold">Day ended. Nice work.</p> : null}
      {!ended && onEndDay ? (
        // End day is dark only once every stop is done: until then the stop's own button is the dark one.
        step === 'ask' && openStopLabel ? (
          <div className="flex flex-col gap-2 border-t border-surface-line pt-3" role="alertdialog" aria-label="Job still open">
            <p className="text-base font-bold">{`${openStopLabel} still open — finish or leave for tomorrow?`}</p>
            <button type="button" className={`${btn} look-btn-primary bg-green-800 text-white`} onClick={() => { setStep('idle'); onFinishOpen() }}>
              Finish it now
            </button>
            <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} onClick={() => setStep('confirm')}>
              Leave for tomorrow
            </button>
          </div>
        ) : step === 'confirm' ? (
          <div className="flex flex-col gap-2 border-t border-surface-line pt-3" role="alertdialog" aria-label="End the day?">
            <p className="text-base font-bold">End the day for everyone on the clock?</p>
            <button type="button" className={`${btn} bg-red-700 text-white`} onClick={() => { setStep('idle'); void onEndDay() }}>
              Yes — end day
            </button>
            <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} onClick={() => setStep('idle')}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className={`${btn} w-full ${stopsDone >= stopsTotal ? 'bg-[#2c2c2a] text-white' : 'border-2 border-[#2c2c2a] bg-white'}`} onClick={() => setStep(openStopLabel ? 'ask' : 'confirm')}>
            <Moon aria-hidden className="h-5 w-5" />
            End day
          </button>
        )
      ) : null}
    </section>
  )
}
