'use client'

import { useState, type ReactNode } from 'react'

import BackLink from '@/components/BackLink'
import { Button } from '@/components/ui/button'
import { formatPhone } from '@/lib/format'
import type { DrawRequest, DrawRow } from '@/lib/funding/draw-request'
import { formatCurrency } from '@/lib/job-payments'
import { ymdLabel } from '@/lib/ymd-label'
import { pct } from './shared'

const day = (ymd: string | null) => (ymd ? `${ymdLabel(ymd)}, ${ymd.slice(0, 4)}` : '')
const PHOTOS_FIRST = 12

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="mt-6 break-inside-avoid"><h2 className="border-b border-gray-900 pb-1 text-base font-bold text-gray-900">{title}</h2>{children}</section>
}
function Fact({ label, cents, strong, minus }: { label: string; cents: number; strong?: boolean; minus?: boolean }) {
  return <div className={`flex justify-between gap-4 py-1 ${strong ? 'border-t border-gray-900 font-bold' : ''}`}><dt>{label}</dt><dd className="shrink-0 tabular-nums">{minus && cents > 0 ? '− ' : ''}{formatCurrency(cents)}</dd></div>
}

/**
 * The draw request as the bank gets it. The yellow box and the buttons are for us and never print. A photo can be left out of this
 * printing; nothing is saved from here.
 */
export default function DrawRequestView({ draw: d, jobId, today, company }: { draw: DrawRequest; jobId: string; today: string; company: { name: string; address: string; phone: string; email: string } }) {
  const [out, setOut] = useState<ReadonlySet<string>>(() => new Set(d.photos.slice(PHOTOS_FIRST).map((p) => p.id)))
  const flip = (id: string) => setOut((s) => { const n = new Set(s); if (!n.delete(id)) n.add(id); return n })
  const shown = d.photos.filter((p) => !out.has(p.id)).length
  const rows: DrawRow[] = [...d.earlier, d.line]
  return (
    <div data-light-only data-testid="draw-request" className="min-h-screen bg-white text-gray-900">
      <div className="mx-auto max-w-[800px] px-4 py-5 text-sm sm:px-8 print:max-w-none print:p-0">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2 print:hidden">
          <BackLink href={`/ops/jobs/${jobId}?tab=money#funding-section`} label="Funding" />
          <Button onClick={() => window.print()}>Print or save as PDF</Button>
        </div>
        {d.missing.length > 0 ? (
          <div data-testid="draw-missing" className="mb-6 rounded-box border border-amber-300 bg-amber-50 px-4 py-3 text-base print:hidden">
            <p className="font-semibold">Before you send it. This box does not print.</p>
            <ul className="mt-1 list-disc pl-5">{d.missing.map((m) => <li key={m}>{m}</li>)}</ul>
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
            {d.viaClient ? <p>Pays the client, who pays us.</p> : null}
          </div>
        </div>

        <Section title={d.line.label}>
          {d.stage ? <p className="mt-2">Work: {d.stage.name}{d.stage.done ? ', done' : ''}</p> : null}
          <dl className="mt-1">
            {d.askedCents !== null ? <Fact label="Asked for" cents={d.askedCents} /> : null}
            <Fact label={d.askedCents !== null ? 'Approved' : 'Amount asked for'} cents={d.line.amountCents} />
            {d.line.heldCents > 0 ? <Fact label={`Held back (retainage)${d.payer.held_bps > 0 ? `, ${pct(d.payer.held_bps)}` : ''}`} cents={d.line.heldCents} minus /> : null}
            <Fact label="Please pay" cents={d.line.netCents} strong />
          </dl>
        </Section>

        <Section title={`Draws from ${d.payer.name}`}>
          <table className="mt-1 w-full border-collapse">
            <thead><tr className="border-b border-gray-300 text-left"><th className="py-1.5 pr-2 font-semibold">Draw</th><th className="hidden py-1.5 pr-2 font-semibold sm:table-cell print:table-cell">Asked</th><th className="py-1.5 pr-2 text-right font-semibold">Amount</th><th className="py-1.5 pr-2 text-right font-semibold">Held</th><th className="py-1.5 text-right font-semibold">Paid</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} className={`border-b border-gray-200 align-top ${r.id === d.line.id ? 'font-bold' : ''}`}>
                  <td className="py-1.5 pr-2">{r.label}{r.id === d.line.id ? ' (this one)' : ''}</td>
                  <td className="hidden whitespace-nowrap py-1.5 pr-2 sm:table-cell print:table-cell">{day(r.on)}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{formatCurrency(r.amountCents)}</td>
                  <td className="py-1.5 pr-2 text-right tabular-nums">{r.release ? 'Released' : r.heldCents > 0 ? formatCurrency(r.heldCents) : ''}</td>
                  <td className="py-1.5 text-right tabular-nums">{r.paidCents > 0 ? formatCurrency(r.paidCents) : ''}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </Section>

        <Section title="Where the money stands">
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
            <ul>{d.changeOrders.map((c) => <li key={c.id} className="flex justify-between gap-4 border-b border-gray-200 py-1.5"><span className="min-w-0 break-words">{c.number}{c.description ? `: ${c.description}` : ''}</span><span className="shrink-0 tabular-nums">{c.deltaCents < 0 ? '− ' : ''}{formatCurrency(Math.abs(c.deltaCents))}</span></li>)}</ul>
          </Section>
        ) : null}
        {d.inspections.length > 0 ? (
          <Section title="Inspections">
            <ul>{d.inspections.map((i) => <li key={i.id} className="flex justify-between gap-4 border-b border-gray-200 py-1.5"><span className="min-w-0 break-words">{i.name}{i.permit ? `, ${i.permit}` : ''}</span><span className="shrink-0">{i.result === 'passed' ? 'Passed' : 'Failed'} {day(i.on)}</span></li>)}</ul>
          </Section>
        ) : null}
        {d.waivers.length > 0 ? (
          <Section title="Lien waivers">
            <p className="mt-1 print:hidden">Attach these files when you send it. They are under Files on the job.</p>
            <ul>{d.waivers.map((w) => <li key={w.id} className="flex justify-between gap-4 border-b border-gray-200 py-1.5"><span className="min-w-0 break-words">{w.title}</span><span className="shrink-0">{day(w.on)}</span></li>)}</ul>
          </Section>
        ) : null}
        {d.photos.length > 0 ? (
          <section className={`mt-6 ${shown === 0 ? 'print:hidden' : ''}`}>
            <h2 className="border-b border-gray-900 pb-1 text-base font-bold">Photos{d.since ? ` since ${day(d.since)}` : ''}</h2>
            <p className="mt-1 print:hidden">{shown} of {d.photos.length} print.</p>
            <ul className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3 print:grid-cols-3">
              {d.photos.map((p) => (
                <li key={p.id} className={`break-inside-avoid ${out.has(p.id) ? 'print:hidden' : ''}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element -- a private file behind the signed-in file route; every photo must be loaded before printing */}
                  <img src={p.href} alt={p.caption ?? `Photo ${day(p.on)}`} className={`aspect-[4/3] w-full rounded-ui object-cover ${out.has(p.id) ? 'opacity-40' : ''}`} />
                  <p className="mt-1">{p.caption ? `${p.caption}, ` : ''}{day(p.on)}</p>
                  <Button variant="secondary" size="sm" className="mt-1 w-full print:hidden" onClick={() => flip(p.id)}>{out.has(p.id) ? 'Print it' : 'Leave out'}</Button>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </div>
  )
}
