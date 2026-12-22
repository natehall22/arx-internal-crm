'use client'

/**
 * Sell → Builders: builder cards, and the side panel that drills builder → development → lot → jobs. Each breadcrumb step goes back
 * one tap. Everything shown comes from the server already gated (money only for office / owners: lib/builders-db.ts).
 */
import * as React from 'react'
import Link from 'next/link'

import ContactActions from '@/components/customer/ContactActions'
import { StageChip } from '@/components/ops/LotStageChip'
import PhoneLink from '@/components/PhoneLink'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { confirmDialog } from '@/components/ui/confirm-dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { FillBar } from '@/components/ui/fill-bar'
import { PageHeader } from '@/components/ui/page-header'
import { openInPanel, PanelFact, SidePanel, useSidePanelUrl } from '@/components/ui/side-panel'
import { toast } from '@/components/ui/toast'
import { BUILDER_STATUS_LABELS, countWord, type BuilderCard, type DevelopmentRow, type JobRow, type LotRow } from '@/lib/builders'
import type { BuilderPanel, BuildersList } from '@/lib/builders-db'
import { formatCents } from '@/lib/format'

const builderHref = (id: string) => `/builders?open=${encodeURIComponent(id)}`

export default function BuildersView({ list }: { list: BuildersList }) {
  const panel = useSidePanelUrl()
  const card = list.builders.find((b) => b.id === panel.id) ?? null
  return (
    <>
      <PageHeader title="Builders" subtitle={countWord(list.builders.length, 'builder')} />
      {list.truncated ? <p className="text-ui-sm text-ink">Some builders have more lots than one screen holds: their lot counts (marked +) may be short.</p> : null}
      {list.builders.length === 0 ? (
        <EmptyState title="No builders yet" body="A customer whose work category is New build shows here." />
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3" aria-label="Builders">
          {list.builders.map((b) => (
            <li key={b.id} data-builder-id={b.id}>
              <BuilderCardLink b={b} active={b.id === panel.id} onOpen={() => panel.open(b.id)} />
            </li>
          ))}
        </ul>
      )}
      <BuilderSidePanel id={panel.id} card={card} onClose={panel.close} guard={panel.guard} />
    </>
  )
}

function BuilderCardLink({ b, active, onOpen }: { b: BuilderCard; active: boolean; onOpen: () => void }) {
  return (
    <Link
      href={builderHref(b.id)}
      onClick={openInPanel(onOpen)}
      aria-current={active ? 'true' : undefined}
      className={`look-card flex min-h-tap flex-col gap-2 rounded-ui border bg-surface p-4 text-ink shadow-sm ${active ? 'border-brand-700 ring-2 ring-brand-700' : 'border-surface-line'}`}
    >
      <span className="flex items-start justify-between gap-2">
        <span className="min-w-0 break-words text-ui-lg font-semibold text-ink">{b.name}</span>
        <Badge tone={b.status === 'active' ? 'success' : 'neutral'}>{BUILDER_STATUS_LABELS[b.status]}</Badge>
      </span>
      <span className="text-ui-sm text-ink">{countWord(b.developmentCount, 'development')} · {countWord(b.lotCount, 'lot')}{b.lotsShort ? '+' : ''}</span>
      {b.percentDone !== null ? <FillBar share={b.percentDone / 100} /> : null}
      <span className="flex flex-wrap items-center justify-between gap-2 text-ui-sm text-ink">
        <span>{b.progressHidden ? '' : b.percentDone === null ? 'No lots yet' : `${b.percentDone}% of lots done`}</span>
        {b.owes !== undefined ? <span className="font-semibold" data-testid="builder-owes">{b.owes === null ? 'Owes: couldn’t load' : `Owes ${formatCents(b.owes.owedCents)}${b.owes.capped ? '+' : ''}`}</span> : null}
      </span>
    </Link>
  )
}

type Step = { dev: string | null; lot: string | null }
type Load = { state: 'loading' } | { state: 'error'; message: string } | { state: 'ready'; panel: BuilderPanel }

function BuilderSidePanel({ id, card, onClose, guard }: { id: string | null; card: BuilderCard | null; onClose: () => void; guard: ReturnType<typeof useSidePanelUrl>['guard'] }) {
  const [load, setLoad] = React.useState<Load>({ state: 'loading' })
  const [step, setStep] = React.useState<Step>({ dev: null, lot: null })
  const [nonce, setNonce] = React.useState(0)

  React.useEffect(() => {
    setStep({ dev: null, lot: null })
    if (!id) return
    let live = true
    setLoad({ state: 'loading' })
    fetch(`/api/builders/${encodeURIComponent(id)}`, { cache: 'no-store' })
      .then(async (res) => {
        const body = await res.json().catch(() => ({}))
        if (!live) return
        if (!res.ok || !body.panel) setLoad({ state: 'error', message: res.status === 404 ? 'This builder isn’t in your list.' : body.error || 'Couldn’t load this builder right now.' })
        else setLoad({ state: 'ready', panel: body.panel as BuilderPanel })
      })
      .catch(() => live && setLoad({ state: 'error', message: 'Couldn’t load this builder right now.' }))
    return () => {
      live = false
    }
  }, [id, nonce])

  const p = load.state === 'ready' && load.panel.id === id ? load.panel : null
  const dev = p && step.dev ? p.drill.developments.find((d) => d.key === step.dev) ?? null : null
  const lot = p && step.lot ? [...(dev?.lots ?? []), ...p.drill.lotsWithoutDevelopment].find((l) => l.propertyId === step.lot) ?? null : null
  const name = p?.name ?? card?.name ?? 'Builder'

  const crumbs: Array<{ label: string; go?: () => void }> = [{ label: 'Builders', go: onClose }, { label: name, go: step.dev || step.lot ? () => setStep({ dev: null, lot: null }) : undefined }]
  if (dev) crumbs.push({ label: dev.name, go: lot ? () => setStep({ dev: dev.key, lot: null }) : undefined })
  if (lot) crumbs.push({ label: lot.name })

  const title = lot ? lot.name : dev ? dev.name : name
  const status = lot ? (lot.stageHidden ? null : <StageChip stage={lot.stage} />) : dev ? (dev.percentDone === null ? null : <Badge tone="neutral">{dev.percentDone}% done</Badge>) : p ? <Badge tone={p.status === 'active' ? 'success' : 'neutral'}>{BUILDER_STATUS_LABELS[p.status]}</Badge> : null

  return (
    <SidePanel
      open={id !== null}
      onClose={onClose}
      guard={guard}
      recordKey={`${id ?? ''}|${step.dev ?? ''}|${step.lot ?? ''}`}
      returnFocusSelector={id ? `[data-builder-id="${id.replace(/[^A-Za-z0-9_-]/g, '')}"] a` : undefined}
      breadcrumb={<Breadcrumb crumbs={crumbs} />}
      title={title}
      status={status}
      fullPageHref={id ? `/c/${id}` : undefined}
    >
      {load.state === 'loading' && !p ? <p className="text-ink">Loading…</p> : null}
      {load.state === 'error' ? (
        <div className="flex flex-col items-start gap-2">
          <p className="text-ink">{load.message}</p>
          <Button variant="secondary" onClick={() => setNonce((n) => n + 1)}>Try again</Button>
        </div>
      ) : null}
      {p && lot ? <LotLevel p={p} lot={lot} dev={dev} /> : null}
      {p && dev && !lot ? <DevelopmentLevel dev={dev} p={p} onLot={(l) => setStep({ dev: dev.key, lot: l })} /> : null}
      {p && !dev && !lot ? <BuilderLevel p={p} onDev={(k) => setStep({ dev: k, lot: null })} onLot={(l) => setStep({ dev: null, lot: l })} /> : null}
    </SidePanel>
  )
}

function Breadcrumb({ crumbs }: { crumbs: Array<{ label: string; go?: () => void }> }) {
  return (
    <nav aria-label="Where you are" className="-ml-1 flex flex-wrap items-center">
      {crumbs.map((c, i) => (
        <React.Fragment key={`${i}-${c.label}`}>
          {i > 0 ? <span aria-hidden="true" className="px-1 text-ink">›</span> : null}
          {c.go ? (
            <button type="button" onClick={c.go} className="inline-flex min-h-tap items-center rounded-ui px-1 font-semibold text-brand-800 underline">{c.label}</button>
          ) : (
            <span aria-current="page" className="inline-flex min-h-tap items-center px-1 font-bold text-ink">{c.label}</span>
          )}
        </React.Fragment>
      ))}
    </nav>
  )
}

function Section({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h3 className="text-ui-base font-bold text-ink">{title}</h3>
      {children}
    </section>
  )
}

const rowClass = 'look-plain flex min-h-tap w-full items-center gap-3 rounded-ui border border-theme-edge bg-theme-page px-3 py-2 text-left text-ink'

function DrillRow({ name, detail, chip, onOpen, href }: { name: string; detail: string; chip: React.ReactNode; onOpen?: () => void; href?: string | null }) {
  const body = (
    <>
      <span className="min-w-0 flex-1">
        <span className="block break-words font-semibold text-ink">{name}</span>
        <span className="block break-words text-ui-sm text-ink">{detail}</span>
      </span>
      {chip}
      {onOpen || href ? <span aria-hidden="true" className="text-xl text-ink">›</span> : null}
    </>
  )
  if (onOpen) return <button type="button" onClick={onOpen} className={rowClass}>{body}</button>
  if (href) return <Link href={href} className={rowClass}>{body}</Link>
  return <div className={rowClass}>{body}</div>
}

function JobRows({ jobs, canOpen }: { jobs: JobRow[]; canOpen: boolean }) {
  return (
    <ul className="flex flex-col gap-2">
      {jobs.map((j) => (
        <li key={j.id}><DrillRow name={j.name} detail={j.detail} chip={j.hidden ? null : <StageChip stage={j.stage} />} href={canOpen && !j.hidden ? `/ops/jobs/${j.id}` : null} /></li>
      ))}
    </ul>
  )
}

function LotRows({ lots, onLot }: { lots: LotRow[]; onLot: (propertyId: string) => void }) {
  return (
    <ul className="flex flex-col gap-2">
      {lots.map((l) => (
        <li key={l.propertyId}><DrillRow name={l.name} detail={l.detail} chip={l.stageHidden ? null : <StageChip stage={l.stage} />} onOpen={() => onLot(l.propertyId)} /></li>
      ))}
    </ul>
  )
}

function BuilderLevel({ p, onDev, onLot }: { p: BuilderPanel; onDev: (key: string) => void; onLot: (propertyId: string) => void }) {
  const d = p.drill
  return (
    <div className="flex flex-col gap-5">
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {p.quotes ? <PanelFact label="Open quotes">{p.quotes.length}</PanelFact> : null}
        {p.changeOrders ? <PanelFact label="Change orders">{p.changeOrders.length}</PanelFact> : null}
        {p.money !== undefined ? (
          <PanelFact label="Owes (office)">
            <span data-testid="panel-owes">{p.money === null ? 'Couldn’t load' : `${formatCents(p.money.owedCents)}${p.money.capped ? '+' : ''}`}</span>
          </PanelFact>
        ) : null}
      </div>

      <Actions p={p} />

      <Section title="Developments">
        {d.developments.length === 0 && d.lotsWithoutDevelopment.length === 0 ? <p className="text-ink">No lots yet.</p> : null}
        {d.developments.length ? (
          <ul className="flex flex-col gap-2">
            {d.developments.map((dev) => (
              <li key={dev.key}><DrillRow name={dev.name} detail={dev.detail} chip={dev.percentDone === null ? null : <Badge tone="neutral">{dev.percentDone}% done</Badge>} onOpen={() => onDev(dev.key)} /></li>
            ))}
          </ul>
        ) : null}
      </Section>
      {d.lotsWithoutDevelopment.length ? (
        <Section title="Lots without a development"><LotRows lots={d.lotsWithoutDevelopment} onLot={onLot} /></Section>
      ) : null}
      {d.jobsWithoutLot.length ? (
        <Section title="Jobs without a lot"><JobRows jobs={d.jobsWithoutLot} canOpen={p.actions.openJobs} /></Section>
      ) : null}

      {p.quotes && p.quotes.length ? (
        <Section title="Open quotes">
          <ul className="flex flex-col gap-2">
            {p.quotes.map((q) => (
              <li key={q.id}><DrillRow name={q.number ? `Quote ${q.number}` : 'Quote'} detail={q.status === 'draft' ? 'Draft' : q.status === 'viewed' ? 'Viewed by the builder' : 'Sent'} chip={null} href={q.href} /></li>
            ))}
          </ul>
        </Section>
      ) : null}
      {p.changeOrders && p.changeOrders.length ? (
        <Section title="Change orders waiting on the builder">
          <ul className="flex flex-col gap-2">
            {p.changeOrders.map((c) => (
              <li key={c.id}><DrillRow name={c.number} detail={c.description || 'Waiting for signature'} chip={null} href={c.jobId && p.actions.openJobs ? `/ops/jobs/${c.jobId}` : null} /></li>
            ))}
          </ul>
        </Section>
      ) : null}

      {p.money ? (
        <Section title="Unpaid invoices">
          {p.money.invoices.length === 0 ? <p className="text-ink">Nothing owed.</p> : (
            <ul className="flex flex-col gap-2">
              {p.money.invoices.map((i) => (
                <li key={i.id} className={rowClass}>
                  <span className="min-w-0 flex-1">
                    <span className="block font-semibold text-ink">{i.number}</span>
                    <span className="block text-ui-sm text-ink">{i.due ? `Due ${i.due}` : 'No due date'}{i.overdue ? ' · Overdue' : ''}</span>
                  </span>
                  <span className="whitespace-nowrap font-semibold text-ink">{formatCents(i.balanceCents)}</span>
                </li>
              ))}
            </ul>
          )}
        </Section>
      ) : null}

      <Section title="Contacts">
        {p.contacts.length === 0 ? <p className="text-ink">No contact on file.</p> : (
          <ul className="flex flex-col gap-2" data-testid="builder-contacts">
            {p.contacts.map((c, i) => (
              <li key={`${c.name}-${i}`} className="look-plain rounded-ui border border-theme-edge bg-theme-page px-3 py-2 text-ink">
                <span className="block font-semibold">{c.name}{c.role ? ` · ${c.role}` : ''}{c.development ? ` (${c.development})` : ''}</span>
                {c.phone ? <PhoneLink value={c.phone} className="inline-flex min-h-tap items-center text-brand-800 underline" /> : null}
                {c.email ? <a href={`mailto:${c.email}`} className="ml-3 inline-flex min-h-tap items-center break-all text-brand-800 underline">{c.email}</a> : null}
              </li>
            ))}
          </ul>
        )}
      </Section>

      <Section title="Notes and calls">
        {p.notes === null ? <p className="text-ink">Notes show once the builder has a deal you can open.</p> : p.notes.length === 0 ? <p className="text-ink">No notes yet.</p> : (
          <ul className="flex flex-col gap-2">
            {p.notes.map((n) => (
              <li key={n.id} className="look-plain rounded-ui border border-theme-edge bg-theme-page px-3 py-2 text-ink">
                <span className="block text-ui-sm font-semibold">{n.author} · {n.at}</span>
                <span className="block whitespace-pre-wrap break-words">{n.body}</span>
              </li>
            ))}
          </ul>
        )}
      </Section>
    </div>
  )
}

function DevelopmentLevel({ dev, p, onLot }: { dev: DevelopmentRow; p: BuilderPanel; onLot: (propertyId: string) => void }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="text-ink">{countWord(dev.lots.length, 'lot')} · {p.name}</p>
      <LotRows lots={dev.lots} onLot={onLot} />
    </div>
  )
}

function LotLevel({ p, lot, dev }: { p: BuilderPanel; lot: LotRow; dev: DevelopmentRow | null }) {
  // Lot work is added on the lot's job page (the lot job card): the first job not finished, else the newest.
  const target = lot.jobs.filter((j) => !j.hidden).find((j) => j.stage !== 'done' && j.stage !== 'invoiced' && j.stage !== 'paid' && j.stage !== 'mowing') ?? lot.jobs.find((j) => !j.hidden) ?? null
  return (
    <div className="flex flex-col gap-4">
      <p className="text-ink">{[dev?.name, p.name].filter(Boolean).join(' · ')}{lot.address ? ` · ${lot.address}` : ''}</p>
      {lot.jobs.length === 0 ? <p className="text-ink">No job on this lot yet.</p> : <JobRows jobs={lot.jobs} canOpen={p.actions.openJobs} />}
      {target && p.actions.addLotWork && p.actions.openJobs ? (
        <div>
          <Button asChild><Link href={`/ops/jobs/${target.id}`} data-testid="builder-add-lot-work">Add lot work</Link></Button>
        </div>
      ) : null}
    </div>
  )
}

function Actions({ p }: { p: BuilderPanel }) {
  const [busy, setBusy] = React.useState(false)
  const sendStatement = async () => {
    if (busy || !(await confirmDialog({ title: 'Email this builder their statement?' }))) return
    setBusy(true)
    try {
      const res = await fetch(`/api/customers/${p.id}/statement`, { method: 'POST' })
      const body = await res.json().catch(() => ({}))
      if (!res.ok) toast.error(body.error || 'Could not email the statement')
      else toast.success(`Statement emailed to ${body.to}`)
    } finally {
      setBusy(false)
    }
  }
  const any = p.actions.quoteHref || p.actions.logDealId || p.actions.statement || p.phone || p.email
  if (!any) return null
  return (
    <div className="flex flex-col gap-2" data-testid="builder-actions">
      <div className="flex flex-wrap gap-2">
        {p.actions.quoteHref ? <Button asChild><Link href={p.actions.quoteHref} data-testid="builder-new-quote">New quote</Link></Button> : null}
        {p.actions.statement ? <Button variant="secondary" loading={busy} onClick={() => void sendStatement()} data-testid="builder-statement">Send statement</Button> : null}
      </div>
      {/* Call / Text / Email, and Log a call on the builder's main deal (no deal = the buttons just open the apps). */}
      <ContactActions dealId={p.actions.logDealId} phone={p.phone} email={p.email} surface="overview" showLog={!!p.actions.logDealId} />
    </div>
  )
}
