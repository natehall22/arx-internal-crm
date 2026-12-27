'use client'

import { useCallback, useEffect, useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, toast } from '@/components/ui'
import { AUDIT_TYPES } from '@/lib/ai-connector/audit-words'

type Row = { id: number; when: string; person: string | null; tool: string; type: string | null; report: string | null; result: string; records: number }
type Limits = { dailyRecordCap: number; default: number; min: number; max: number }

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
const RESULT_WORDS: Record<string, string> = { ok: 'Done', denied: 'Not allowed', error: 'Error', rate_limited: 'Too many requests' }
const words = (r: Row) => (r.tool.startsWith('unknown:') ? `asked for “${r.tool.slice(8)}”, which does not exist` : r.report ? `Report: ${r.report}` : r.tool)
const field = 'min-h-tap w-full rounded-ui border border-surface-line bg-surface px-3 text-base text-ink'

/** Owners: everything connected AI apps asked for, with filters and Show more, and the daily limit of customer records. */
export default function AiActivityCard() {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [next, setNext] = useState<number | null>(null)
  const [people, setPeople] = useState<Array<{ id: string; name: string }>>([])
  const [filter, setFilter] = useState({ person: '', type: '', result: '' })
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  const [limits, setLimits] = useState<Limits | null>(null)
  const [cap, setCap] = useState('')

  const fetchPage = useCallback(async (f: typeof filter, before: number | null) => {
    const q = new URLSearchParams(Object.entries({ ...f, before: before ? String(before) : '' }).filter(([, v]) => v))
    const res = await fetch(`/api/admin/ai-connector/activity?${q.toString()}`).catch(() => null)
    return res && res.ok ? ((await res.json()) as { rows: Row[]; next: number | null; people: Array<{ id: string; name: string }> }) : null
  }, [])

  useEffect(() => {
    let live = true
    setBusy(true)
    void fetchPage(filter, null).then((j) => {
      if (!live) return
      setBusy(false)
      setFailed(!j)
      if (!j) return
      setRows(j.rows)
      setNext(j.next)
      setPeople(j.people)
    })
    return () => {
      live = false
    }
  }, [filter, fetchPage])

  useEffect(() => {
    void fetch('/api/admin/ai-connector/limits')
      .then((r) => (r.ok ? r.json() : null))
      .then((j: Limits | null) => {
        if (!j) return
        setLimits(j)
        setCap(String(j.dailyRecordCap))
      })
      .catch(() => undefined)
  }, [])

  async function more() {
    setBusy(true)
    const j = await fetchPage(filter, next)
    setBusy(false)
    if (!j) return toast.error('Could not load more. Try again.')
    setRows((r) => [...(r ?? []), ...j.rows])
    setNext(j.next)
  }

  async function saveCap() {
    const res = await fetch('/api/admin/ai-connector/limits', { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ dailyRecordCap: Number(cap) }) }).catch(() => null)
    const j = res ? ((await res.json().catch(() => ({}))) as { error?: string }) : {}
    if (!res || !res.ok) return toast.error(j.error || 'Could not save')
    toast.success('Saved')
  }

  const select = (label: string, key: 'person' | 'type' | 'result', options: Array<[string, string]>) => (
    <label className="block text-ui-sm font-semibold text-ink">
      {label}
      <select className={`${field} mt-1`} value={filter[key]} onChange={(e) => setFilter((f) => ({ ...f, [key]: e.target.value }))}>
        <option value="">All</option>
        {options.map(([v, l]) => (
          <option key={v} value={v}>
            {l}
          </option>
        ))}
      </select>
    </label>
  )

  return (
    <>
      {limits ? (
        <Card>
          <CardHeader>
            <CardTitle>Daily customer limit</CardTitle>
          </CardHeader>
          <CardContent>
            <p className="text-ui-base text-ink">How many different customers one person’s AI apps may look up in a day. When they reach it, new customers are refused until tomorrow and the owners are told.</p>
            <div className="mt-2 flex flex-wrap items-end gap-3">
              <input type="number" inputMode="numeric" min={limits.min} max={limits.max} step={1} className={`${field} max-w-[140px]`} value={cap} onChange={(e) => setCap(e.target.value)} aria-label="Different customers per day" />
              <Button className="min-h-tap" onClick={() => void saveCap()}>
                Save
              </Button>
            </div>
          </CardContent>
        </Card>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>Activity</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="mb-3 grid grid-cols-1 gap-3 sm:grid-cols-3">
            {select('Person', 'person', people.map((p) => [p.id, p.name]))}
            {select('What', 'type', AUDIT_TYPES.map((t) => [t, t]))}
            {select('Result', 'result', Object.entries(RESULT_WORDS))}
          </div>
          {failed ? <p className="text-ui-base text-ink">Could not load the activity. Try again in a moment.</p> : rows === null ? <p className="text-ui-base text-ink">Loading…</p> : rows.length === 0 ? <p className="text-ui-base text-ink">Nothing here.</p> : null}
          <ul className="divide-y divide-surface-line">
            {(failed ? [] : rows ?? []).map((a) => (
              <li key={a.id} className="break-words py-2 text-ui-sm text-ink">
                <span className="font-semibold">{when(a.when)}</span> · {a.person ?? 'System'} · {a.type ? `${a.type} · ` : ''}
                {words(a)} · {RESULT_WORDS[a.result] ?? a.result}
                {a.records > 0 ? ` · ${a.records} record${a.records === 1 ? '' : 's'}` : ''}
              </li>
            ))}
          </ul>
          {next && !failed ? (
            <Button variant="secondary" className="mt-3 min-h-tap" loading={busy} onClick={() => void more()}>
              Show more
            </Button>
          ) : null}
        </CardContent>
      </Card>
    </>
  )
}
