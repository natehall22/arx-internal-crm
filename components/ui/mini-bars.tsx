import { cn } from '@/lib/cn'

export type MiniBar = { key: string; label: string; count: number; /** Said to a screen reader and on hover. */ title: string; color: string; selected?: boolean }

/** A small column graph you can tap: each bar's count above it, its name below. A bar with nothing in it is not a button. */
export function MiniBars({ label, bars, onPick, className }: { label: string; bars: MiniBar[]; onPick: (key: string) => void; className?: string }) {
  const max = Math.max(1, ...bars.map((b) => b.count))
  return (
    <div role="group" aria-label={label} className={cn('flex min-w-0 items-stretch gap-1', className)}>
      {bars.map((b) => {
        const body = (
          <>
            {/* One baseline for every column: the count sits on its bar, in a 40px plot. */}
            <span className="flex h-14 w-full flex-col items-center justify-end">
              <span className="text-ui-sm font-semibold leading-4 tabular-nums">{b.count}</span>
              <span aria-hidden="true" className={cn('w-full max-w-7 rounded-t-[4px] transition-[height] motion-reduce:transition-none', b.count ? b.color : 'bg-surface-line')} style={{ height: b.count ? Math.max(6, Math.round((b.count / max) * 40)) : 2 }} />
            </span>
            <span className="whitespace-nowrap text-sm leading-5 lg:max-[1399px]:text-xs lg:max-[1399px]:leading-5">{b.label}</span>
          </>
        )
        const cls = cn('flex flex-auto flex-col items-center justify-end rounded-ui px-0.5 py-0.5 text-ink', b.selected && 'bg-accent-soft font-semibold outline outline-2 outline-accent')
        return b.count ? (
          <button key={b.key} type="button" title={b.title} aria-label={b.title} aria-pressed={b.selected === true} onClick={() => onPick(b.key)} className={cn(cls, !b.selected && 'hover:bg-inset', 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent')}>{body}</button>
        ) : (
          <div key={b.key} title={b.title} className={cls}>{body}</div>
        )
      })}
    </div>
  )
}
