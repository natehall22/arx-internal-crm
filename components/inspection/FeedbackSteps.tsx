'use client'

import { useRef, useState, type ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'

import { Button } from '@/components/ui/button'

export type FeedbackStep = { key: string; title: string; body: ReactNode; /** false = Next / Submit stays off. */ ready: boolean; /** Can be skipped: its Next never hides. */ optional?: boolean }

/** How long after a step appears its bar ignores taps. */
export const STEP_PAUSE_MS = 600

/** The one field look of the visit feedback questions: 52px, dark text, both themes. */
export const feedbackField = 'box-border min-h-[52px] w-full rounded-ui border border-surface-line bg-surface px-3 text-base text-ink'

/** A big one-of-several choice. */
export function choiceClass(on: boolean): string {
  return `flex min-h-[56px] w-full items-center gap-3 rounded-card border-2 px-4 py-2 text-left text-base font-semibold text-ink ${on ? 'border-accent bg-accent-soft' : 'border-surface-line bg-surface'}`
}

/**
 * Visit feedback, one question per screen: "2 of 3", the question, and a bar with Back / Next that stays at the bottom. The answers
 * live in the page (which also submits them exactly as before); this only decides what is on screen.
 */
export default function FeedbackSteps({ steps, error, submitting, onSubmit, fix }: { steps: FeedbackStep[]; error: string | null; submitting: boolean; onSubmit: () => void; /** Today's "open the exact spot" mark. */ fix?: string }) {
  const [at, setAt] = useState(0)
  const i = Math.min(at, steps.length - 1)
  const step = steps[i]
  const last = i === steps.length - 1
  // Next, Back and Submit sit in the same place: the second tap of a double tap would skip a question unseen (and book its preset
  // date). Every change of step starts a short pause in which a tap on the bar does nothing.
  const changedAt = useRef(0)
  const tap = (act: () => void) => {
    if (Date.now() - changedAt.current >= STEP_PAUSE_MS) act()
  }
  // On a phone the bar covers choices, so a required question shows Next only once it is answered.
  const waiting = !step.ready && !step.optional
  const go = (to: number) => {
    changedAt.current = Date.now()
    setAt(to)
    window.scrollTo({ top: 0 })
  }

  return (
    <div data-fix={fix}>
      <section aria-labelledby="feedback-question" className="rounded-card border border-surface-line bg-surface p-4 shadow-card">
        <p className="text-ui-base font-semibold tabular-nums text-ink" data-testid="feedback-step">{`${i + 1} of ${steps.length}`}</p>
        <h2 id="feedback-question" className="mb-4 text-ui-xl font-semibold text-ink">{step.title}</h2>
        {step.body}
      </section>
      <div className={`sticky bottom-[calc(4rem+var(--safe-area-inset-bottom))] z-10 mt-3 bg-surface-subtle py-2 lg:bottom-0 ${waiting && i === 0 && !error ? 'max-md:hidden' : ''}`}>
        {error ? <p role="alert" className="mb-2 rounded-ui border border-red-700 bg-surface p-3 text-base font-semibold text-ink">{error}</p> : null}
        <div className="flex gap-2">
          {i > 0 ? (
            <Button variant="secondary" className="min-h-[56px] px-4 text-base" onClick={() => tap(() => go(i - 1))}>
              <ChevronLeft aria-hidden className="h-5 w-5" />
              Back
            </Button>
          ) : null}
          <Button key={last ? 'submit' : 'next'} className={`min-h-[56px] flex-1 text-base ${waiting ? 'max-md:hidden' : ''}`} disabled={!step.ready || submitting} onClick={() => tap(() => (last ? onSubmit() : go(i + 1)))}>
            {last ? (submitting ? 'Submitting…' : 'Submit feedback') : 'Next'}
          </Button>
        </div>
      </div>
    </div>
  )
}
