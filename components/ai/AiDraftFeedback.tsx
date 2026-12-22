'use client'

import { useState } from 'react'

/**
 * The ONE thumbs up / down for an in-app AI draft (summaries, crew briefing, measure scan …). Give it the `aiRunId` the
 * AI route returned; with none it renders nothing. Saves to POST /api/ai/feedback (lib/ai/feedback.ts), one row per
 * person per draft, so a double tap changes nothing. Staff-only screens; never put it on a customer page.
 */
export type AiDraftOutcome = 'used' | 'used_edited' | 'not_used'

async function send(runId: number, body: Record<string, unknown>): Promise<Response | null> {
  try {
    return await fetch('/api/ai/feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ runId, ...body }) })
  } catch {
    return null
  }
}

/** Record what the person did with a draft (used as is, edited first, not used). Fire and forget; never blocks the screen. */
export function reportAiOutcome(runId: number | null | undefined, outcome: AiDraftOutcome): void {
  if (!runId) return
  void send(runId, { outcome })
}

export default function AiDraftFeedback({ runId, className = '' }: { runId: number | null | undefined; className?: string }) {
  const [rating, setRating] = useState<'up' | 'down' | null>(null)
  const [reason, setReason] = useState('')
  const [state, setState] = useState<'idle' | 'saving' | 'done' | 'hidden'>('idle')

  if (!runId || state === 'hidden') return null

  async function rate(next: 'up' | 'down') {
    if (state === 'saving' || !runId) return
    setState('saving')
    const res = await send(runId, { rating: next })
    if (res && res.status === 503) return setState('hidden')
    if (res?.ok) setRating(next)
    setState('idle')
  }

  async function sendReason() {
    if (state === 'saving' || !runId || !rating || !reason.trim()) return
    setState('saving')
    const res = await send(runId, { rating, reason: reason.trim() })
    setState(res?.ok ? 'done' : 'idle')
  }

  const btn = 'min-h-[44px] min-w-[44px] rounded-ui border px-3 text-[16px] font-semibold text-[#2c2c2a] disabled:bg-gray-200 disabled:text-ink'
  return (
    <div className={`mt-2 text-[14px] text-[#2c2c2a] ${className}`}>
      {state === 'done' ? (
        <p>Thanks for the feedback.</p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span>Was this helpful?</span>
            <button type="button" aria-label="Helpful" aria-pressed={rating === 'up'} disabled={state === 'saving'} onClick={() => void rate('up')} className={`${btn} ${rating === 'up' ? 'border-green-800 bg-green-50' : 'border-gray-400 bg-white'}`}>
              👍
            </button>
            <button type="button" aria-label="Not helpful" aria-pressed={rating === 'down'} disabled={state === 'saving'} onClick={() => void rate('down')} className={`${btn} ${rating === 'down' ? 'border-red-800 bg-red-50' : 'border-gray-400 bg-white'}`}>
              👎
            </button>
          </div>
          {rating ? (
            <div className="mt-2 flex gap-2">
              <input
                type="text"
                value={reason}
                maxLength={200}
                onChange={(e) => setReason(e.target.value)}
                placeholder="Why? (optional)"
                aria-label="Why? (optional)"
                className="min-h-[44px] min-w-0 flex-1 rounded-ui border border-gray-400 bg-white px-3 text-[16px] text-[#2c2c2a] placeholder:text-gray-700"
              />
              <button type="button" disabled={state === 'saving' || !reason.trim()} onClick={() => void sendReason()} className={`${btn} border-gray-400 bg-white`}>
                Send
              </button>
            </div>
          ) : null}
        </>
      )}
    </div>
  )
}
