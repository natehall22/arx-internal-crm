import { ChevronDown, ChevronLeft, ChevronRight, Cloud, CloudRain, Download, Sun } from 'lucide-react'

import type { UpdatePictureSpec } from '@/lib/product-updates'

/**
 * The small drawing on an update card: HTML in the app's own colors with made-up sample data, so it stays sharp and never shows a
 * real record. Decorative (hidden from screen readers).
 */
const BLOCKS = ['bg-accent-soft', 'bg-blue-100', 'bg-green-100']
const SKY = { sun: Sun, cloud: Cloud, rain: CloudRain }
const GOLD = 'bg-[var(--theme-accent,#a8925a)]'
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']
const WEEK = 'grid grid-cols-[3.75rem_repeat(5,minmax(0,1fr))]'

function Body({ p, large }: { p: UpdatePictureSpec; large: boolean }) {
  switch (p.art) {
    case 'chart':
      return (
        <div className="p-3">
          <div className="flex flex-wrap items-center gap-2">
            {p.filters.map((f) => (
              <span key={f} className="inline-flex items-center gap-1 rounded-ui border border-surface-line px-2 py-1">
                {f} <ChevronDown className="h-3.5 w-3.5" />
              </span>
            ))}
            {p.downloads ? (
              <span className="ml-auto flex gap-2">
                {p.downloads.map((d) => (
                  <span key={d} className="inline-flex items-center gap-1 rounded-ui bg-accent-soft px-2 py-1 font-semibold">
                    <Download className="h-3.5 w-3.5" /> {d}
                  </span>
                ))}
              </span>
            ) : null}
          </div>
          <div className="mt-3 grid grid-cols-3 gap-3">
            {p.bars.map((b, i) => (
              <div key={b.label} className="flex min-w-0 flex-col items-center gap-1">
                <div className={`flex w-full flex-col items-center justify-end gap-1 border-b-2 border-surface-line ${large ? 'h-36 lg:h-48' : 'h-24'}`}>
                  <span className="font-bold tabular-nums">{b.value}</span>
                  <span className={`w-full max-w-20 rounded-t-ui ${b.size === Math.max(...p.bars.map((x) => x.size)) ? GOLD : 'bg-gray-500'}`} style={{ height: `${b.size * 0.78}%` }} /> {/* ui-ok: a drawn bar */}
                </div>
                <span className="max-w-full truncate">{b.label}</span>
              </div>
            ))}
          </div>
        </div>
      )
    case 'schedule':
      return (
        <div>
          <div className="flex items-center justify-between gap-2 border-b border-surface-line px-3 py-2">
            <ChevronLeft className="h-4 w-4" />
            <span className="font-semibold">{p.range}</span>
            <ChevronRight className="h-4 w-4" />
          </div>
          <div className={`${WEEK} border-b border-surface-line text-center font-semibold`}>
            <span className="py-1.5 pl-2 text-left">Crew</span>
            {DAYS.map((d) => <span key={d} className="border-l border-surface-line py-1.5">{d}</span>)}
          </div>
          {p.jobs.map((j, i) => (
            <div key={j.crew} className={`${WEEK} border-b border-surface-line last:border-b-0`}>
              <span className="truncate py-2.5 pl-2" style={{ gridColumn: 1, gridRow: 1 }}>{j.crew}</span>
              {DAYS.map((d, n) => <span key={d} className="border-l border-surface-line" style={{ gridColumn: n + 2, gridRow: 1 }} />)}
              <span className={`z-10 mx-1 self-center truncate rounded-ui px-2 py-1 font-semibold ${BLOCKS[i % BLOCKS.length]}`} style={{ gridColumn: `${j.from + 2} / span ${j.days}`, gridRow: 1 }}>{j.label}</span>
            </div>
          ))}
        </div>
      )
    case 'list':
      return (
        <ul className="m-0 list-none px-3">
          {p.rows.map((r) => (
            <li key={r.label} className="flex items-center gap-2 border-b border-surface-line py-2 last:border-b-0">
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">{r.label}</span>
                <span className="block truncate">{r.note}</span>
              </span>
              {r.tag ? <span className="shrink-0 rounded-ui bg-accent-soft px-2 py-1 font-semibold">{r.tag}</span> : null}
            </li>
          ))}
        </ul>
      )
    case 'quote':
      return (
        <div className="px-3 pb-3">
          {p.lines.map((l) => (
            <div key={l.label} className="flex justify-between gap-2 border-b border-surface-line py-2">
              <span className="truncate">{l.label}</span>
              <span className="tabular-nums">{l.amount}</span>
            </div>
          ))}
          <div className="mt-2 flex justify-between gap-2 rounded-ui bg-accent-soft px-2 py-2 font-bold">
            <span>Total</span>
            <span className="tabular-nums">{p.total}</span>
          </div>
        </div>
      )
    case 'week':
      return (
        <div className="grid grid-cols-4 gap-2 p-3">
          {p.days.map((d) => {
            const Icon = SKY[d.sky]
            return (
              <div key={d.day} className={`flex flex-col items-center gap-1 rounded-ui border border-surface-line py-3 ${d.sky === 'rain' ? 'bg-blue-100' : ''}`}>
                <span className="font-semibold">{d.day}</span>
                <Icon className="h-6 w-6" />
                <span>{d.note}</span>
              </div>
            )
          })}
        </div>
      )
  }
}

export default function UpdatePicture({ picture, large = false }: { picture: UpdatePictureSpec; large?: boolean }) {
  return (
    <div aria-hidden="true" data-testid="update-picture" className="min-w-0 select-none overflow-hidden rounded-ui border border-surface-line bg-surface text-sm text-ink">
      <div className="border-b border-surface-line bg-inset px-3 py-2 text-sm font-bold">{picture.title}</div>
      <Body p={picture} large={large} />
    </div>
  )
}
