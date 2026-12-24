'use client'

import * as React from 'react'
import Link from 'next/link'
import {
  flexRender,
  getCoreRowModel,
  getFilteredRowModel,
  getSortedRowModel,
  useReactTable,
  type ColumnDef,
  type SortingState,
} from '@tanstack/react-table'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogFooter } from '@/components/ui/dialog'
import { EmptyState } from '@/components/ui/empty-state'
import { Input, Select } from '@/components/ui/field'
import { openInPanel } from '@/components/ui/side-panel'
import { FilterBar } from '@/components/ui/filter-bar'
import { Skeleton } from '@/components/ui/skeleton'
import { toast } from '@/components/ui/toast'
import { cn } from '@/lib/cn'

/** Per-column display hints (put on `column.meta`). */
export type DataTableColumnMeta = {
  /** Right-align + tabular figures: use for every money / number column. */
  align?: 'right'
  /** On a phone each row is a card: 'title' is the card heading, 'hide' leaves the column out of the card. */
  mobile?: 'title' | 'hide'
  /** Label shown beside the value on the card (defaults to the column header). */
  mobileLabel?: string
}

export type TableView = { id: string; name: string; state: ViewState }
export type ViewState = { sorting: SortingState; search: string; filters?: Record<string, string> }

/** A dropdown filter. Client mode: `accessor` reads the row's value for this filter ('' / null never matches a chosen option). */
export type TableFilter<T = any> = {
  key: string
  label: string
  options: Array<{ value: string; label: string }>
  accessor?: (row: T) => string | null | undefined
  /** Applies (a built-in view or a tile sets it) but gets no dropdown of its own — for a rule the view picker already names, so the bar never shows two "Upcoming" controls. */
  hidden?: boolean
  /** 'date' renders a date box (value = YYYY-MM-DD) instead of a dropdown; it needs `match`. Default 'select'. */
  type?: 'select' | 'date'
  /** A rule that is not "equals the accessor's value" (a range, a group of statuses). Takes the chosen value; runs instead of `accessor`. */
  match?: (row: T, value: string) => boolean
  /** Applies while nothing is chosen (the "all" choice still hides something, e.g. cancelled jobs). */
  whenAll?: (row: T) => boolean
  /** Text of the blank choice (default "<label>: all"). */
  allLabel?: string
}

/** Pure: the rows that pass every chosen filter (an empty value means "all"). Exported so lists and tests share one rule. */
export function applyTableFilters<T>(rows: T[], filters: TableFilter<T>[] | undefined, chosen: Record<string, string>): T[] {
  const tests: Array<(r: T) => boolean> = []
  for (const f of filters ?? []) {
    const v = chosen[f.key]
    if (v) {
      if (f.match) tests.push((r) => f.match!(r, v))
      else if (f.accessor) tests.push((r) => (f.accessor!(r) ?? '') === v)
    } else if (f.whenAll) {
      tests.push(f.whenAll)
    }
  }
  if (tests.length === 0) return rows
  return rows.filter((r) => tests.every((t) => t(r)))
}

/** The chosen values for just these keys (empty when none are kept). */
function keepOnly(chosen: Record<string, string>, keys: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of keys ?? []) if (chosen[k]) out[k] = chosen[k]
  return out
}

/** Server-controlled lists (e.g. 18k leads): the page owns fetching; the table owns the controls. */
export type ServerMode = {
  total: number
  page: number
  pageSize: number
  onQuery: (q: { page: number; search: string; sorting: SortingState; filters: Record<string, string> }) => void
}

export type ViewStore = {
  list: () => Promise<TableView[]>
  save: (name: string, state: ViewState) => Promise<TableView>
  remove: (id: string) => Promise<void>
}

/** Saved views live in `table_views` (per user, per table key) behind /api/table-views. */
export function apiViewStore(tableKey: string): ViewStore {
  const url = `/api/table-views?table=${encodeURIComponent(tableKey)}`
  return {
    list: async () => {
      const r = await fetch(url, { cache: 'no-store' })
      if (!r.ok) throw new Error('views')
      const body = await r.json().catch(() => null)
      return (Array.isArray(body?.views) ? body.views : []) as TableView[]
    },
    save: async (name, state) => {
      const r = await fetch('/api/table-views', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ table: tableKey, name, state }),
      })
      if (!r.ok) throw new Error('save')
      return (await r.json()).view as TableView
    },
    remove: async (id) => {
      const r = await fetch(`/api/table-views?id=${encodeURIComponent(id)}`, { method: 'DELETE' })
      if (!r.ok) throw new Error('remove')
    },
  }
}

type Props<T> = {
  columns: ColumnDef<T, any>[]
  data: T[]
  /** Stable id for saved views, e.g. 'jobs'. Omit to turn saved views off. */
  tableKey?: string
  viewStore?: ViewStore
  loading?: boolean
  getRowId?: (row: T) => string
  /** Whole row (and card) links here. */
  getRowHref?: (row: T) => string
  /** A row's "Fix it" spot (lib/needs-target.ts), when it has one. */
  rowFix?: (row: T) => string | undefined
  /** A plain click on a row opens it here (the side panel) instead of following the link; new-tab clicks still use the link. */
  onRowOpen?: (row: T) => void
  searchPlaceholder?: string
  empty?: { title: string; body?: string; action?: React.ReactNode }
  toolbar?: React.ReactNode
  initialSorting?: SortingState
  /** Dropdown filters; their values are part of every saved view. */
  filters?: TableFilter<T>[]
  /** Built-in views (e.g. "Inside sales queue"): always listed first, cannot be deleted or edited. */
  systemViews?: TableView[]
  /** Open on this view id (a system view or a saved one). */
  defaultViewId?: string
  /** Delegate paging/search/sort/filter to the page (the page re-fetches in onQuery). */
  server?: ServerMode
  /** Called when the chosen view changes (lists that swap their data source per view use this). */
  onViewChange?: (viewId: string) => void
  /** Start with this text in the search box (e.g. from a ?q= link). */
  initialSearch?: string
  /** Buttons at the end of each row (outside the row link; on a phone, under the card). */
  rowActions?: (row: T) => React.ReactNode
  /** Start with these filter values (e.g. from URL params). */
  initialFilters?: Record<string, string>
  /** Reports search / filters / sorting whenever they change (lists that build deep links carrying the list context use this). */
  onStateChange?: (s: ViewState) => void
  /** Filter keys that are scope, not part of a view (dates, status, source): picking a view keeps what the person chose for these. */
  keepFilterKeys?: string[]
  /** Long tables: the header row stays visible while scrolling. The table box scrolls (both ways) inside the page, so the header sticks to its top. */
  stickyHeader?: boolean
}

/**
 * Whole-row link (stretched link): the first cell holds a real <Link> whose ::after covers the row (the <tr> is the positioning box),
 * so click, Enter, cmd/ctrl-click and middle-click all behave like a normal link. Anything interactive inside the other cells is lifted
 * above the overlay (z-10) so chips, selects, tel: links and buttons keep working and never trigger the row.
 */
export const ROW_LINK_TR = 'relative cursor-pointer text-ink focus-within:bg-surface-subtle focus-within:outline focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-ink'
export const ROW_LINK_A = 'font-semibold text-ink underline-offset-2 hover:underline after:absolute after:inset-0 after:content-[\'\'] focus-visible:outline-none'
export const ROW_LINK_TD = '[&_a:not([data-row-link])]:relative [&_a:not([data-row-link])]:z-10 [&_button]:relative [&_button]:z-10 [&_input]:relative [&_input]:z-10 [&_select]:relative [&_select]:z-10 [&_textarea]:relative [&_textarea]:z-10 [&_label]:relative [&_label]:z-10 [&_[role=button]]:relative [&_[role=button]]:z-10'

export function DataTable<T>({ columns, data, tableKey, viewStore, loading, getRowId, getRowHref, onRowOpen, searchPlaceholder = 'Search', empty, toolbar, initialSorting = [], filters, systemViews, defaultViewId, server, onViewChange, initialSearch = '', rowActions, rowFix, initialFilters, onStateChange, keepFilterKeys, stickyHeader }: Props<T>) {
  const [sorting, setSorting] = React.useState<SortingState>(initialSorting)
  const [search, setSearch] = React.useState(initialSearch)
  const [chosen, setChosen] = React.useState<Record<string, string>>(initialFilters ?? {})
  React.useEffect(() => {
    onStateChange?.({ sorting, search, filters: chosen })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sorting, search, chosen])
  const [page, setPage] = React.useState(server?.page ?? 1)
  const filtered = React.useMemo(() => (server ? data : applyTableFilters(data, filters, chosen)), [server, data, filters, chosen])
  const table = useReactTable({
    data: filtered,
    columns,
    getRowId: getRowId ? (r) => getRowId(r) : undefined,
    state: { sorting, globalFilter: search },
    onSortingChange: setSorting,
    onGlobalFilterChange: setSearch,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    globalFilterFn: 'includesString',
    manualSorting: !!server,
    manualFiltering: !!server,
  })

  const store = React.useMemo(() => viewStore ?? (tableKey ? apiViewStore(tableKey) : null), [viewStore, tableKey])
  const [views, setViews] = React.useState<TableView[]>([])
  const [activeView, setActiveView] = React.useState('')
  const firstApplied = React.useRef(false)
  const allViews = React.useMemo(() => [...(systemViews ?? []), ...views], [systemViews, views])
  const isSystem = (id: string) => (systemViews ?? []).some((v) => v.id === id)

  // Server mode: tell the page whenever the query changes (page resets to 1 when anything but the page changes).
  const firstQuery = React.useRef(true)
  const lastSent = React.useRef('')
  const lastKey = React.useRef('')
  React.useEffect(() => {
    if (!server) return
    const key = JSON.stringify([search, sorting, chosen])
    const pageNow = key === lastKey.current ? page : 1
    if (key !== lastKey.current) {
      lastKey.current = key
      if (page !== 1) setPage(1)
    }
    // setPage(1) re-runs this effect with the same query: send each distinct (query, page) once.
    const sent = JSON.stringify([key, pageNow])
    if (sent === lastSent.current) return
    lastSent.current = sent
    if (firstQuery.current) {
      firstQuery.current = false
      return
    }
    server.onQuery({ page: pageNow, search, sorting, filters: chosen })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [search, sorting, chosen, page])
  const [naming, setNaming] = React.useState(false)
  const [viewName, setViewName] = React.useState('')
  React.useEffect(() => {
    store?.list().then(setViews).catch(() => setViews([]))
  }, [store])

  const applyView = React.useCallback((id: string, list: TableView[] = allViews) => {
    setActiveView(id)
    const v = list.find((x) => x.id === id)
    if (!v) {
      setSorting(initialSorting)
      setSearch('')
      setChosen((c) => keepOnly(c, keepFilterKeys))
    } else {
      setSorting(v.state.sorting ?? [])
      setSearch(v.state.search || (opened.current && id === defaultViewId && !firstApplied.current ? initialSearch : '') )
      firstApplied.current = true
      setChosen((c) => ({ ...keepOnly(c, keepFilterKeys), ...(v.state.filters ?? {}) }))
    }
    onViewChange?.(id)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allViews, onViewChange, keepFilterKeys])

  // Open on the requested view once (system views are known immediately; a saved one after the list loads).
  const opened = React.useRef(false)
  React.useEffect(() => {
    if (opened.current || !defaultViewId || (initialFilters && Object.values(initialFilters).some(Boolean)) || initialSearch) return
    if (allViews.some((v) => v.id === defaultViewId)) {
      opened.current = true
      applyView(defaultViewId, allViews)
    }
  }, [defaultViewId, allViews, applyView])
  const saveView = async () => {
    if (!store || !viewName.trim()) return
    try {
      const v = await store.save(viewName.trim(), { sorting, search, filters: chosen })
      setViews((prev) => [...prev.filter((x) => x.id !== v.id), v])
      setActiveView(v.id)
      setNaming(false)
      setViewName('')
    } catch {
      toast.error('Could not save the view')
    }
  }
  const removeView = async () => {
    if (!store || !activeView || isSystem(activeView)) return
    try {
      await store.remove(activeView)
      setViews((prev) => prev.filter((x) => x.id !== activeView))
      setActiveView('')
    } catch {
      toast.error('Could not delete the view')
    }
  }

  // A hidden filter shows as a chip only when it is not simply what the active built-in view already says (the picker names that).
  const viewOwn = (systemViews ?? []).find((v) => v.id === activeView)?.state.filters ?? {}
  const chipFilters = (filters ?? []).filter((f) => f.hidden && chosen[f.key] && chosen[f.key] !== viewOwn[f.key])
  const rows = table.getRowModel().rows
  const meta = (c: { columnDef: ColumnDef<T, any> }) => (c.columnDef.meta ?? {}) as DataTableColumnMeta
  const headers = table.getHeaderGroups()[0]?.headers ?? []
  const titleHeader = headers.find((h) => meta(h.column).mobile === 'title') ?? headers[0]

  return (
    <div className="flex flex-col gap-3">
      <FilterBar search={search} onSearch={setSearch} searchPlaceholder={searchPlaceholder}>
        {store ? (
          <>
            <Select value={activeView} onChange={(e) => applyView(e.target.value)} aria-label="Saved views" className="w-full sm:w-auto">
              <option value="">All (default view)</option>
              {(systemViews ?? []).map((v) => (
                <option key={v.id} value={v.id}>{v.name}</option>
              ))}
              {views.map((v) => (
                <option key={v.id} value={v.id}>{v.name}</option>
              ))}
            </Select>
            <Button variant="secondary" size="sm" onClick={() => setNaming(true)}>Save view</Button>
            {activeView && !isSystem(activeView) ? <Button variant="ghost" size="sm" onClick={removeView}>Delete view</Button> : null}
          </>
        ) : null}
        {(filters ?? []).filter((f) => !f.hidden).map((f) =>
          f.type === 'date' ? (
            <label key={f.key} className="flex w-full items-center gap-2 text-ui-sm text-ink sm:w-auto">
              <span className="shrink-0">{f.label}</span>
              <Input type="date" value={chosen[f.key] ?? ''} onChange={(e) => setChosen((c) => ({ ...c, [f.key]: e.target.value }))} className="min-w-0 flex-1 sm:w-40 sm:flex-none" />
            </label>
          ) : (
            <Select key={f.key} value={chosen[f.key] ?? ''} onChange={(e) => setChosen((c) => ({ ...c, [f.key]: e.target.value }))} aria-label={f.label} className="w-full sm:w-auto">
              <option value="">{f.allLabel ?? `${f.label}: all`}</option>
              {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </Select>
          )
        )}
        {toolbar}
      </FilterBar>

      {chipFilters.length > 0 ? (
        <div className="flex flex-wrap items-center gap-2" aria-label="Active filters">
          {chipFilters.map((f) => (
            <Button
              key={f.key}
              variant="secondary"
              size="sm"
              aria-label={`Remove filter ${f.label}`}
              onClick={() => setChosen((c) => ({ ...c, [f.key]: '' }))}
            >
              {f.label}: {f.options.find((o) => o.value === chosen[f.key])?.label ?? chosen[f.key]} {'\u00d7'}
            </Button>
          ))}
        </div>
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>
      ) : rows.length === 0 ? (
        <EmptyState title={empty?.title ?? 'Nothing here yet'} body={empty?.body} action={empty?.action} />
      ) : (
        <>
          {/* Desktop / tablet: a real table */}
          <div className={cn('hidden overflow-x-auto rounded-ui border border-surface-line sm:block', stickyHeader && 'max-h-[75vh] overflow-y-auto')}>
            <table className="w-full border-collapse text-ui-base text-ink">
              <thead className={cn('bg-surface-subtle', stickyHeader && 'sticky top-0 z-20 shadow-[0_1px_0_0_#d1d5db]')}>
                <tr>
                  {headers.map((h) => {
                    const m = meta(h.column)
                    const sorted = h.column.getIsSorted()
                    return (
                      <th key={h.id} scope="col" aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined} className={cn('whitespace-nowrap px-3 py-2 text-left text-ui-sm font-semibold', m.align === 'right' && 'text-right')}>
                        {h.column.getCanSort() ? (
                          <button type="button" onClick={h.column.getToggleSortingHandler()} className="inline-flex min-h-tap items-center gap-1 font-semibold">
                            {flexRender(h.column.columnDef.header, h.getContext())}
                            <span aria-hidden>{sorted === 'asc' ? '▲' : sorted === 'desc' ? '▼' : ''}</span>
                          </button>
                        ) : (
                          flexRender(h.column.columnDef.header, h.getContext())
                        )}
                      </th>
                    )
                  })}
                  {rowActions ? <th scope="col" className="px-3 py-2"><span className="sr-only">Actions</span></th> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id} data-fix={rowFix?.(row.original)} className={cn('border-t border-surface-line hover:bg-surface-subtle', getRowHref && ROW_LINK_TR)}>
                    {row.getVisibleCells().map((cell, i) => {
                      const m = meta(cell.column)
                      const content = flexRender(cell.column.columnDef.cell, cell.getContext())
                      return (
                        <td key={cell.id} className={cn('px-3 py-2 align-middle', m.align === 'right' && 'text-right tabular-nums', getRowHref && ROW_LINK_TD)}>
                          {i === 0 && getRowHref ? <Link href={getRowHref(row.original)} onClick={onRowOpen ? openInPanel(() => onRowOpen(row.original)) : undefined} data-row-link className={ROW_LINK_A}>{content}</Link> : content}
                        </td>
                      )
                    })}
                    {rowActions ? <td className={cn('whitespace-nowrap px-3 py-2 text-right align-middle', getRowHref && ROW_LINK_TD)}>{rowActions(row.original)}</td> : null}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {/* Phone: one card per row */}
          <ul className="flex flex-col gap-2 sm:hidden">
            {rows.map((row) => {
              const cells = row.getVisibleCells()
              const title = cells.find((c) => c.column.id === titleHeader?.column.id) ?? cells[0]
              const rest = cells.filter((c) => c !== title && meta(c.column).mobile !== 'hide')
              const body = (
                <div className="look-plain flex flex-col gap-1.5 rounded-ui border border-surface-line bg-surface p-3">
                  <div className="text-ui-base font-semibold text-ink">{flexRender(title.column.columnDef.cell, title.getContext())}</div>
                  {rest.map((c) => {
                    const m = meta(c.column)
                    const header = typeof c.column.columnDef.header === 'string' ? c.column.columnDef.header : c.column.id
                    return (
                      <div key={c.id} className="flex items-baseline justify-between gap-3 text-ui-sm">
                        <span className="text-ink-muted">{m.mobileLabel ?? header}</span>
                        <span className={cn('text-right text-ink', m.align === 'right' && 'tabular-nums')}>{flexRender(c.column.columnDef.cell, c.getContext())}</span>
                      </div>
                    )
                  })}
                </div>
              )
              return (
                <li key={row.id} data-fix={rowFix?.(row.original)}>
                  {getRowHref ? <Link href={getRowHref(row.original)} onClick={onRowOpen ? openInPanel(() => onRowOpen(row.original)) : undefined} data-row-link className="block min-h-tap text-ink">{body}</Link> : body}
                  {rowActions ? <div className="mt-1 flex justify-end">{rowActions(row.original)}</div> : null}
                </li>
              )
            })}
          </ul>
        </>
      )}

      {server ? (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-ui-sm text-ink">
          <span>{server.total === 0 ? 'No results' : `Page ${page} of ${Math.max(1, Math.ceil(server.total / server.pageSize))} · ${server.total} total`}</span>
          <span className="flex gap-2">
            <Button variant="secondary" size="sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>Previous</Button>
            <Button variant="secondary" size="sm" disabled={page >= Math.ceil(server.total / server.pageSize)} onClick={() => setPage((p) => p + 1)}>Next</Button>
          </span>
        </nav>
      ) : null}

      <Dialog open={naming} onOpenChange={setNaming}>
        <DialogContent title="Save this view" description="Keeps the current search and sort under a name you can pick again.">
          <Input value={viewName} onChange={(e) => setViewName(e.target.value)} placeholder="e.g. Needs scheduling" aria-label="View name" maxLength={60} />
          <DialogFooter>
            <Button variant="secondary" onClick={() => setNaming(false)}>Cancel</Button>
            <Button onClick={saveView} disabled={!viewName.trim()}>Save view</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}
