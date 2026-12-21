'use client'

import { useRouter } from 'next/navigation'
import { useMemo, useRef, useState } from 'react'

import { BottomBar } from '@/components/ui/bottom-bar'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Input, Textarea } from '@/components/ui/field'
import { blankLabels, choosableBlanks, defaultSenderBlank, type FormSection, type FormSigner, type StarterSummary } from '@/lib/signing/starter-forms'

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

/**
 * Edit a starter's wording (title + sections: change, reorder, delete, add) and choose who fills each blank (your side before
 * sending, or the signer), then save it as a saved form with its fields placed. `locked` = legal wording that cannot change.
 */
export function StarterFormEditor({ starterId, title: initialTitle, sections: initial, signers, locked = false, senderBlanks: initialSender = [] }: { starterId: string; title: string; sections: FormSection[]; signers: FormSigner[]; locked?: boolean; senderBlanks?: string[] }) {
  const router = useRouter()
  const nextKey = useRef(initial.length)
  const [title, setTitle] = useState(initialTitle)
  const [rows, setRows] = useState<Row[]>(() => initial.map((s, i) => ({ ...s, key: i })))
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const saving = useRef(false)
  const primarySigner = (signers.find((s) => !s.company) ?? signers[0])?.label ?? 'The signer'
  const words = useMemo(() => rows.map((r) => r.body).join('\n'), [rows])
  const choosable = useMemo(() => choosableBlanks(words, signers), [words, signers])
  // A blank the owner adds later starts with the default rule (money, dates, rates, terms: our side).
  const [startBlanks] = useState(() => new Set(choosableBlanks(initial.map((r) => r.body).join('\n'), signers)))
  const [choice, setChoice] = useState<Record<string, boolean>>({})
  const isMine = (label: string) => choice[label] ?? (startBlanks.has(label) ? initialSender.includes(label) : defaultSenderBlank(label))
  const autoBlanks = useMemo(() => blankLabels(words, signers, new Set(), 'sender'), [words, signers])
  const toggle = (label: string, mine: boolean) => setChoice((cur) => ({ ...cur, [label]: mine }))

  const move = (i: number, d: -1 | 1) => setRows((rs) => { const j = i + d; if (j < 0 || j >= rs.length) return rs; const c = [...rs]; [c[i], c[j]] = [c[j], c[i]]; return c })
  const edit = (i: number, patch: Partial<FormSection>) => setRows((rs) => rs.map((r, k) => (k === i ? { ...r, ...patch } : r)))

  async function save() {
    if (saving.current) return
    saving.current = true
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/signing/templates', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ starter: starterId, name: title.trim(), sections: rows.map(({ heading, body }) => ({ heading, body })), senderBlanks: choosable.filter(isMine) }) })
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
        {locked ? (
          <p className="text-base">This wording is set by law and cannot be changed here. The dates are filled in automatically when you send it.</p>
        ) : (
          <p className="text-base">Text in [brackets] is a blank. Type over it, or choose below who fills it in.</p>
        )}
        {locked && rows.map((r) => (
          <Card key={r.key} className="whitespace-pre-line p-3 text-base">
            {r.heading && <p className="font-semibold">{r.heading}</p>}
            <p>{r.body}</p>
          </Card>
        ))}
        {!locked && rows.map((r, i) => (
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
        {!locked && <Button type="button" variant="secondary" className="w-full" onClick={() => setRows((rs) => [...rs, { key: nextKey.current++, heading: '', body: '' }])}>+ Add a section</Button>}
      </section>

      {(choosable.length > 0 || autoBlanks.length > 0) && (
        <section aria-labelledby="blanks" className="space-y-2">
          <h2 id="blanks" className="text-lg font-semibold">Who fills in each blank</h2>
          <p className="text-base">&quot;We fill it in&quot; = you type it when you send the form, and the {primarySigner.toLowerCase()} cannot change it.</p>
          {autoBlanks.map((label) => (
            <Card key={label} className="p-3 text-base"><span className="font-semibold">{label}</span>: filled in automatically when sent</Card>
          ))}
          {choosable.map((label) => {
            const mine = isMine(label)
            return (
              <Card key={label} className="p-3">
                <p className="text-base font-semibold">{label}</p>
                <div className="mt-2 grid grid-cols-2 gap-2" role="group" aria-label={`Who fills in ${label}`}>
                  <Button type="button" variant={mine ? 'primary' : 'secondary'} aria-pressed={mine} onClick={() => toggle(label, true)}>We fill it in</Button>
                  <Button type="button" variant={mine ? 'secondary' : 'primary'} aria-pressed={!mine} onClick={() => toggle(label, false)}>{primarySigner}</Button>
                </div>
              </Card>
            )
          })}
        </section>
      )}

      {error && <Card role="alert" className="border-danger p-3 text-base font-medium text-danger">{error}</Card>}

      <BottomBar nav>
        <Button type="button" size="lg" className="w-full" loading={busy} disabled={!title.trim() || rows.every((r) => !r.heading.trim() && !r.body.trim())} onClick={save}>{busy ? 'Saving…' : 'Save form'}</Button>
      </BottomBar>
    </div>
  )
}
