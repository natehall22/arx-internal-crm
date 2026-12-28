'use client'

import * as React from 'react'
import { Search, SlidersHorizontal } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { Input } from '@/components/ui/field'
import { cn } from '@/lib/cn'

/**
 * On a phone, everything but the search box goes behind one "Filters" button beside it, in a bottom sheet (UI spec 10).
 * The controls are the SAME elements at every width (never two copies): from 640px up they sit in the row as usual.
 */
export type FilterCollapse = { /** Filters that are on. */ count: number; /** The sheet's done button, e.g. "Show 12 jobs". */ done: string; onClear: () => void; /** false = the page draws its own way out beside the filters (computer). */ inline?: boolean; /** One "Filters" button at every width, the controls in a dialog (a sheet on a phone): the report pages. */ always?: boolean; /** Always mode: the dialog closed (apply what was chosen). */ onDone?: () => void }

const triggerClass = 'inline-flex min-h-tap shrink-0 items-center gap-2 rounded-ui border border-[var(--ui-line-strong,#cfccc4)] bg-surface px-3 text-ui-sm font-semibold text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent'

/** Search box + filter controls, on the page with no box. Wraps on a phone unless `collapse` puts the controls in a sheet. */
export function FilterBar({ search, onSearch, searchPlaceholder = 'Search', searchId, children, className, searchClassName, collapse, actions }: { /** The page's own buttons (export, bill): never behind "Filters". */ actions?: React.ReactNode; search?: string; /** Left out = no search box. */ onSearch?: (v: string) => void; searchPlaceholder?: string; searchId?: string; children?: React.ReactNode; className?: string; searchClassName?: string; collapse?: FilterCollapse }) {
  const [open, setOpen] = React.useState(false)
  const trigger = React.useRef<HTMLButtonElement>(null)
  const sheet = React.useRef<HTMLDivElement>(null)
  const close = React.useCallback(() => {
    setOpen(false)
    trigger.current?.focus()
  }, [])
  React.useEffect(() => {
    if (!open) return
    sheet.current?.focus()
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('keydown', onKey)
    return () => document.removeEventListener('keydown', onKey)
  }, [open, close])
  if (collapse?.always) {
    const shut = () => { setOpen(false); collapse.onDone?.() }
    return (
      <>
        <button type="button" aria-expanded={open} onClick={() => setOpen(true)} className={triggerClass}>
          <SlidersHorizontal aria-hidden="true" className="h-[18px] w-[18px] max-[399px]:hidden" strokeWidth={1.75} />
          Filters{collapse.count > 0 ? ` (${collapse.count})` : ''}
        </button>
        <Dialog open={open} onOpenChange={(o) => (o ? setOpen(true) : shut())}>
          <DialogContent title="Filters">
            {children}
            <DialogFooter>
              {collapse.count > 0 ? <Button variant="secondary" onClick={() => { setOpen(false); collapse.onClear() }}>Clear filters</Button> : null}
              <Button onClick={shut}>{collapse.done}</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </>
    )
  }
  return (
    <div className={cn('flex flex-wrap items-center gap-2', className)} role="search">
      {onSearch ? (
        <div className={cn(collapse ? 'min-w-[10rem] flex-1 sm:w-full sm:max-w-xs sm:flex-none' : 'w-full sm:max-w-xs', searchClassName)}>
          <Input id={searchId} name={searchId} type="search" value={search ?? ''} onChange={(e) => onSearch(e.target.value)} placeholder={searchPlaceholder} aria-label={searchPlaceholder} onClear={() => onSearch('')} icon={<Search className="h-[18px] w-[18px]" strokeWidth={1.75} />} />
        </div>
      ) : null}
      {collapse ? (
        <>
          <button ref={trigger} type="button" aria-expanded={open} onClick={() => setOpen(true)} className={cn(triggerClass, 'sm:hidden')}>
            <SlidersHorizontal aria-hidden="true" className="h-[18px] w-[18px]" strokeWidth={1.75} />
            Filters{collapse.count > 0 ? ` (${collapse.count})` : ''}
          </button>
          {open ? <div aria-hidden="true" onClick={close} className="fixed inset-0 z-[60] bg-black/50 sm:hidden" /> : null}
          <div
            ref={sheet}
            tabIndex={-1}
            role={open ? 'dialog' : undefined}
            aria-modal={open ? true : undefined}
            aria-label={open ? 'Filters' : undefined}
            data-sheet-open={open ? '' : undefined}
            className={cn('sm:contents', open ? 'fixed inset-x-0 bottom-0 z-[61] flex max-h-[85dvh] flex-col gap-3 overflow-y-auto rounded-t-2xl bg-surface p-5 pb-[calc(1.25rem+env(safe-area-inset-bottom))] text-ink shadow-xl' : 'hidden')}
          >
            <p className="text-ui-lg font-semibold sm:hidden">Filters</p>
            {children}
            <div className="flex gap-2 sm:hidden">
              {collapse.count > 0 ? <Button variant="secondary" onClick={collapse.onClear}>Clear</Button> : null}
              <Button className="flex-1" onClick={close}>{collapse.done}</Button>
            </div>
          </div>
          {collapse.count > 0 && collapse.inline !== false ? <Button variant="ghost" className="hidden sm:inline-flex" onClick={collapse.onClear}>Clear</Button> : null}
        </>
      ) : children}
      {actions}
    </div>
  )
}

/** A quick on/off filter. On = a soft accent wash, never a solid fill (solid means "press me to do something"). */
export function Chip({ on, className, ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { on: boolean }) {
  return (
    <button
      type="button"
      aria-pressed={on}
      className={cn(
        'min-h-tap rounded-ui border px-4 text-ui-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent',
        on ? 'border-accent bg-accent-soft font-semibold text-accent' : 'border-[var(--ui-line-strong,#cfccc4)] bg-surface font-medium text-ink hover:bg-inset',
        className
      )}
      {...props}
    />
  )
}
