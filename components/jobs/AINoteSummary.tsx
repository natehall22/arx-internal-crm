'use client'

import { useState } from 'react'
import AiDraftFeedback from '@/components/ai/AiDraftFeedback'
import { useAISettings } from '@/hooks/useAISettings'

interface AINoteSummaryProps {
  jobId: string
  /** How many notes the page shows; the button appears from 3. The server reads the notes itself. */
  noteCount: number
}

function parseSummary(result: unknown): string | null {
  if (!result) return null

  const parsed =
    typeof result === 'string'
      ? (() => {
          try {
            return JSON.parse(result)
          } catch {
            return null
          }
        })()
      : result

  if (!parsed || typeof parsed !== 'object') return null
  const summary = (parsed as any).summary
  if (typeof summary !== 'string' || !summary.trim()) return null
  return summary
}

export default function AINoteSummary({ jobId, noteCount }: AINoteSummaryProps) {
  const { aiEnabled } = useAISettings()
  const [loading, setLoading] = useState(false)
  const [summary, setSummary] = useState<string | null>(null)
  const [runId, setRunId] = useState<number | null>(null)
  const [dismissed, setDismissed] = useState(false)
  const [failed, setFailed] = useState(false)

  if (failed) return null
  if (!aiEnabled || noteCount < 3) return null

  const handleSummarize = async () => {
    setLoading(true)
    setDismissed(false)
    try {
      const response = await fetch('/api/ai', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'notes_summary', jobId }),
      })

      if (!response.ok) {
        setFailed(true)
        return
      }

      const data = await response.json()
      const parsedSummary = parseSummary(data?.result)
      if (!parsedSummary) {
        setFailed(true)
        return
      }

      setSummary(parsedSummary)
      setRunId(typeof data?.aiRunId === 'number' ? data.aiRunId : null)
    } catch {
      setFailed(true)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="mb-3">
      {!summary || dismissed ? (
        <button
          type="button"
          onClick={handleSummarize}
          disabled={loading}
          className="text-sm text-brand-700 hover:text-brand-900 disabled:text-ink disabled:bg-gray-200 disabled:cursor-not-allowed"
        >
          {loading ? 'Summarizing...' : '✨ Summarize notes'}
        </button>
      ) : (
        <div className="relative rounded-lg border border-blue-200 bg-blue-50 p-3 text-blue-800">
          <button
            type="button"
            onClick={() => setDismissed(true)}
            className="absolute right-2 top-1 text-blue-700 hover:text-blue-900"
            aria-label="Dismiss summary"
          >
            ×
          </button>
          <p className="text-sm pr-6">{summary}</p>
          <AiDraftFeedback key={runId ?? 0} runId={runId} />
        </div>
      )}
    </div>
  )
}
