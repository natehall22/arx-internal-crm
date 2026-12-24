import { ALERTS, HUE_CLASS, STATUSES, STATUS_KEYS, alertClass, categoryColor, seriesColor, statusClass, statusColor, type AlertLevel } from '@/lib/color-code'
import { TradeChip } from '@/components/ui/trade-chip'
import { DEFAULT_ORG_TRADES } from '@/lib/org-trades'
import { DEFAULT_CATEGORIES } from '@/lib/categories'

/** The color coding on one screen (dev harness `color-legend`): what each color means, straight from lib/color-code.ts. */
export function ColorLegend() {
  const pill = 'inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-ui-sm font-semibold'
  const box = 'rounded-ui border border-surface-line bg-white p-4'
  const h = 'mb-3 text-ui-lg font-semibold text-ink'
  return (
    <main className="min-h-screen space-y-4 bg-surface-subtle p-4">
      <h1 className="text-ui-xl font-bold text-ink">Color coding</h1>
      <section className={box}>
        <h2 className={h}>Status</h2>
        <div className="flex flex-wrap gap-2">
          {STATUS_KEYS.map((k) => (
            <span key={k} className={`${pill} ${statusClass(k).pill}`}><span aria-hidden="true">{STATUSES[k].mark}</span>{STATUSES[k].label}</span>
          ))}
        </div>
      </section>
      <section className={box}>
        <h2 className={h}>Alerts</h2>
        <div className="flex flex-wrap gap-2">
          {(Object.keys(ALERTS) as AlertLevel[]).map((a) => (
            <span key={a} className={`${pill} ${alertClass(a).pill}`}>{a.charAt(0).toUpperCase() + a.slice(1)}</span>
          ))}
        </div>
      </section>
      {([['Trades', 'trade', DEFAULT_ORG_TRADES], ['Types of work', 'category', DEFAULT_CATEGORIES]] as const).map(([title, kind, list]) => (
        <section key={kind} className={box}>
          <h2 className={h}>{title}</h2>
          <div className="flex flex-wrap gap-2">
            {list.map((item) => (
              <TradeChip key={item.slug} kind={kind} slug={item.slug} list={list}>{item.label}</TradeChip>
            ))}
          </div>
          {kind === 'trade' ? (
            <div className="mt-3 rounded-ui border border-l-4 border-surface-line bg-white p-3 text-ui-sm font-semibold text-ink" style={{ borderLeftColor: categoryColor(kind, list[0].slug, list).solid }}>
              Calendar card: {list[0].label}
            </div>
          ) : null}
        </section>
      ))}
      <section className={box}>
        <h2 className={h}>Board columns and chart series</h2>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
          {(['sold', 'scheduled', 'in_progress', 'done', 'paid'] as const).map((k) => (
            <div key={k} className={`rounded-ui border p-3 text-ui-sm font-semibold ${HUE_CLASS[STATUSES[k].hue].pill}`}>
              <span aria-hidden="true" className="mb-2 block h-1.5 rounded-full" style={{ background: statusColor(k) }} />
              {STATUSES[k].label}
            </div>
          ))}
        </div>
        <ul className="mt-4 space-y-2">
          {['Series 1', 'Series 2', 'Series 3', 'Series 4', 'Series 5'].map((label, i) => (
            <li key={label} className="flex items-center gap-3 text-ui-sm text-ink">
              <span className="w-16">{label}</span>
              <span className="h-3 rounded-full" style={{ width: `${70 - i * 11}%`, background: seriesColor(i) }} />
            </li>
          ))}
        </ul>
      </section>
    </main>
  )
}
