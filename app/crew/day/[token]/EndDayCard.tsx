'use client'

import { useState } from 'react'

import { truckLeftText } from '@/lib/crew-flow'

const btn = 'inline-flex min-h-[52px] items-center justify-center rounded-lg px-4 text-lg font-semibold'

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
  return (
    <section aria-label="End day" className="look-card flex flex-col gap-3 rounded-xl border-2 border-[#2c2c2a] bg-white p-4 text-[#2c2c2a]" data-testid="end-day">
      <h2 className="text-lg font-bold">End of day</h2>
      <ul className="flex flex-col gap-1 text-base" data-testid="end-day-summary">
        <li>{`${stopsDone} of ${stopsTotal} stop${stopsTotal === 1 ? '' : 's'} done`}</li>
        {palletsUsed != null ? <li>{`Pallets used ${palletsUsed}${palletsLoaded != null ? ` of ${palletsLoaded} loaded · ${left}` : ''}`}</li> : null}
        {hoursText ? <li>{hoursText}</li> : null}
      </ul>
      {ended ? <p className="text-base font-bold">Day ended. Nice work.</p> : null}
      {!ended && onEndDay ? (
        step === 'ask' && openStopLabel ? (
          <div className="flex flex-col gap-2 border-t-2 border-[#e5e3dc] pt-3" role="alertdialog" aria-label="Job still open">
            <p className="text-base font-bold">{`${openStopLabel} still open — finish or leave for tomorrow?`}</p>
            <button type="button" className={`${btn} look-btn-primary bg-green-800 text-white`} onClick={() => { setStep('idle'); onFinishOpen() }}>
              Finish it now
            </button>
            <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} onClick={() => setStep('confirm')}>
              Leave for tomorrow
            </button>
          </div>
        ) : step === 'confirm' ? (
          <div className="flex flex-col gap-2 border-t-2 border-[#e5e3dc] pt-3" role="alertdialog" aria-label="End the day?">
            <p className="text-base font-bold">End the day for everyone on the clock?</p>
            <button type="button" className={`${btn} bg-red-700 text-white`} onClick={() => { setStep('idle'); void onEndDay() }}>
              Yes — end day
            </button>
            <button type="button" className={`${btn} border-2 border-[#2c2c2a] bg-white`} onClick={() => setStep('idle')}>
              Cancel
            </button>
          </div>
        ) : (
          <button type="button" className={`${btn} min-h-[56px] w-full bg-[#2c2c2a] text-white`} onClick={() => setStep(openStopLabel ? 'ask' : 'confirm')}>
            End day
          </button>
        )
      ) : null}
    </section>
  )
}
