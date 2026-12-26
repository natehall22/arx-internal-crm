'use client'

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react'
import { Minus, Plus, X } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent } from '@/components/ui/dialog'
import { Segmented } from '@/components/ui/segmented'
import { cn } from '@/lib/cn'
import { formatMoney, formatNumber } from '@/lib/format'
import {
  PAY_CALC_MAX,
  asksFor,
  calculatePay,
  countForGoal,
  jobWord,
  parseTyped,
  startingInputs,
  tierStatuses,
  unitWord,
  withCount,
  type PayCalcInputs,
  type PayCalcSetup,
  type PayPart,
} from '@/lib/pay-calculator'

const whole = (n: number) => formatMoney(n, { whole: true })

/**
 * The part of the screen the keyboard leaves free. A phone keyboard covers a bottom sheet without resizing the page, so the sheet
 * is lifted above it and the answer stays in view while typing.
 */
function useFreeScreen() {
  const [free, setFree] = useState<{ height: number; bottom: number } | null>(null)
  useEffect(() => {
    const vv = window.visualViewport
    if (!vv) return
    const read = () => setFree({ height: vv.height, bottom: Math.max(0, window.innerHeight - vv.height - vv.offsetTop) })
    read()
    vv.addEventListener('resize', read)
    vv.addEventListener('scroll', read)
    return () => {
      vv.removeEventListener('resize', read)
      vv.removeEventListener('scroll', read)
    }
  }, [])
  return free
}

/** One question: words on the left, minus / box / plus on the right. The box can be typed in. */
function Stepper({ label, hint, value, max, step = 1, money, decimals, onChange }: { label: string; hint?: ReactNode; value: number; max: number; step?: number; money?: boolean; decimals?: boolean; onChange: (n: number) => void }) {
  const id = useId()
  // The text while it is being typed; null = show the number.
  const [draft, setDraft] = useState<string | null>(null)
  const shown = value === 0 && money ? '' : formatNumber(value)
  // Steps land on round numbers: $14,700 goes to $15,000, not $15,200.
  const move = (dir: 1 | -1) => {
    setDraft(null)
    onChange(Math.min(max, Math.max(0, dir > 0 ? (Math.floor(value / step) + 1) * step : (Math.ceil(value / step) - 1) * step)))
  }
  const button = 'inline-flex h-12 w-11 shrink-0 touch-manipulation items-center justify-center rounded-ui border border-[var(--ui-field-line,#8a877d)] bg-surface text-ink hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:border-[var(--ui-line-strong,#cfccc4)] disabled:bg-gray-200'
  return (
    <div className="flex items-center justify-between gap-3 py-2">
      <div className="min-w-0">
        <label htmlFor={id} className="block text-ui-base font-medium leading-5 text-ink">{label}</label>
        {hint ? <p id={`${id}-hint`} className="mt-0.5 text-ui-sm text-ink">{hint}</p> : null}
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <button type="button" className={button} aria-label={`Less: ${label}`} disabled={value <= 0} onClick={() => move(-1)}>
          <Minus aria-hidden="true" className="h-5 w-5" strokeWidth={2.25} />
        </button>
        <div className="relative">
          {money ? <span aria-hidden="true" className="pointer-events-none absolute inset-y-0 left-1.5 flex items-center text-ui-base font-semibold text-ink">$</span> : null}
          <input
            id={id}
            type="text"
            inputMode={decimals ? 'decimal' : 'numeric'}
            autoComplete="off"
            aria-describedby={hint ? `${id}-hint` : undefined}
            value={draft ?? shown}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => {
              const n = parseTyped(e.target.value, max, decimals)
              // Typing past the most it can be shows the most it can be; otherwise the box keeps what was typed.
              setDraft(/\d/.test(e.target.value) ? (decimals && /\.\d{0,2}$/.test(e.target.value) ? e.target.value.replace(/[^\d.]/g, '') : formatNumber(n)) : '')
              onChange(n)
            }}
            onBlur={() => setDraft(null)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur()
            }}
            className={cn('h-12 w-[5.75rem] rounded-ui border border-[var(--ui-field-line,#8a877d)] bg-surface text-center text-ui-lg font-semibold tabular-nums text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent', money ? 'pl-4 pr-1' : 'px-1')}
          />
        </div>
        <button type="button" className={button} aria-label={`More: ${label}`} disabled={value >= max} onClick={() => move(1)}>
          <Plus aria-hidden="true" className="h-5 w-5" strokeWidth={2.25} />
        </button>
      </div>
    </div>
  )
}

function Answer({ big, after, parts, small, compact }: { big: string; after?: string; parts: PayPart[]; small: string; compact: boolean }) {
  return (
    <div role="status" data-testid="pay-answer" className={cn('mx-4 shrink-0 rounded-ui bg-accent-soft px-4 text-ink sm:mx-5', compact ? 'mr-16 py-2 sm:mr-16' : 'py-3')}>
      <p className="flex flex-wrap items-baseline gap-x-2 font-semibold tabular-nums">
        <span className={compact ? 'text-ui-title' : 'text-[2.5rem] leading-[2.75rem] tracking-tight'}>{big}</span>{' '}
        {after ? <span className="text-ui-base font-medium">{after}</span> : null}
      </p>
      {parts.length === 1 ? (
        <p className="text-ui-base font-medium tabular-nums">{parts[0].text}</p>
      ) : (
        <ul className={compact ? undefined : 'mt-1'}>
          {parts.map((p) => (
            <li key={p.text} className="flex justify-between gap-3 text-ui-sm font-medium tabular-nums">
              <span className="min-w-0">{p.text}</span>
              <span className="font-semibold">{whole(p.amount)}</span>
            </li>
          ))}
        </ul>
      )}
      {compact ? null : <p className="mt-1 text-ui-sm tabular-nums">{small}</p>}
    </div>
  )
}

function Calculator({ setup, compact, bodyRef }: { setup: PayCalcSetup; compact: boolean; bodyRef: RefObject<HTMLDivElement> }) {
  const [inputs, setInputs] = useState<PayCalcInputs>(() => startingInputs(setup))
  const [goal, setGoal] = useState<number | null>(null)
  const asks = asksFor(setup)
  const { driver } = asks
  if (!driver) return <Message title="Your pay plan has no rates yet" text="Ask your manager to finish setting it up. Then you can see what you could make here." />

  const backwards = goal !== null
  const need = goal ? countForGoal(setup, inputs, goal) : null
  const seen = backwards && need !== null ? withCount(inputs, driver, need) : inputs
  const pay = calculatePay(setup, seen)
  const set = (change: Partial<PayCalcInputs>) => setInputs((now) => ({ ...now, ...change }))
  const setter = setup.side === 'setter'

  const counted = (n: number) =>
    driver.kind === 'unit' ? unitWord(driver.unitType, n) : driver.kind === 'jobs' ? jobWord(n) : driver.kind === 'sits' ? unitWord('sit', n) : n === 1 ? 'hour' : 'hours'

  const turnAround = (to: 'pay' | 'goal') => {
    if (to === 'goal' && !backwards) setGoal(Math.min(PAY_CALC_MAX.goal, Math.floor(pay.monthly)))
    if (to === 'pay' && backwards) {
      // Carry the count they were just shown, so the two directions always agree.
      if (need !== null) setInputs(seen)
      setGoal(null)
    }
  }

  const mostFound = !asks.jobs ? PAY_CALC_MAX.jobs : backwards && driver.kind === 'jobs' ? (need ?? PAY_CALC_MAX.jobs) : inputs.jobs
  const say = (text: string): PayPart[] => [{ text, amount: 0 }]
  const answer = !backwards
    ? pay.weekly !== null
      ? { big: whole(pay.weekly), after: 'a week', parts: pay.parts, small: `Estimate: ${whole(pay.monthly)} a month, ${whole(pay.yearly)} a year.` }
      : { big: whole(pay.monthly), after: 'a month', parts: pay.parts, small: `Estimate. About ${whole(pay.yearly)} a year at this pace.` }
    : !goal
      ? { big: 'Set your goal', parts: say('Type what you want to make each month.'), small: 'Estimate. Sales can change from month to month.' }
      : need === null
        ? { big: 'Too far', parts: say('That goal is out of reach at these numbers.'), small: 'Estimate. Try a smaller goal or a bigger job price.' }
        : { big: `${formatNumber(need)} ${counted(need)}`, after: driver.kind === 'hours' ? 'a week' : 'a month', parts: pay.parts, small: `Estimate: ${whole(pay.monthly)} a month, ${whole(pay.yearly)} a year.` }
  const priceIsExample = asks.price && !setup.recent?.avgPrice
  const basis =
    setup.recent && asks.jobs
      ? `Based on your last ${setup.recent.jobs} jobs.${priceIsExample ? ' Example price.' : ''}`
      : driver.kind !== 'hours'
        ? 'These are example numbers. Put in your own.'
        : priceIsExample && inputs.found > 0
          ? 'Example price.'
          : ''
  const notes = [pay.rate ? `You earn ${pay.rate}.` : '', basis, setup.plan?.is_manager_plan ? 'Pay from your team’s sales is not counted here.' : ''].filter(Boolean).join(' ')

  return (
    <>
      <Answer {...answer} compact={compact} />
      <div ref={bodyRef} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-[calc(1rem+env(safe-area-inset-bottom))] pt-3 sm:px-5 sm:pb-5">
        <Segmented
          label="Which way to count"
          value={backwards ? 'goal' : 'pay'}
          onChange={turnAround}
          items={[
            { value: 'pay', label: driver.kind === 'jobs' ? 'Count my jobs' : driver.kind === 'hours' ? 'Count my hours' : 'Count my work' },
            { value: 'goal', label: 'Start from a goal' },
          ]}
          className="flex w-full"
        />
        <div className="mt-1 divide-y divide-surface-line">
          {backwards ? <Stepper label="I want to make" hint="Each month" money step={500} max={PAY_CALC_MAX.goal} value={goal} onChange={setGoal} /> : null}
          {asks.jobs && !(backwards && driver.kind === 'jobs') ? (
            <Stepper label={setter ? 'Sold jobs a month' : 'Jobs a month'} hint={setter ? 'From visits you set' : undefined} max={PAY_CALC_MAX.jobs} value={inputs.jobs} onChange={(jobs) => set({ jobs, found: Math.min(inputs.found, jobs) })} />
          ) : null}
          {asks.price && (asks.perSale || inputs.found > 0) ? <Stepper label="Average job price" hint="Before sales tax" money step={500} max={PAY_CALC_MAX.price} value={inputs.price} onChange={(price) => set({ price })} /> : null}
          {asks.found ? (
            <Stepper
              label="Jobs you found"
              hint={<span className="font-semibold text-accent">{pay.foundAdds}</span>}
              max={mostFound}
              value={Math.min(inputs.found, mostFound)}
              onChange={(found) => set({ found })}
            />
          ) : null}
          {asks.sits && !(backwards && driver.kind === 'sits') ? <Stepper label="Sits a month" max={PAY_CALC_MAX.sits} value={inputs.sits} onChange={(sits) => set({ sits })} /> : null}
          {asks.units.map((u) =>
            backwards && driver.kind === 'unit' && driver.unitType === u ? null : (
              <Stepper key={u} label={`${unitWord(u, 2).replace(/^[a-z]/, (c) => c.toUpperCase())} a month`} max={PAY_CALC_MAX.units} value={inputs.units[u] ?? 0} onChange={(n) => set({ units: { ...inputs.units, [u]: n } })} />
            )
          )}
          {asks.hours && !(backwards && driver.kind === 'hours') ? <Stepper label="Hours a week" decimals max={PAY_CALC_MAX.hours} value={inputs.hours} onChange={(hours) => set({ hours })} /> : null}
        </div>
        {tierStatuses(setup, seen).map((t) => (
          <div key={t.now} data-testid="pay-tier" className="mt-2 rounded-ui bg-inset px-4 py-3 text-ink">
            <p className="text-ui-base font-semibold">{t.now}</p>
            {t.next ? <p className="mt-0.5 text-ui-sm">{t.next}</p> : null}
          </div>
        ))}
        {notes ? <p className="mt-2 text-pretty text-ui-sm text-ink">{notes}</p> : null}
      </div>
    </>
  )
}

function Message({ title, text, children }: { title: string; text: string; children?: ReactNode }) {
  return (
    <div className="px-4 pb-8 pt-2 text-ink sm:px-5">
      <p className="text-ui-lg font-semibold">{title}</p>
      <p className="mt-1 text-ui-base">{text}</p>
      {children}
    </div>
  )
}

/**
 * "What could I make?" — the ONE pay calculator (the dashboard's Estimated pay card and the commission card both open it).
 * It asks the server for the signed-in person's own plan when it opens; the maths is lib/pay-calculator.ts.
 */
export default function PayCalculator({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [setup, setSetup] = useState<PayCalcSetup | null>(null)
  const [failed, setFailed] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const free = useFreeScreen()
  const bodyRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    let live = true
    setFailed(false)
    setSetup(null)
    fetch('/api/user/comp-plan?calculator=1', { cache: 'no-store' })
      .then(async (res) => {
        const body = (await res.json().catch(() => null)) as { calculator?: PayCalcSetup } | null
        if (!res.ok || !body?.calculator) throw new Error(`HTTP ${res.status}`)
        if (live) setSetup(body.calculator)
      })
      .catch(() => {
        if (live) setFailed(true)
      })
    return () => {
      live = false
    }
  }, [open, attempt])

  // Little room (the keyboard is up, or a phone on its side): the title goes, the answer stays.
  const compact = free !== null && free.height < 440
  // When the keyboard opens, the box being typed in is brought back into view under the answer.
  useEffect(() => {
    if (compact && bodyRef.current?.contains(document.activeElement)) document.activeElement?.scrollIntoView?.({ block: 'nearest' })
  }, [compact, free?.height])

  return (
    <Dialog open={open} onOpenChange={(o) => (o ? undefined : onClose())}>
      <DialogContent
        title="What could I make?"
        titleClassName={compact ? 'sr-only' : 'pl-4 pr-16 pt-1 sm:pl-5'}
        className="gap-2 overflow-hidden px-0 pb-0 pt-3 sm:max-w-md sm:pb-0"
        // The keyboard only moves the phone sheet; from 640px the dialog is centered (sm: classes) and just gets shorter.
        style={free ? { maxHeight: free.height - (compact ? 0 : 12), ...(free.bottom > 0 ? { bottom: free.bottom } : {}) } : undefined}
        onOpenAutoFocus={(e) => {
          // Opening must not raise the keyboard: focus the sheet, not the first box.
          e.preventDefault()
          ;(e.currentTarget as HTMLElement | null)?.focus()
        }}
      >
        <DialogClose aria-label="Close" className="absolute right-2 top-2 inline-flex h-11 w-11 items-center justify-center rounded-ui text-ink hover:bg-inset focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
          <X aria-hidden="true" className="h-6 w-6" strokeWidth={2} />
        </DialogClose>
        {failed ? (
          <Message title="Could not load your pay plan" text="Check your connection and try again.">
            <Button variant="secondary" className="mt-4" onClick={() => setAttempt((n) => n + 1)}>Try again</Button>
          </Message>
        ) : !setup ? (
          <div role="status" aria-label="Loading your pay plan" className="animate-pulse space-y-3 px-4 pb-6 sm:px-5">
            <div className="h-28 rounded-ui bg-inset" />
            <div className="h-12 rounded-ui bg-inset" />
            <div className="h-12 rounded-ui bg-inset" />
            <div className="h-12 rounded-ui bg-inset" />
          </div>
        ) : !setup.plan ? (
          <Message title="You don’t have a pay plan yet" text="Ask your manager to set one up. Then you can see what you could make here." />
        ) : (
          <Calculator setup={setup} compact={compact} bodyRef={bodyRef} />
        )}
      </DialogContent>
    </Dialog>
  )
}
