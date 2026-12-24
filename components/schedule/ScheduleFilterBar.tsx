'use client'

import { hueColor, statusColor } from '@/lib/color-code'
import * as React from 'react'

import { Button } from '@/components/ui/button'
import { apiViewStore, type TableView } from '@/components/ui/data-table'
import { Select } from '@/components/ui/field'
import { FilterBar } from '@/components/ui/filter-bar'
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

/** Type chip words follow the company profile (lawn: "Service" / "Projects & crews"; roofing: "Visits" / "Jobs & crews"). */
const typeLabels = (terms: { visits: string; jobs: string }): Record<WorkType, string> => ({ visit: terms.visits, job: `${terms.jobs} & crews`, appointment: 'Appointments', task: 'Tasks' })

const chipClass = (on: boolean) =>
  `look-chip ${on ? 'look-chip-on ' : ''}inline-flex min-h-tap items-center gap-2 rounded-full border px-3 text-ui-sm font-semibold ${on ? 'border-brand-700 bg-brand-700 text-white' : 'border-surface-line bg-surface text-ink hover:bg-surface-subtle'}`

/**
 * THE filter bar for every schedule screen (Board, Visits, All work): text search + crew / tech / customer / development
 * dropdowns, plus trade chips (multi-select) and type chips when the screen has them. With `viewsKey` it remembers each
 * person's last filter and offers named saved views — both stored in `table_views` (/api/table-views), the same store the
 * DataTable lists use. The rule that applies it is `filterWork` (lib/schedule-filters.ts).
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
  compact = false,
  oneRow = false,
  inline,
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
  /** One search row (search + `inline` + a Filters button); trade / status / type chips, the other dropdowns and saved views sit behind Filters. */
  compact?: boolean
  /** Controls that share the search row in compact mode (e.g. a Crew picker). */
  inline?: React.ReactNode
  /** The Week board: every chip on ONE row, then search + crew + saved views on one row; customer / development behind "More filters". */
  oneRow?: boolean
}) {
  const orgTerms = useOrgProfile().terms
  const typeLabelMap = typeLabels(orgTerms)
  const [panel, setPanel] = React.useState(false)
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
  const activeCount = value.trades.length + value.statuses.length + value.types.length + (value.customer ? 1 : 0) + (value.development ? 1 : 0) + (show.crew !== false && value.crew ? 1 : 0) + (show.tech !== false && value.tech ? 1 : 0)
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
    <div className="flex flex-col gap-2" data-schedule-filters>
      {/* Says so only when the filter really hides something; the chips and "Clear filters" show that one is on. */}
      {isFiltering(value) && hidden !== 0 ? (
        <div role="status" className="flex flex-wrap items-center gap-3 rounded-ui border border-surface-line bg-surface px-3 text-ui-sm font-semibold text-ink">
          <span>{hidden === null ? 'Filtered' : `Filtered — ${hidden} hidden`}</span>
          <button type="button" onClick={() => set({ ...EMPTY_FILTERS })} className="min-h-tap font-bold underline">
            Clear
          </button>
        </div>
      ) : null}
      {compact ? null : oneRow ? <div className="flex flex-wrap items-center gap-x-4 gap-y-2">{chipsBlock}</div> : chipsBlock}
      {compact ? (
        <>
          <FilterBar search={value.q} onSearch={(q) => set({ q })} searchPlaceholder={searchPlaceholder}>
            {inline}
            <Button variant="secondary" size="sm" aria-expanded={panel} onClick={() => setPanel((o) => !o)}>
              {activeCount > 0 ? `Filters (${activeCount})` : 'Filters'}
            </Button>
            {isFiltering(value) ? (
              <Button variant="ghost" size="sm" onClick={() => set({ ...EMPTY_FILTERS })}>
                Clear filters
              </Button>
            ) : null}
          </FilterBar>
          {panel ? (
            <div className="flex flex-col gap-3 rounded-ui border border-surface-line bg-surface p-3">
              {chipsBlock}
              <div className="flex flex-wrap items-center gap-2">
                {selectsBlock}
                {viewsBlock}
              </div>
            </div>
          ) : null}
        </>
      ) : oneRow ? (
        <>
          <FilterBar search={value.q} onSearch={(q) => set({ q })} searchPlaceholder={searchPlaceholder}>
            {!assigneePicker && show.crew !== false ? select('crew', 'Crews', options.crews, multiCrew ? { value: value.crew, label: 'My crews' } : undefined) : null}
            {viewsBlock}
            <Button variant="ghost" size="sm" aria-expanded={panel} onClick={() => setPanel((o) => !o)}>
              {value.customer || value.development ? 'More filters (on)' : 'More filters'}
            </Button>
            {isFiltering(value) ? (
              <Button variant="ghost" size="sm" onClick={() => set({ ...EMPTY_FILTERS })}>
                Clear filters
              </Button>
            ) : null}
          </FilterBar>
          {panel ? (
            <div className="flex flex-wrap items-center gap-2 rounded-ui border border-surface-line bg-surface p-3">
              {show.customer !== false ? select('customer', 'Customers', options.customers) : null}
              {options.developments.length > 0 ? select('development', 'Developments', options.developments) : null}
            </div>
          ) : null}
        </>
      ) : (
        <FilterBar search={value.q} onSearch={(q) => set({ q })} searchPlaceholder={searchPlaceholder}>
          {selectsBlock}
        {isFiltering(value) ? (
          <Button variant="ghost" size="sm" onClick={() => set({ ...EMPTY_FILTERS })}>
            Clear filters
          </Button>
        ) : null}
          {viewsBlock}
        </FilterBar>
      )}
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
