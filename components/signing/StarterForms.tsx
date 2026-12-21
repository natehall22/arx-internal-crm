'use client'

import { useRouter } from 'next/navigation'
import { useMemo, useRef, useState } from 'react'

import { BottomBar } from '@/components/ui/bottom-bar'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input, Textarea } from '@/components/ui/field'
import { blankLabels, type FormSection, type FormSigner, type StarterSummary } from '@/lib/signing/starter-forms'

/** The one line allowed under the list (owner, 2026-12-21). */
export const STARTER_ATTORNEY_LINE = 'Starter wording is a starting point. Have your attorney review contracts before use.'

/** "Start from a starter form": each opens the editor; nothing is saved until Save form. */
export function StarterFormList({ starters, collapsed = false }: { starters: StarterSummary[]; collapsed?: boolean }) {
  if (starters.length === 0) return null
  const list = (
    <>
      <p className="mb-2 text-base text-ink">No PDF yet? Pick one, change the wording, save.</p>
      <ul className="divide-y divide-gray-300">
        {starters.map((s) => (
          <li key={s.id}>
            <a href={`/signing/templates/new?starter=${encodeURIComponent(s.id)}`} className="flex min-h-[56px] flex-col justify-center py-2 text-ink">
              <span className="text-base font-semibold underline">{s.title}</span>
              <span className="text-base">{s.summary}</span>
            </a>
          </li>
        ))}
      </ul>
      <p className="mt-2 text-base text-ink">{STARTER_ATTORNEY_LINE}</p>
    </>
  )
  if (collapsed) {
    return (
      <Card className="p-3">
        <details>
          <summary className="min-h-tap cursor-pointer py-2 text-lg font-semibold text-ink">Start from a starter form</summary>
          {list}
        </details>
      </Card>
    )
  }
  return (
    <Card className="p-3">
      <section aria-labelledby="starters">
        <h2 id="starters" className="text-lg font-semibold text-ink">Start from a starter form</h2>
        {list}
      </section>
    </Card>
  )
}

type Row = FormSection & { key: number }

/** Edit a starter's wording (title + sections: change, reorder, delete, add), then save it as a saved form with its fields placed. */
export function StarterFormEditor({ starterId, title: initialTitle, sections: initial, signers }: { starterId: string; title: string; sections: FormSection[]; signers: FormSigner[] }) {
  const router = useRouter()
  const nextKey = useRef(initial.length)
  const [title, setTitle] = useState(initialTitle)
  const [rows, setRows] = useState<Row[]>(() => initial.map((s, i) => ({ ...s, key: i })))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const saving = useRef(false)
  const primarySigner = (signers.find((s) => !s.company) ?? signers[0])?.label ?? 'The signer'
  const blanks = useMemo(() => blankLabels(rows.map((r) => r.body).join('\n'), signers), [rows, signers])

  const move = (i: number, d: -1 | 1) => setRows((rs) => { const j = i + d; if (j < 0 || j >= rs.length) return rs; const c = [...rs]; [c[i], c[j]] = [c[j], c[i]]; return c })
  const edit = (i: number, patch: Partial<FormSection>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)))

  async function save() {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/signing/templates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ starter: starterId, name: title.trim(), sections: rows.map(({ heading, body }) => ({ heading, body })) }) })
      const d = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(d.error || 'Could not save the form')
      router.push('/signing#templates')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save the form')
      saving.current = false
      setBusy(false)
    }
  }

  return (
    <div className="mx-auto max-w-2xl space-y-4 pb-40 text-ink sm:pb-4">
      <section aria-labelledby="ttl">
        <label id="ttl" htmlFor="title" className="mb-1 block text-base font-semibold">Saved form name</label>
        <Input id="title" className="text-base" value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
      </section>

      <section aria-labelledby="who">
        <h2 id="who" className="text-lg font-semibold">Who signs</h2>
        <p className="text-base">{signers.map((s) => s.label).join(', ')}. Each gets a signature, name and date at the end.</p>
      </section>

      <section aria-labelledby="words" className="space-y-3">
        <h2 id="words" className="text-lg font-semibold">Wording</h2>
        <p className="text-base">Text in [brackets] is a blank. Replace it with your own words, or leave it for the {primarySigner.toLowerCase()} to fill in.</p>
        {rows.map((r, i) => (
          <Card key={r.key} className="p-3">
            <label htmlFor={`h${r.key}`} className="mb-1 block text-base font-semibold">Section {i + 1} heading</label>
            <Input id={`h${r.key}`} className="text-base" value={r.heading} maxLength={120} onChange={(e) => edit(i, { heading: e.target.value })} />
            <label htmlFor={`b${r.key}`} className="mb-1 mt-2 block text-base font-semibold">Text</label>
            <Textarea id={`b${r.key}`} className="text-base" rows={Math.min(12, Math.max(3, Math.ceil(r.body.length / 60) + r.body.split('\n').length))} maxLength={6000} value={r.body} onChange={(e) => edit(i, { body: e.target.value })} />
            <div className="mt-2 flex flex-wrap gap-2">
              <Button type="button" variant="secondary" disabled={i === 0} aria-label={`Move section ${i + 1} up`} onClick={() => move(i, -1)}>Up</Button>
              <Button type="button" variant="secondary" disabled={i === rows.length - 1} aria-label={`Move section ${i + 1} down`} onClick={() => move(i, 1)}>Down</Button>
              <Button type="button" variant="secondary" disabled={rows.length === 1} aria-label={`Delete section ${i + 1}`} onClick={() => setRows((rs) => rs.filter((_, k) => k !== i))}>Delete</Button>
            </div>
          </Card>
        ))}
        <Button type="button" variant="secondary" className="w-full" onClick={() => setRows((rs) => [...rs, { key: nextKey.current++, heading: '', body: '' }])}>+ Add a section</Button>
      </section>

      {blanks.length > 0 && (
        <Card className="p-3 text-base">
          <span className="font-semibold">The {primarySigner.toLowerCase()} fills in:</span> {blanks.join(', ')}
        </Card>
      )}

      {error && <Card role="alert" className="border-danger p-3 text-base font-medium text-danger">{error}</Card>}

      <BottomBar nav>
        <Button type="button" size="lg" className="w-full" loading={busy} disabled={!title.trim() || rows.every((r) => !r.heading.trim() && !r.body.trim())} onClick={save}>{busy ? 'Saving…' : 'Save form'}</Button>
      </BottomBar>
    </div>
  )
}
