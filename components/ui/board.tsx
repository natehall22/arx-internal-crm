import * as React from 'react'
import { ChevronDown } from 'lucide-react'

import { cn } from '@/lib/cn'

/**
 * THE board pattern (computer): one column per stage across the full width, each headed by its color bar, name, count and total.
 * A stage with nothing in it is a slim rail so the others get the room; a folded column (Done) is a rail until tapped. On a phone
 * the same DOM stacks as titled sections and empty stages are left out. Sideways scroll only when the columns cannot fit.
 */
export type BoardColumn = {
  key: string
  /** Element id, so a link can land on the column. */
  id: string
  label: string
  /** Background class of the stage color (lib/color-code.ts). */
  color: string
  count: number
  /** Already formatted, or null to leave the line out (no money access). */
  total?: string | null
  /** A column that folds away (Done). `note` = one line shown when it is open. */
  fold?: { open: boolean; onToggle: (open: boolean) => void; note?: string }
  children: React.ReactNode
}

const RAIL = '3.25rem'
/** A column never gets wider than a card reads well. */
const WIDE = 'minmax(11.5rem, 23.75rem)'

const Count = ({ n }: { n: number }) => <span data-testid="group-count" className="text-ui-sm font-semibold tabular-nums">{n}</span>
const railText = 'lg:[writing-mode:vertical-rl]'
const railBox = 'lg:h-full lg:min-h-64 lg:flex-col lg:justify-start lg:gap-3 lg:rounded-card lg:border lg:border-surface-line lg:bg-surface lg:py-3 lg:shadow-card'

function Head({ column, rail }: { column: BoardColumn; rail: boolean }) {
  return (
    <>
      <span aria-hidden="true" className={cn('h-5 w-1.5 shrink-0 rounded-full', column.color, !rail && 'lg:absolute lg:inset-x-0 lg:top-0 lg:h-1 lg:w-auto', rail && 'lg:h-1.5 lg:w-6')} />
      <span className={cn('min-w-0', rail && railText)}>{column.label}</span>
      <Count n={column.count} />
      {column.total && !rail ? <span data-testid="column-total" className="ml-auto text-ui-sm font-medium tabular-nums">{column.total}</span> : null}
      {column.fold ? <ChevronDown aria-hidden="true" className={cn('h-5 w-5 shrink-0', column.fold.open ? '' : '-rotate-90', !rail && 'ml-auto lg:absolute lg:right-0 lg:top-3', rail && 'lg:order-first')} strokeWidth={1.75} /> : null}
    </>
  )
}

const headClass = 'relative flex min-h-tap flex-wrap items-center gap-x-2 text-ui-lg font-semibold text-ink lg:min-h-9 lg:text-ui-base'

export function BoardColumns({ columns, className }: { columns: BoardColumn[]; className?: string }) {
  const isRail = (c: BoardColumn) => (c.fold ? !c.fold.open : c.count === 0)
  const template = columns.map((c) => (isRail(c) ? RAIL : WIDE)).join(' ')
  return (
    <div data-testid="board" style={{ '--board-cols': template } as React.CSSProperties} className={cn('flex flex-col gap-6 lg:grid lg:items-start lg:gap-3 lg:overflow-x-auto lg:pb-2 lg:[grid-template-columns:var(--board-cols)] xl:overflow-visible', className)}>
      {columns.map((c) => {
        const rail = isRail(c)
        if (c.fold) {
          return (
            <details key={c.key} id={c.id} data-group={c.key} open={c.fold.open} onToggle={(e) => c.fold!.onToggle((e.currentTarget as HTMLDetailsElement).open)} className={cn('min-w-0 scroll-mt-24', rail && 'lg:self-stretch')}>
              <summary className={cn(headClass, 'cursor-pointer select-none list-none [&::-webkit-details-marker]:hidden', rail ? railBox : 'lg:pt-1.5')}>
                <Head column={c} rail={rail} />
              </summary>
              {c.fold.note ? <p className="mb-2 text-ui-sm text-ink">{c.fold.note}</p> : null}
              <div className="ui-settle">{c.children}</div>
            </details>
          )
        }
        return (
          <section key={c.key} id={c.id} data-group={c.key} aria-labelledby={`${c.id}-h`} className={cn('min-w-0 scroll-mt-24', rail && 'hidden lg:block lg:self-stretch')}>
            <h2 id={`${c.id}-h`} className={cn(headClass, 'mb-2', !rail && 'max-lg:mb-0 max-lg:min-h-8', rail ? railBox : 'lg:pt-1.5 xl:sticky xl:top-[3.6rem] xl:z-10 xl:bg-[var(--theme-page,#f6f5f2)] xl:pb-1')}>
              <Head column={c} rail={rail} />
            </h2>
            {rail ? null : c.children}
          </section>
        )
      })}
    </div>
  )
}
