'use client'

import { useEffect, useState } from 'react'
import AiDraftFeedback, { reportAiOutcome } from '@/components/ai/AiDraftFeedback'
import { useAISettings } from '@/hooks/useAISettings'

interface AIJobPacketModalProps {
  isOpen: boolean
  onClose: () => void
  /** The server reads the job's sold scope, scope of work, material notes and recent notes itself. */
  jobId: string
}

type PacketSummaryResponse = {
  bullets: string[]
}

function parseResult(result: unknown): PacketSummaryResponse | null {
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

  if (!parsed || typeof parsed !== 'object' || !Array.isArray((parsed as any).bullets)) {
    return null
  }

  const bullets = (parsed as any).bullets.filter((b: unknown) => typeof b === 'string' && b.trim())
  if (!bullets.length) return null

  return { bullets }
}

export default function AIJobPacketModal({ isOpen, onClose, jobId }: AIJobPacketModalProps) {
  const { aiEnabled } = useAISettings()
  const [loading, setLoading] = useState(false)
  const [failed, setFailed] = useState(false)
  const [fetchedForCycle, setFetchedForCycle] = useState(false)
  const [summary, setSummary] = useState<PacketSummaryResponse | null>(null)
  const [runId, setRunId] = useState<number | null>(null)

  useEffect(() => {
    if (!isOpen) {
      setFetchedForCycle(false)
      setLoading(false)
      setFailed(false)
      return
    }

    if (!aiEnabled || fetchedForCycle) return

    const loadSummary = async () => {
      setLoading(true)
      setFailed(false)
      setFetchedForCycle(true)
      try {
        const response = await fetch('/api/ai', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'job_packet_summary', jobId }),
        })

        if (!response.ok) {
          setFailed(true)
          return
        }

        const data = await response.json()
        const parsed = parseResult(data?.result)
        if (!parsed) {
          setFailed(true)
          return
        }
        setSummary(parsed)
        setRunId(typeof data?.aiRunId === 'number' ? data.aiRunId : null)
      } catch {
        setFailed(true)
      } finally {
        setLoading(false)
      }
    }

    loadSummary()
  }, [isOpen, aiEnabled, fetchedForCycle, jobId])

  if (!aiEnabled) return null
  if (!isOpen) return null
  if (failed) return null

  const handleCopy = async () => {
    if (!summary?.bullets?.length) return
    const text = summary.bullets.map((b) => `- ${b}`).join('\n')
    try {
      await navigator.clipboard.writeText(text)
      // Copied as shown (the briefing cannot be edited here) = used as is.
      reportAiOutcome(runId, 'used')
    } catch {
      // Silent failure by requirement.
    }
  }

  return (
    <div className="fixed inset-0 bg-black/50 z-50 flex items-center justify-center p-4">
      <div className="w-full max-w-2xl rounded-xl bg-white shadow-xl border border-gray-200">
        <div className="px-6 py-4 border-b border-gray-200 flex items-center justify-between">
          <h3 className="text-lg font-semibold text-gray-900">✨ AI Crew Briefing</h3>
          <button onClick={onClose} className="text-sm text-gray-700 hover:text-gray-900">
            Close
          </button>
        </div>

        <div className="px-6 py-5">
          {loading ? (
            <p className="text-sm text-gray-600">Generating crew briefing...</p>
          ) : (
            <ul className="space-y-2">
              {(summary?.bullets || []).map((bullet, index) => (
                <li key={`${bullet}-${index}`} className="flex items-start gap-2 text-sm text-gray-800">
                  <span className="text-green-600 mt-0.5">✓</span>
                  <span>{bullet}</span>
                </li>
              ))}
            </ul>
          )}

          <p className="mt-4 text-xs text-gray-700">AI-generated — review before distributing to crew</p>
          {!loading ? <AiDraftFeedback key={runId ?? 0} runId={runId} /> : null}
        </div>

        <div className="px-6 py-4 border-t border-gray-200 flex items-center justify-end gap-2">
          <button
            onClick={handleCopy}
            disabled={loading || !summary?.bullets?.length}
            className="px-3 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-50 disabled:bg-gray-200 disabled:text-ink disabled:border-gray-300"
          >
            Copy to Clipboard
          </button>
          <button
            onClick={onClose}
            className="px-3 py-2 text-sm border border-gray-300 rounded-lg hover:bg-gray-50"
          >
            Close
          </button>
        </div>
      </div>
    </div>
  )
}
