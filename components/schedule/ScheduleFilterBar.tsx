'use client'

import { SlidersHorizontal } from 'lucide-react'
import { hueColor, statusColor } from '@/lib/color-code'
import * as React from 'react'

import { Button } from '@/components/ui/button'
import { apiViewStore, type TableView } from '@/components/ui/data-table'
import { Input, Select } from '@/components/ui/field'
import { toast } from '@/components/ui/toast'
import { useOrgProfile } from '@/hooks/useOrgFeatures'
import {
  EMPTY_FILTERS,
  LAST_FILTER_VIEW,
  filtersToViewState,
  isFiltering,
  viewStateToFilters,
  type FilterOption,
  type ScheduleFilters,
  type WorkStatus,
  type WorkType,
  WORK_STATUS_KEY,
  WORK_STATUS_LABELS,
} from '@/lib/schedule-filters'

export type FilterBarOptions = { crews: FilterOption[]; techs: FilterOption[]; customers: FilterOption[]; developments: FilterOption[] }
/** An active filter, shown as a chip that removes it. */
export type FilterChip = { key: string; label: string; remove: () => void }

/** Type chip words follow the company profile (lawn: "Service" / "Projects & crews"; roofing: "Visits" / "Jobs & crews"). */
const typeLabels = (terms: { visits: string; jobs: string }): Record<WorkType, string> => ({ visit: terms.visits, job: `${terms.jobs} & crews`, appointment: 'Appointments', task: 'Tasks' })

const chipClass = (on: boolean) =>
  `look-chip ${on ? 'look-chip-on ' : ''}inline-flex min-h-tap items-center gap-2 rounded-full border px-3 text-ui-sm font-semibold ${on ? 'border-brand-700 bg-brand-700 text-white' : 'border-surface-line bg-surface text-ink hover:bg-surface-subtle'}`

/**
 * THE filters of every schedule screen (Week, Visits, All work): one "Filters" button in the Schedule toolbar with the count of
 * active filters, each active one as a removable chip, and behind the button the search, crew / tech / customer / development
 * pickers, trade / status / type chips and saved views. With `viewsKey` it remembers each person's last filter and offers named
 * saved views — both stored in `table_views` (/api/table-views), the same store the DataTable lists use. The rule that applies
 * it is `filterWork` (lib/schedule-filters.ts). Draws as `contents`: the button sits in the toolbar's row, the chips and the
 * panel wrap onto their own lines under it.
 */
const STATUS_MARK: Record<WorkStatus, string> = { needs_scheduling: '?', scheduled: '✓', rolled: '↻', done: '✓', ready_to_bill: '$' }

export default function ScheduleFilterBar({
  value,
  onChange,
  options,
  trades,
  typeChips = false,
  taskChip = false,
  statusChoices,
  assigneePicker = false,
  show = {},
  viewsKey,
  ignoreRemembered = false,
  defaultFilters,
  searchPlaceholder = 'Search customer, address, job, crew',
  total,
  shown,
  extra,
}: {
  value: ScheduleFilters
  onChange: (f: ScheduleFilters) => void
  options: FilterBarOptions
  /** Trade chips with the trade's color. */
  /** Inactive trades are listed only while one of them is selected (a saved view must not lose its chip). */
  trades?: Array<{ slug: string; label: string; color: string; active?: boolean }>
  typeChips?: boolean
  /** With `typeChips`: also a "Tasks" chip (the screen carries reminders). */
  taskChip?: boolean
  /** Status chips (multi-select, colored dot) for exactly these statuses; omit for none. Each screen lists only what its rows can carry. */
  statusChoices?: WorkStatus[]
  /** One searchable multi-select over crews AND staff in place of the two dropdowns. */
  assigneePicker?: boolean
  show?: { crew?: boolean; tech?: boolean; customer?: boolean }
  viewsKey?: string
  /** A ticker tile opened the screen on its own list: do not restore the remembered filter (it would hide that tile's rows); the cleared state is remembered instead. */
  ignoreRemembered?: boolean
  /** Used when the person has no remembered filter yet (e.g. a crew lead's own crew). */
  defaultFilters?: ScheduleFilters
  searchPlaceholder?: string
  /** Rows before / after the filter: drives the "Filtered — N hidden" banner. */
  total?: number
  shown?: number
  /** A picker the screen filters by itself (Visits: the crew the server reads), with its chip. */
  extra?: { field: React.ReactNode; chips: FilterChip[] }
}) {
  const orgTerms = useOrgProfile().terms
  const typeLabelMap = typeLabels(orgTerms)
  const [panel, setPanel] = React.useState(false)
  const panelId = React.useId()
  const store = React.useMemo(() => (viewsKey ? apiViewStore(viewsKey) : null), [viewsKey])
  const [views, setViews] = React.useState<TableView[]>([])
  const [activeView, setActiveView] = React.useState('')
  const [naming, setNaming] = React.useState(false)
  const [viewName, setViewName] = React.useState('')
  const hydrated = React.useRef(false)
  const lastSaved = React.useRef('')
  const valueRef = React.useRef(value)
  valueRef.current = value
  const changeRef = React.useRef(onChange)
  changeRef.current = onChange
  const defaultsRef = React.useRef(defaultFilters)
  defaultsRef.current = defaultFilters

  // Load the person's views once: apply their remembered filter, else the default.
  React.useEffect(() => {
    let alive = true
    const finish = (list: TableView[]) => {
      if (!alive) return
      const last = ignoreRemembered ? undefined : list.find((v) => v.name === LAST_FILTER_VIEW)
      const start = last ? viewStateToFilters(last.state) : (defaultsRef.current ?? null)
      if (start) {
        lastSaved.current = JSON.stringify(filtersToViewState(start))
        changeRef.current(start)
      } else if (ignoreRemembered) {
        // Opened by a tile: leave the remembered filter alone until the person changes a filter themselves.
        lastSaved.current = JSON.stringify(filtersToViewState(valueRef.current))
      }
      setViews(list.filter((v) => !v.name.startsWith('__')))
      hydrated.current = true
    }
    if (!store) {
      hydrated.current = true
      return
    }
    store.list().then(finish).catch(() => finish([]))
    return () => {
      alive = false
    }
  }, [store])

  // Remember the last filter (quietly, a moment after the person stops changing it).
  React.useEffect(() => {
    if (!store || !hydrated.current) return
    const state = filtersToViewState(value)
    const key = JSON.stringify(state)
    if (key === lastSaved.current) return
    const t = setTimeout(() => {
      lastSaved.current = key
      store.save(LAST_FILTER_VIEW, state).catch(() => undefined)
    }, 700)
    return () => clearTimeout(t)
  }, [store, value])

  const set = (patch: Partial<ScheduleFilters>) => {
    setActiveView('')
    onChange({ ...value, ...patch })
  }
  const toggle = <K extends 'trades' | 'types' | 'statuses'>(key: K, v: ScheduleFilters[K][number]) => {
    const cur = value[key] as string[]
    set({ [key]: cur.includes(v as string) ? cur.filter((x) => x !== v) : [...cur, v as string] } as Partial<ScheduleFilters>)
  }
  const select = (key: 'crew' | 'tech' | 'customer' | 'development', label: string, opts: FilterOption[], extra?: FilterOption) => {
    // The selected value is always an option, even when nothing in this range / list carries it (else the box would read "All").
    const picked = value[key]
    const missing = picked && !extra && !opts.some((o) => o.value === picked) ? { value: picked, label: 'Selected (nothing here)' } : null
    return (
    <Select key={key} value={picked} onChange={(e) => set({ [key]: e.target.value } as Partial<ScheduleFilters>)} aria-label={label} className="w-full sm:w-auto">
      <option value="">{`All ${label.toLowerCase()}`}</option>
      {extra ? <option value={extra.value}>{extra.label}</option> : null}
      {missing ? <option value={missing.value}>{missing.label}</option> : null}
      {opts.map((o) => (
        <option key={o.value} value={o.value}>
          {o.label}
        </option>
      ))}
    </Select>
    )
  }

  const tradeChips = [
    ...(trades ?? []).filter((t) => t.active !== false || value.trades.includes(t.slug)),
    ...value.trades.filter((s) => !(trades ?? []).some((t) => t.slug === s)).map((s) => ({ slug: s, label: s, color: hueColor('gray') })),
  ]
  const multiCrew = value.crew.includes(',')
  const hidden = typeof total === 'number' && typeof shown === 'number' ? Math.max(0, total - shown) : null
  const saveView = async () => {
    if (!store || !viewName.trim()) return
    try {
      const v = await store.save(viewName.trim(), filtersToViewState(value))
      setViews((prev) => [...prev.filter((x) => x.id !== v.id), v])
      setActiveView(v.id)
      setNaming(false)
      setViewName('')
    } catch {
      toast.error('Could not save the view')
    }
  }
  const removeView = async () => {
    if (!store || !activeView) return
    try {
      await store.remove(activeView)
      setViews((prev) => prev.filter((x) => x.id !== activeView))
      setActiveView('')
    } catch {
      toast.error('Could not delete the view')
    }
  }

  const labelIn = (opts: FilterOption[], v: string) => opts.find((o) => o.value === v)?.label ?? 'Selected (nothing here)'
  const ids = (s: string) => s.split(',').filter(Boolean)
  const without = (s: string, id: string) => ids(s).filter((x) => x !== id).join(',')
  // Every filter that is on, whichever control set it (a saved view can set one this screen has no control for).
  const active: FilterChip[] = [
    ...(extra?.chips ?? []),
    ...(value.q.trim() ? [{ key: 'q', label: `“${value.q.trim()}”`, remove: () => set({ q: '' }) }] : []),
    ...value.trades.map((slug) => ({ key: `trade:${slug}`, label: tradeChips.find((t) => t.slug === slug)?.label ?? slug, remove: () => toggle('trades', slug) })),
    ...value.statuses.map((st) => ({ key: `status:${st}`, label: WORK_STATUS_LABELS[st], remove: () => toggle('statuses', st) })),
    ...value.types.map((t) => ({ key: `type:${t}`, label: typeLabelMap[t], remove: () => toggle('types', t) })),
    // The single crew picker writes "My crews" as several ids at once; it comes off as one chip there.
    ...(!assigneePicker && multiCrew
      ? [{ key: 'crew', label: 'My crews', remove: () => set({ crew: '' }) }]
      : ids(value.crew).map((id) => ({ key: `crew:${id}`, label: labelIn(options.crews, id), remove: () => set({ crew: without(value.crew, id) }) }))),
    ...ids(value.tech).map((id) => ({ key: `tech:${id}`, label: labelIn(options.techs, id), remove: () => set({ tech: without(value.tech, id) }) })),
    ...(value.customer ? [{ key: 'customer', label: labelIn(options.customers, value.customer), remove: () => set({ customer: '' }) }] : []),
    ...(value.development ? [{ key: 'development', label: labelIn(options.developments, value.development), remove: () => set({ development: '' }) }] : []),
  ]

  const chipsBlock = (
    <>
      {tradeChips.length > 0 ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Section">
          {tradeChips.map((t) => {
            const on = value.trades.includes(t.slug)
            return (
              <button key={t.slug} type="button" aria-pressed={on} onClick={() => toggle('trades', t.slug)} className={chipClass(on)}>
                <span aria-hidden="true" className="h-3 w-3 rounded-full border border-white/70" style={{ backgroundColor: t.color }} />
                {t.label}
              </button>
            )
          })}
        </div>
      ) : null}
      {statusChoices && statusChoices.length > 0 ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Status">
          {statusChoices.map((st) => {
            const on = value.statuses.includes(st)
            return (
              <button key={st} type="button" aria-pressed={on} aria-label={`Status filter: ${WORK_STATUS_LABELS[st]}`} onClick={() => toggle('statuses', st)} className={chipClass(on)}>
                {/* A status is a mark, not a color dot (dots are the trades' colors, and Roofing and Scheduled were both blue). */}
                <span aria-hidden="true" className="w-3 text-center text-ui-sm font-bold" style={{ color: statusColor(WORK_STATUS_KEY[st], 'ink') }}>{STATUS_MARK[st]}</span>
                {WORK_STATUS_LABELS[st]}
              </button>
            )
          })}
        </div>
      ) : null}
      {typeChips ? (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Type of work">
          {(Object.keys(typeLabelMap) as WorkType[]).filter((t) => t !== 'task' || taskChip || value.types.includes('task')).map((t) => {
            const on = value.types.includes(t)
            return (
              <button key={t} type="button" aria-pressed={on} onClick={() => toggle('types', t)} className={chipClass(on)}>
                {typeLabelMap[t]}
              </button>
            )
          })}
        </div>
      ) : null}
    </>
  )
  const selectsBlock = (
    <>
        {assigneePicker && show.crew !== false ? <AssigneePicker value={value} options={options} onChange={set} /> : null}
        {!assigneePicker && show.crew !== false ? select('crew', 'Crews', options.crews, multiCrew ? { value: value.crew, label: 'My crews' } : undefined) : null}
        {!assigneePicker && show.tech !== false && options.techs.length > 0 ? select('tech', 'Techs', options.techs) : null}
        {show.customer !== false ? select('customer', 'Customers', options.customers) : null}
        {options.developments.length > 0 ? select('development', 'Developments', options.developments) : null}
    </>
  )
  const viewsBlock = (
    <>
        {store ? (
          <>
            <Select
              value={activeView}
              onChange={(e) => {
                const v = views.find((x) => x.id === e.target.value)
                setActiveView(e.target.value)
                onChange(v ? viewStateToFilters(v.state) : EMPTY_FILTERS)
              }}
              aria-label="Saved views"
              className="w-full sm:w-auto"
            >
              <option value="">Saved views</option>
              {views.map((v) => (
                <option key={v.id} value={v.id}>
                  {v.name}
                </option>
              ))}
            </Select>
            {naming ? (
              <span className="flex items-center gap-2">
                <input
                  value={viewName}
                  onChange={(e) => setViewName(e.target.value)}
                  placeholder="Name this view"
                  aria-label="View name"
                  maxLength={60}
                  className="min-h-tap rounded-ui border border-surface-line bg-surface px-3 text-base text-ink"
                />
                <Button size="sm" onClick={() => void saveView()} disabled={!viewName.trim()}>
                  Save
                </Button>
              </span>
            ) : (
              <Button variant="secondary" size="sm" onClick={() => setNaming(true)}>
                Save view
              </Button>
            )}
            {activeView ? (
              <Button variant="ghost" size="sm" onClick={() => void removeView()}>
                Delete view
              </Button>
            ) : null}
          </>
        ) : null}
    </>
  )

  return (
    <div className="contents" data-schedule-filters>
      <Button variant="secondary" data-secondary className="relative px-3" aria-expanded={panel} aria-controls={panelId} onClick={() => setPanel((o) => !o)}>
        {/* A computer under 1400px shows the icon (the word stays the button's name), so the toolbar keeps to one row. */}
        <SlidersHorizontal className="hidden h-5 w-5 sm:max-[1399px]:block" aria-hidden="true" />
        <span className="sm:max-[1399px]:sr-only">Filters</span>
        {active.length > 0 ? <span>({active.length})</span> : null}
      </Button>
      {active.length > 0 || isFiltering(value) ? (
        <div className="order-last flex w-full flex-wrap items-center gap-2" data-active-filters>
          {active.map((c) => (
            <button key={c.key} type="button" aria-label={`Remove filter ${c.label}`} onClick={c.remove} className="look-chip inline-flex min-h-tap max-w-full items-center gap-2 rounded-full border border-surface-line bg-surface px-3 text-ui-sm font-semibold text-ink hover:bg-surface-subtle">
              <span className="min-w-0 truncate">{c.label}</span>
              <span aria-hidden="true" className="text-ui-lg leading-none">×</span>
            </button>
          ))}
          {/* Says how much is hidden only when the filter really hides something. */}
          {isFiltering(value) && hidden !== 0 ? <span role="status" className="sched-num text-ui-sm font-semibold text-ink">{hidden === null ? 'Filtered' : `Filtered — ${hidden} hidden`}</span> : null}
          <Button variant="ghost" size="sm" className="underline" onClick={() => { extra?.chips.forEach((c) => c.remove()); set({ ...EMPTY_FILTERS }) }}>
            Clear filters
          </Button>
        </div>
      ) : null}
      {panel ? (
        <div id={panelId} role="group" aria-label="Filters" className="order-last flex w-full flex-col gap-3 rounded-ui border border-surface-line bg-surface p-3" onKeyDown={(e) => e.key === 'Escape' && !e.defaultPrevented && setPanel(false)}>
          <div className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-center">
            <div className="w-full sm:w-72">
              <Input type="search" aria-label="Search the schedule" placeholder={searchPlaceholder} value={value.q} onChange={(e) => set({ q: e.target.value })} onClear={() => set({ q: '' })} />
            </div>
            {extra?.field}
            {selectsBlock}
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">{chipsBlock}</div>
          <div className="flex flex-wrap items-center gap-2 border-t border-surface-line pt-3">
            {viewsBlock}
            <Button variant="secondary" size="sm" className="ml-auto" onClick={() => setPanel(false)}>Done</Button>
          </div>
        </div>
      ) : null}
    </div>
  )
}

/** Searchable multi-select over crews and staff: crews fill `crew`, staff fill `tech` (both already comma-joined id lists). */
export function AssigneePicker({ value, options, onChange }: { value: ScheduleFilters; options: FilterBarOptions; onChange: (patch: Partial<ScheduleFilters>) => void }) {
  const [open, setOpen] = React.useState(false)
  const [q, setQ] = React.useState('')
  const box = React.useRef<HTMLDivElement>(null)
  React.useEffect(() => {
    if (!open) return
    const away = (e: MouseEvent | TouchEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false)
    }
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false)
    document.addEventListener('mousedown', away)
    document.addEventListener('touchstart', away)
    document.addEventListener('keydown', esc)
    return () => {
      document.removeEventListener('mousedown', away)
      document.removeEventListener('touchstart', away)
      document.removeEventListener('keydown', esc)
    }
  }, [open])
  const crews = value.crew.split(',').filter(Boolean)
  const techs = value.tech.split(',').filter(Boolean)
  const count = crews.length + techs.length
  const match = (o: FilterOption) => !q.trim() || o.label.toLowerCase().includes(q.trim().toLowerCase())
  const flip = (key: 'crew' | 'tech', id: string) => {
    const cur = key === 'crew' ? crews : techs
    onChange({ [key]: (cur.includes(id) ? cur.filter((x) => x !== id) : [...cur, id]).join(',') } as Partial<ScheduleFilters>)
  }
  if (options.crews.length + options.techs.length === 0 && count === 0) return null
  const group = (title: string, key: 'crew' | 'tech', list: FilterOption[], picked: string[]) => {
    // A saved id nothing on screen carries (crew removed, or just out of this date range) stays visible so it can be unticked.
    const stale = picked.filter((id) => !list.some((o) => o.value === id)).map((id) => ({ value: id, label: 'Unknown (removed)' }))
    const rows = [...stale, ...list].filter((o) => o.label === 'Unknown (removed)' || match(o))
    if (rows.length === 0) return null
    return (
      <fieldset key={key} className="flex flex-col">
        <legend className="py-1 text-ui-sm font-bold text-ink">{title}</legend>
        {rows.map((o) => (
          <label key={o.value} className="flex min-h-tap items-center gap-2 text-ui-sm text-ink">
            <input type="checkbox" checked={picked.includes(o.value)} onChange={() => flip(key, o.value)} className="h-5 w-5" />
            {o.label}
          </label>
        ))}
      </fieldset>
    )
  }
  return (
    <div ref={box} className="relative w-full sm:w-auto">
      <button type="button" aria-expanded={open} aria-haspopup="true" onClick={() => setOpen((o) => !o)} className={chipClass(count > 0)}>
        {count > 0 ? `Assignee (${count})` : 'Assignee'}
      </button>
      {open ? (
        <div role="group" aria-label="Assignee" className="z-20 mt-1 flex max-h-[60dvh] w-full flex-col gap-1 overflow-y-auto rounded-ui border border-surface-line bg-surface p-2 shadow-lg sm:absolute sm:w-72">
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search people and crews" aria-label="Search assignees" className="min-h-tap rounded-ui border border-surface-line bg-surface px-3 text-base text-ink" />
          {group('Crews', 'crew', options.crews, crews)}
          {group('Staff', 'tech', options.techs, techs)}
          <button type="button" onClick={() => setOpen(false)} className="min-h-tap self-end text-ui-sm font-bold text-brand-800 underline">
            Done
          </button>
        </div>
      ) : null}
    </div>
  )
}
