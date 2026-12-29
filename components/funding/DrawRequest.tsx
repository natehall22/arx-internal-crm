'use client'

import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'

import BackLink from '@/components/BackLink'
import { Button } from '@/components/ui/button'
import { formatPhone } from '@/lib/format'
import type { DrawRequest, DrawRow } from '@/lib/funding/draw-request'
import { formatCurrency } from '@/lib/job-payments'
import { ymdLabel } from '@/lib/ymd-label'
import { pct } from './shared'

const day = (ymd: string | null) => (ymd ? `${ymdLabel(ymd)}, ${ymd.slice(0, 4)}` : '')
const PHOTOS_FIRST = 12
/** How long the print waits for photos before it asks. */
const PHOTO_WAIT_MS = 30_000

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="mt-6"><h2 className="break-after-avoid border-b border-gray-900 pb-1 text-base font-bold text-gray-900">{title}</h2>{children}</section>
}
function Fact({ label, cents, strong, minus }: { label: string; cents: number; strong?: boolean; minus?: boolean }) {
  return <div className={`flex justify-between gap-4 py-1 ${strong ? 'border-t border-gray-900 font-bold' : ''}`}><dt className="min-w-0 break-words">{label}</dt><dd className="shrink-0 tabular-nums">{minus && cents > 0 ? '− ' : ''}{formatCurrency(cents)}</dd></div>
}

/**
 * The draw request as the bank gets it. The yellow box and the buttons are for us and never print. A photo can be left out of this
 * printing; nothing is saved from here.
 */
export default function DrawRequestView({ draw: d, jobId, today, company }: { draw: DrawRequest; jobId: string; today: string; company: { name: string; address: string; phone: string; email: string; /** false = could not be read: the page has no letterhead. */ read: boolean } }) {
  // Left out until somebody taps them in: photos past the first 12, and files that are only named a waiver.
  const [out, setOut] = useState<ReadonlySet<string>>(() => new Set([...d.photos.slice(PHOTOS_FIRST).map((p) => p.id), ...d.waivers.filter((w) => w.state === 'check').map((w) => w.id)]))
  const [broken, setBroken] = useState<ReadonlySet<string>>(new Set())
  const [printing, setPrinting] = useState(false)
  /** Photos still on their way when the wait ran out: nothing prints until somebody says wait or leave them out. */
  const [late, setLate] = useState<string[]>([])
  const photoList = useRef<HTMLUListElement>(null)
  const flip = (id: string) => setOut((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n })
  const prints = (id: string) => !out.has(id) && !broken.has(id)
  const shown = d.photos.filter((p) => prints(p.id)).length
  const waiversShown = d.waivers.filter((w) => prints(w.id)).length
  /** Waits for the photos that go on the paper; one that cannot be opened is marked, however early it failed (`decode` answers at any time). */
  const settlePhotos = useCallback(async (waiting: Set<string> = new Set()) => {
    const imgs = Array.from(photoList.current?.querySelectorAll<HTMLImageElement>('img[data-prints="yes"]') ?? [])
    await Promise.all(imgs.map((i) => {
      const id = i.dataset.photo ?? ''
      waiting.add(id)
      return i.decode().catch(() => { setBroken((s) => new Set(s).add(id)) }).then(() => { waiting.delete(id) })
    }))
  }, [])
  useEffect(() => { void settlePhotos() }, [settlePhotos])
  // One frame, so a photo that just failed or was left out is off the paper before it prints.
  const toPaper = () => requestAnimationFrame(() => window.print())
  /** Prints once every photo that goes on the paper has arrived. Still waiting after half a minute: asks, never prints a blank. */
  const print = async () => {
    setLate([])
    setPrinting(true)
    const waiting = new Set<string>()
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([settlePhotos(waiting), new Promise((done) => { timer = setTimeout(done, PHOTO_WAIT_MS) })])
    clearTimeout(timer)
    setPrinting(false)
    if (waiting.size > 0) setLate(Array.from(waiting))
    else toPaper()
  }
  const printWithout = () => { setOut((s) => new Set([...Array.from(s), ...late])); setLate([]); toPaper() }
  const office = [...(company.read ? [] : ['Your company name and address could not be read, so the page has no letterhead. Refresh before you print.']), ...d.missing, ...(broken.size > 0 ? [`${broken.size === 1 ? '1 photo' : `${broken.size} photos`} could not be opened and will not print.`] : [])]
  const rows: DrawRow[] = [...d.earlier, d.line]
  return (
    <div data-light-only data-testid="draw-request" className="draw-paper min-h-screen bg-white print:min-h-0 text-gray-900">
      <div className="mx-auto max-w-[800px] px-4 py-5 text-sm sm:px-8 print:max-w-none print:p-0">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
          <BackLink href={`/ops/jobs/${jobId}?tab=money#funding-section`} label="Funding" />
          <Button loading={printing} onClick={() => void print()}>{printing ? 'Getting the photos…' : 'Print or save as PDF'}</Button>
        </div>
        {late.length > 0 ? (
          <div role="alert" className="mb-4 flex flex-wrap items-center gap-2 rounded-box border border-amber-300 bg-amber-50 px-4 py-3 text-base print:hidden">
            <p className="font-semibold">{late.length === 1 ? '1 photo is' : `${late.length} photos are`} still loading.</p>
            <Button variant="secondary" size="sm" onClick={() => void print()}>Wait</Button>
            <Button variant="secondary" size="sm" onClick={printWithout}>{late.length === 1 ? 'Leave it out' : 'Leave them out'}</Button>
          </div>
        ) : null}
        {office.length > 0 ? (
          <div data-testid="draw-missing" className="mb-6 rounded-box border border-amber-300 bg-amber-50 px-4 py-3 text-base print:hidden">
            <p className="font-semibold">Before you send it. This box does not print.</p>
            <ul className="mt-1 list-disc pl-5">{office.map((m) => <li key={m}>{m}</li>)}</ul>
          </div>
        ) : null}

        <header className="flex flex-wrap items-start justify-between gap-4">
          <div>
            <p className="text-xl font-bold">{company.name}</p>
            {[company.address, company.phone, company.email].filter(Boolean).map((l) => <p key={l}>{l}</p>)}
          </div>
          <div className="sm:text-right">
            <h1 className="text-2xl font-bold">Draw request</h1>{/* ui-ok: the title of a printed paper, not a page header */}
            <p>{day(d.askedOn ?? today)}</p>
            {d.jobNumber ? <p>Job {d.jobNumber}</p> : null}
          </div>
        </header>

        <div className="mt-5 grid grid-cols-1 gap-4 rounded-box border border-gray-300 p-4 sm:grid-cols-2 print:grid-cols-2">
          <div>
            <p className="font-bold">{d.payer.name}</p>
            {d.payer.loan_number ? <p>Loan {d.payer.loan_number}</p> : null}
            {d.payer.contact_name ? <p>Attn: {d.payer.contact_name}</p> : null}
            {d.payer.contact_email ? <p className="break-words">{d.payer.contact_email}</p> : null}
            {d.payer.contact_phone ? <p>{formatPhone(d.payer.contact_phone)}</p> : null}
          </div>
          <div>
            <p className="font-bold">{d.client}</p>
            <p>{d.address}</p>
            {d.permitNumber ? <p>Permit {d.permitNumber}</p> : null}
          </div>
        </div>

        {d.viaClient ? <p className="mt-2 text-base print:hidden">{d.payer.name} pays the client, who pays you. That is not printed.</p> : null}

        <Section title={d.line.label}>
          {d.stage ? <p className="mt-2">Work: {d.stage.name}{d.stage.done ? ', done' : ''}</p> : null}
          <dl className="mt-1">
            {d.askedCents !== null ? <Fact label="Asked for" cents={d.askedCents} /> : null}
            <Fact label={d.askedCents !== null ? 'Approved' : 'Amount asked for'} cents={d.line.amountCents} />
            {d.line.heldCents > 0 ? <Fact label={`Held back (retainage)${d.heldBps ? `, ${pct(d.heldBps)}` : ''}`} cents={d.line.heldCents} minus /> : null}
            <Fact label="Please pay" cents={d.line.netCents} strong />
          </dl>
        </Section>

        <Section title={`Draws from ${d.payer.name}`}>
          <ul data-testid="draw-rows" className="sm:hidden print:hidden">
            {rows.map((r) => (
              <li key={r.id} className={`border-b border-gray-200 py-2 ${r.id === d.line.id ? 'font-bold' : ''}`}>
                <p className="break-words">{r.label}{r.id === d.line.id ? ' (this one)' : ''}{r.on ? <span className="font-normal">, {day(r.on)}</span> : null}</p>
                <dl><Fact label={r.release ? 'Held money released' : 'Amount'} cents={r.amountCents} />{r.heldCents > 0 ? <Fact label="Held" cents={r.heldCents} /> : null}{r.paidCents > 0 ? <Fact label="Paid" cents={r.paidCents} /> : null}</dl>
              </li>
            ))}
          </ul>
          <table className="mt-1 hidden w-full border-collapse sm:table print:table">
            <thead><tr className="border-b border-gray-300 text-left"><th className="py-1.5 pr-2 font-semibold">Draw</th><th className="py-1.5 pr-2 font-semibold">Asked</th><th className="py-1.5 pr-2 text-right font-semibold">Amount</th><th className="py-1.5 pr-2 text-right font-semibold">Held</th><th className="py-1.5 text-right font-semibold">Paid</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={`break-inside-avoid border-b border-gray-200 align-top ${r.id === d.line.id ? 'font-bold' : ''}`}>
                  <td className="py-1.5 pr-2">{r.label}{r.id === d.line.id ? ' (this one)' : ''}</td>
                  <td className="whitespace-nowrap py-1.5 pr-2">{day(r.on)}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{formatCurrency(r.amountCents)}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{r.release ? 'Released' : r.heldCents > 0 ? formatCurrency(r.heldCents) : ''}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.paidCents > 0 ? formatCurrency(r.paidCents) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="Where the money stands">
          <p className="mt-1">Figures as of {day(today)}.</p>
          <div className="grid grid-cols-1 gap-x-10 sm:grid-cols-2 print:grid-cols-2">
            <dl className="mt-1">
              <Fact label="Original contract" cents={d.originalCents} />
              <div className="flex justify-between gap-4 py-1"><dt>Signed change orders</dt><dd className="tabular-nums">{d.changeOrderCents < 0 ? '− ' : ''}{formatCurrency(Math.abs(d.changeOrderCents))}</dd></div>
              <Fact label="Contract now" cents={d.contractCents} strong />
            </dl>
            <dl className="mt-1">
              <Fact label={`Share ${d.payer.name} pays`} cents={d.shareCents} />
              <Fact label="Asked for, with this draw" cents={d.askedToDateCents} />
              <Fact label="Not asked for yet" cents={d.leftCents} />
              <Fact label="Held back to date" cents={d.heldToDateCents} />
            </dl>
          </div>
        </Section>

        {d.changeOrders.length > 0 ? (
          <Section title="Signed change orders">
            <ul>{d.changeOrders.map((c) => <li key={c.id} className="flex break-inside-avoid justify-between gap-4 border-b border-gray-200 py-1.5"><span className="min-w-0 break-words">{c.number}{c.description ? `: ${c.description}` : ''}</span><span className="shrink-0 tabular-nums">{c.deltaCents < 0 ? '− ' : ''}{formatCurrency(Math.abs(c.deltaCents))}</span></li>)}</ul>
          </Section>
        ) : null}
        {d.inspections.length > 0 ? (
          <Section title="Inspections">
            <ul>{d.inspections.map((i) => <li key={i.id} className="flex break-inside-avoid justify-between gap-4 border-b border-gray-200 py-1.5"><span className="min-w-0 break-words">{i.name}{i.permit ? `, ${i.permit}` : ''}</span><span className="shrink-0">{i.result === 'passed' ? 'Passed' : 'Failed'} {day(i.on)}</span></li>)}</ul>
          </Section>
        ) : null}
        {d.waivers.length > 0 ? (
          <section className={`mt-6 ${waiversShown === 0 ? 'print:hidden' : ''}`}>
            <h2 className="break-after-avoid border-b border-gray-900 pb-1 text-base font-bold">Lien waivers</h2>
            <p className="mt-1 print:hidden">Attach these when you send it. A form signed here is in the customer’s documents; a file is under Files on the job. Your choice is for this printing only.</p>
            <ul>
              {d.waivers.map((w) => (
                <li key={w.id} className={`flex break-inside-avoid flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b border-gray-200 py-1.5 ${out.has(w.id) ? 'print:hidden' : ''}`}>
                  <span className="min-w-0 break-words">{w.title}{w.by ? `, signed by ${w.by}` : ''}{w.on ? `, ${day(w.on)}` : ''}</span>
                  {w.state === 'check' ? <Button variant="secondary" size="sm" className="print:hidden" onClick={() => flip(w.id)}>{out.has(w.id) ? 'It is signed, print it' : 'Leave out'}</Button> : null}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
        {d.photos.length > 0 ? (
          <section className={`mt-6 ${shown === 0 ? 'print:hidden' : ''}`}>
            <h2 className="break-after-avoid border-b border-gray-900 pb-1 text-base font-bold">Photos{d.since ? ` since ${day(d.since)}` : ''}</h2>
            <p className="mt-1 print:hidden">{shown} of {d.photos.length} print.</p>
            <ul ref={photoList} className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 print:grid-cols-3">
              {d.photos.map((p) => (
                <li key={p.id} className={`break-inside-avoid ${prints(p.id) ? '' : 'print:hidden'}`}>
                  {broken.has(p.id) ? <p className="rounded-ui bg-amber-50 p-3 text-base">This photo could not be opened.</p> : (
                    // eslint-disable-next-line @next/next/no-img-element -- a private file behind the signed-in photo route, and every photo must be loaded before printing
                    <img src={p.href} alt={p.caption ?? `Photo ${day(p.on)}`} data-photo={p.id} data-prints={out.has(p.id) ? 'no' : 'yes'} loading={out.has(p.id) ? 'lazy' : 'eager'} onError={() => setBroken((s) => new Set(s).add(p.id))} className={`rounded-ui object-cover ${out.has(p.id) ? 'h-16 w-20 opacity-60' : 'aspect-[4/3] w-full'}`} />
                  )}
                  <p className="mt-1 break-words">{p.caption ? `${p.caption}, ` : ''}{day(p.on)}</p>
                  {broken.has(p.id) ? null : <Button variant="secondary" size="sm" className="mt-1 w-full print:hidden" onClick={() => flip(p.id)}>{out.has(p.id) ? 'Print it' : 'Leave out'}</Button>}
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  )
}
