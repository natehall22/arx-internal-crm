import Link from 'next/link'

import { Button } from '@/components/ui/button'

const HOME = {
  title: 'Nothing to report yet — let’s get you started',
  intro: 'Your numbers show up here as soon as there is work to count. The quickest way to get there:',
  steps: ['Finish setup (logo, price book, your first customer).', 'Add a customer and a quote or a plan.', 'Schedule the first visit or job.'],
  action: { href: '/today', label: 'Finish setup' },
}

/**
 * What a brand-new company sees instead of rows of zeros or an empty box: what this page holds, the steps that fill it, the one
 * button that starts, and (when given) quiet tips beside it. Defaults are the home screens' words.
 */
export function EmptyStart({ title = HOME.title, intro = HOME.intro, steps = HOME.steps, action = HOME.action, tips }: {
  title?: string
  intro?: string
  steps?: string[]
  action?: { href: string; label: string } | null
  tips?: Array<{ title: string; body: string }>
}) {
  const card = (
    <div className="look-card rounded-card border border-surface-line bg-surface text-ink shadow-card p-5 sm:p-6" data-empty-start>
      <h2 className="text-lg font-semibold text-ink">{title}</h2>
      <p className="text-ink mt-1">{intro}</p>
      <ol className="list-decimal pl-5 mt-3 space-y-1 text-ink">
        {steps.map((s) => <li key={s}>{s}</li>)}
      </ol>
      {action ? <Button asChild className="mt-4"><Link href={action.href}>{action.label}</Link></Button> : null}
    </div>
  )
  if (!tips?.length) return card
  return (
    <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      {card}
      <ul className="grid gap-3">
        {tips.map((t) => (
          <li key={t.title} className="rounded-card border border-surface-line bg-surface p-4 text-ink">
            <p className="text-ui-base font-semibold">{t.title}</p>
            <p className="mt-1 text-ui-sm">{t.body}</p>
          </li>
        ))}
      </ul>
    </div>
  )
}
