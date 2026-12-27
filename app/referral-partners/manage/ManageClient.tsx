'use client'

import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { FileDropZone } from '@/components/ui/file-drop-zone'
import { PageHeader } from '@/components/ui/page-header'
import { PageShell } from '@/components/ui/page-shell'
import { Segmented } from '@/components/ui/segmented'
import { csvToPartnerRows } from '@/lib/referral-partners-csv'

type Rep = { id: string; full_name: string | null }
type Report = 'partner' | 'rep' | 'cooling'
type ReportRow = Record<string, string | number | null>
type PartnerType = { id: string; name: string; is_active: boolean; inactivity_days: number }

const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 })

const REPORTS: Array<{ id: Report; label: string }> = [
  { id: 'partner', label: 'By partner' },
  { id: 'rep', label: 'By rep' },
  { id: 'cooling', label: 'Going cold' },
]

export default function ManageClient({ reps }: { reps: Rep[] }) {
  return (
    <PageShell nav={false}>
      <PageHeader title="Manage Referral Partners" back={{ href: '/referral-partners', label: 'Referral Partners' }} className="pb-0" />
      <Reports />
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
        <ImportCsv reps={reps} />
        <Types />
      </div>
    </PageShell>
  )
}

const NUMBERS = new Set(['Referred', 'Jobs sold', 'Revenue', 'Days until it opens'])

function Reports() {
  const [kind, setKind] = useState<Report>('partner')
  const [rows, setRows] = useState<ReportRow[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  useEffect(() => {
    setRows(null)
    setError(null)
    const controller = new AbortController()
    fetch(`/api/referral-partners/reports?kind=${kind}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error()
        setRows((await res.json()).rows)
      })
      .catch((e) => {
        if (e?.name !== 'AbortError') setError('Could not load this report.')
      })
    return () => controller.abort()
  }, [kind])

  const columns: Record<Report, Array<[string, string]>> = {
    partner: [['name', 'Partner'], ['assigned_to', 'Assigned to'], ['referred', 'Referred'], ['jobs_sold', 'Jobs sold'], ['revenue', 'Revenue']],
    rep: [['rep', 'Rep'], ['jobs_sold', 'Jobs sold'], ['revenue', 'Revenue']],
    cooling: [['name', 'Partner'], ['assigned_to', 'Assigned to'], ['days_until_open', 'Days until it opens']],
  }

  return (
    <section className="look-card rounded-card border border-surface-line bg-surface p-4 shadow-card">
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 className="mr-2 text-ui-lg font-semibold">Reports</h2>
        <Segmented label="Report" value={kind} items={REPORTS.map((r) => ({ value: r.id, label: r.label }))} onChange={setKind} />
      </div>
      {kind === 'rep' && (
        <p className="mb-2 text-ui-sm">
          Counted from the partner owner recorded on each sold job, so a later reassignment never moves past jobs.
        </p>
      )}
      {error ? (
        <p className="text-sm font-medium text-red-800">{error}</p>
      ) : !rows ? (
        <div className="h-16 animate-pulse rounded-lg bg-gray-100" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-gray-700">Nothing to show yet.</p>
      ) : (
        <>
        {/* Phone: one card per row, so no column is cut off. */}
        <ul className="divide-y divide-surface-line sm:hidden">
          {rows.map((row, i) => (
            <li key={i} className="py-3">
              <p className="break-words text-ui-base font-semibold">{row[kind === 'rep' ? 'rep' : 'name'] ?? '—'}</p>
              <p className="text-ui-base tabular-nums">
                {kind === 'cooling'
                  ? `Opens in ${row.days_until_open ?? '—'} day${Number(row.days_until_open) === 1 ? '' : 's'}`
                  : [kind === 'partner' ? `${row.referred ?? 0} referred` : null, `${row.jobs_sold ?? 0} sold`, money.format(Number(row.revenue ?? 0))].filter(Boolean).join(' · ')}
              </p>
              {kind !== 'rep' && <p className="text-ui-sm">Assigned to {row.assigned_to ?? '—'}</p>}
            </li>
          ))}
        </ul>
        <div className="hidden overflow-x-auto sm:block">
          <table className="w-full text-left text-sm text-[#2c2c2a]">
            <thead>
              <tr className="border-b border-gray-200">
                {columns[kind].map(([, label]) => (
                  <th key={label} className={`py-2 pr-3 font-semibold ${NUMBERS.has(label) ? 'text-right' : ''}`}>{label}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {rows.map((row, i) => (
                <tr key={i} className="border-b border-gray-100">
                  {columns[kind].map(([key, label]) => (
                    <td key={key} className={`py-2 pr-3 ${NUMBERS.has(label) ? 'text-right tabular-nums' : ''}`}>
                      {key === 'revenue' ? money.format(Number(row[key] ?? 0)) : (row[key] ?? '—')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        </>
      )}
    </section>
  )
}

function ImportCsv({ reps }: { reps: Rep[] }) {
  const [userId, setUserId] = useState('')
  const [text, setText] = useState('')
  const [fileName, setFileName] = useState('')
  const [pasting, setPasting] = useState(false)
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ created: number; skipped: Array<{ row: number; name: string; reason: string }> } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const rows = text.trim() ? csvToPartnerRows(text) : []

  return (
    <section className="look-card rounded-card border border-surface-line bg-surface p-4 shadow-card">
      <h2 className="text-ui-lg font-semibold">Import contacts</h2>
      <p className="mb-2 text-sm text-gray-700">
        CSV with columns name, phone, company, email, type, notes. Every row is assigned to the rep you pick.
      </p>
      <select value={userId} onChange={(e) => setUserId(e.target.value)} className="mb-2 min-h-tap w-full rounded-lg border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]">
        <option value="">Assigned to…</option>
        {reps.map((r) => (
          <option key={r.id} value={r.id}>{r.full_name ?? r.id}</option>
        ))}
      </select>
      <FileDropZone
        accept=".csv,.txt,text/csv,text/plain"
        multiple={false}
        disabled={busy}
        label="Drop a CSV file here or tap to choose"
        hint={fileName ? `Read ${fileName}` : undefined}
        className="mb-2"
        onFiles={async ([file]) => {
          setText(await file.text())
          setFileName(file.name)
        }}
      />
      {pasting || text ? (
        <textarea value={text} disabled={busy} onChange={(e) => setText(e.target.value)} rows={4} aria-label="CSV text" placeholder="Paste CSV here" className="w-full rounded-lg border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]" />
      ) : (
        <button type="button" onClick={() => setPasting(true)} className="block min-h-tap text-ui-base font-semibold text-ink underline underline-offset-4">Paste instead</button>
      )}
      <Button
        type="button"
        disabled={busy || !userId || rows.length === 0}
        onClick={async () => {
          setBusy(true)
          setError(null)
          setResult(null)
          try {
            const res = await fetch('/api/referral-partners/import', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ user_id: userId, rows }),
            })
            const json = await res.json().catch(() => ({}))
            if (!res.ok) throw new Error(json.error || 'Import failed')
            setResult(json)
            setText('')
            setFileName('')
          } catch (e) {
            setError(e instanceof Error ? e.message : 'Import failed')
          } finally {
            setBusy(false)
          }
        }}
        className="mt-2"
      >
        {busy ? 'Importing…' : `Import ${rows.length || ''} rows`}
      </Button>
      {error && <p className="mt-2 text-sm font-medium text-red-800">{error}</p>}
      {result && (
        <div className="mt-2 text-sm text-[#2c2c2a]">
          <p className="font-semibold">Imported {result.created}.</p>
          {result.skipped.length > 0 && (
            <ul className="mt-1 list-disc pl-5">
              {result.skipped.map((s) => (
                <li key={s.row}>Row {s.row}{s.name ? ` (${s.name})` : ''}: {s.reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}

function Types() {
  const [types, setTypes] = useState<PartnerType[]>([])
  const [name, setName] = useState('')
  const [days, setDays] = useState('30')
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/referral-partner-types')
    if (res.ok) setTypes((await res.json()).types)
  }, [])
  useEffect(() => {
    void load()
  }, [load])

  async function save(body: Record<string, unknown>) {
    setError(null)
    const res = await fetch('/api/referral-partner-types', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return setError(json.error || 'Could not save')
    await load()
  }

  return (
    <section className="look-card rounded-card border border-surface-line bg-surface p-4 shadow-card">
      <h2 className="mb-2 text-ui-lg font-semibold">Partner types</h2>
      <ul className="divide-y divide-gray-100">
        {types.map((t) => (
          <li key={t.id} className="flex flex-col gap-1 py-2 text-sm text-[#2c2c2a] sm:flex-row sm:items-center sm:justify-between sm:gap-2">
            <span className={t.is_active ? 'font-medium' : 'text-gray-700 line-through'}>{t.name}</span>
            <span className="flex items-center gap-2">
              <label className="whitespace-nowrap text-ui-sm">Opens after</label>
              <input
                defaultValue={t.inactivity_days}
                type="number"
                min={8}
                onBlur={(e) => {
                  const next = Number(e.target.value)
                  if (next !== t.inactivity_days) void save({ id: t.id, name: t.name, inactivity_days: next })
                }}
                className="min-h-tap w-20 rounded border border-gray-300 px-2 text-base text-[#2c2c2a]"
              />
              <span className="text-ui-sm">days</span>
              <button
                type="button"
                onClick={() => save({ id: t.id, name: t.name, inactivity_days: t.inactivity_days, is_active: !t.is_active })}
                className="min-h-tap min-w-[44px] text-ui-sm font-semibold underline"
              >
                {t.is_active ? 'Hide' : 'Show'}
              </button>
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-3 flex gap-2">
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="New type" className="min-h-tap min-w-0 flex-1 rounded-lg border border-gray-300 px-3 py-2 text-base text-[#2c2c2a]" />
        <input value={days} onChange={(e) => setDays(e.target.value)} type="number" min={8} aria-label="Days before a new type opens up" className="min-h-tap w-20 rounded-lg border border-gray-300 px-2 py-2 text-base text-[#2c2c2a]" />
        <span className="self-center text-ui-sm">days</span>
        <Button
          type="button"
          disabled={!name.trim()}
          onClick={async () => {
            await save({ name, inactivity_days: Number(days) })
            setName('')
          }}
        >
          Add
        </Button>
      </div>
      {error && <p className="mt-2 text-sm font-medium text-red-800">{error}</p>}
    </section>
  )
}
