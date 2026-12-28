import { Cloud, CloudRain, Sun } from 'lucide-react'

import type { UpdatePictureSpec } from '@/lib/product-updates'

/**
 * The small drawing on an update card: HTML in the app's own colors with made-up sample data, so it stays sharp and never shows a
 * real record. Decorative (hidden from screen readers).
 */
const BLOCKS = ['bg-accent-soft', 'bg-blue-100', 'bg-green-100']
const SKY = { sun: Sun, cloud: Cloud, rain: CloudRain }
const GOLD = 'bg-[var(--theme-accent,#a8925a)]'
const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri']

function Body({ p }: { p: UpdatePictureSpec }) {
  switch (p.art) {
    case 'chart':
      return (
        <div className="grid grid-cols-3 gap-3 px-3 pb-3 pt-2">
          {p.bars.map((b, i) => (
            <div key={b.label} className="flex min-w-0 flex-col items-center gap-1">
              <div className="flex h-28 w-full flex-col items-center justify-end gap-1 border-b border-surface-line">
                <span className="font-bold tabular-nums">{b.value}</span>
                <span className={`w-full max-w-16 rounded-t-ui ${i === 0 ? GOLD : 'bg-gray-500'}`} style={{ height: `${b.size * 0.75}%` }} /> {/* ui-ok: a drawn bar */}
              </div>
              <span className="max-w-full truncate">{b.label}</span>
            </div>
          ))}
        </div>
      )
    case 'schedule':
      return (
        <div>
          <div className="grid grid-cols-[3.5rem_repeat(5,minmax(0,1fr))] border-b border-surface-line py-1 text-center font-semibold">
            <span />
            {DAYS.map((d) => <span key={d}>{d}</span>)}
          </div>
          {p.jobs.map((j, i) => (
            <div key={j.crew} className="grid grid-cols-[3.5rem_repeat(5,minmax(0,1fr))] items-center border-b border-surface-line py-1.5 last:border-b-0">
              <span className="truncate pl-2">{j.crew}</span>
              <span className={`truncate rounded-ui px-2 py-1 ${BLOCKS[i % BLOCKS.length]}`} style={{ gridColumn: `${j.from + 2} / span ${j.days}` }}>{j.label}</span>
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

export default function UpdatePicture({ picture }: { picture: UpdatePictureSpec }) {
  return (
    <div aria-hidden="true" data-testid="update-picture" className="min-w-0 select-none overflow-hidden rounded-ui border border-surface-line bg-surface text-sm text-ink">
      <div className="border-b border-surface-line bg-inset px-3 py-2 text-sm font-bold">{picture.title}</div>
      <Body p={picture} />
    </div>
  )
}
