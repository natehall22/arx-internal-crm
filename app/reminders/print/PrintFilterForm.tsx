'use client'

import { useEffect, useRef, useState, useTransition } from 'react'
import { usePathname, useRouter } from 'next/navigation'

import { PRINT_WHEN_LABELS, type PrintWhen } from '@/lib/reminder-print-filter'

const SELECT = 'min-h-tap rounded border border-[#555] bg-white px-2 text-base text-[#111]'

/**
 * Whose / When. A change applies at once and goes into the address (reload, share and print keep it). The "Show" button is only
 * for the moment before the page's script runs: it is a plain GET form. autoComplete="off" stops the browser putting an old pick
 * back into a dropdown after a reload, which would not match the list below it.
 */
export default function PrintFilterForm({ who, when, allLabel, people }: {
  who: string
  when: PrintWhen
  allLabel: string
  people: Array<{ id: string; full_name: string | null }>
}) {
  const router = useRouter()
  const pathname = usePathname()
  const form = useRef<HTMLFormElement>(null)
  const [ready, setReady] = useState(false)
  const [pending, start] = useTransition()

  const apply = () => {
    if (!form.current) return
    const q = new URLSearchParams(new FormData(form.current) as unknown as Record<string, string>).toString()
    start(() => router.replace(`${pathname}?${q}`, { scroll: false }))
  }

  useEffect(() => {
    setReady(true)
    // Picked before the script ran: apply it now.
    const el = form.current?.elements
    if (el && ((el.namedItem('who') as HTMLSelectElement).value !== who || (el.namedItem('when') as HTMLSelectElement).value !== when)) apply()
    // eslint-disable-next-line react-hooks/exhaustive-deps -- first load only
  }, [])

  return (
    <form ref={form} method="get" autoComplete="off" className="mb-4 flex flex-wrap items-end gap-3 print:hidden">
      <label className="flex flex-col gap-1 text-ui-sm font-semibold text-[#111]">
        Whose
        <select name="who" defaultValue={who} onChange={apply} className={SELECT}>
          <option value="mine">Mine</option>
          <option value="all">{allLabel}</option>
          {people.map((p) => (
            <option key={p.id} value={p.id}>{p.full_name ?? 'Unnamed'}</option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-ui-sm font-semibold text-[#111]">
        When
        <select name="when" defaultValue={when} onChange={apply} className={SELECT}>
          {(Object.keys(PRINT_WHEN_LABELS) as PrintWhen[]).map((w) => (
            <option key={w} value={w}>{PRINT_WHEN_LABELS[w]}</option>
          ))}
        </select>
      </label>
      {ready ? null : <button type="submit" className="min-h-tap rounded border border-[#111] bg-white px-4 text-base font-semibold text-[#111]">Show</button>}
      <p role="status" className="self-center text-base text-[#111]">{pending ? 'Updating…' : ''}</p>
    </form>
  )
}
