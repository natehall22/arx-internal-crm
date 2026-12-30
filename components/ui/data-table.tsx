'use client'

import * as React from 'react'
import Link from 'next/link'
import { ChevronDown, ChevronUp, ChevronsUpDown, X } from 'lucide-react'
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
import { holdsPhone, phoneQuery } from '@/lib/phone-search'

/** Per-column display hints (put on `column.meta`). */
export type DataTableColumnMeta = {
  /** Right-align + tabular figures: use for every money / number column. */
  align?: 'right'
  /**
   * The phone row. 'title' is the name, 'hide' leaves the column out. Giving any column 'line' (one line under the name), 'pill' (the
   * status row) or 'end' (the amount, on the right) draws the row without "Label: value" pairs; columns with no slot are then left out.
   * 'below' is a full-width line under the row, outside its link: for a button the row can't hold (a link inside a link).
   */
  mobile?: 'title' | 'line' | 'pill' | 'end' | 'below' | 'hide'
  /** What the phone row draws in this column's slot, when it is not the computer cell. */
  mobileCell?: (row: any) => React.ReactNode
  /** Replaces the cell (both sizes) while `group` headings are showing: what the heading already says is left out. */
  groupedCell?: (row: any) => React.ReactNode
  /** The column stays in place while a table narrower than 1200px scrolls sideways. */
  stick?: boolean
  /** A header with its own controls (two sort orders in one column) in place of the one sort button. */
  headerControls?: (table: any) => React.ReactNode
  /** 'wide' = a column only a wide screen has room for (hidden under 1400px). 'hidden' = a phone-only column. */
  desktop?: 'wide' | 'hidden'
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
  /** A less-used filter: on a computer it sits behind "More filters"; on a phone it is in the Filters sheet with the rest. */
  more?: boolean
}

/** What a page's tiles are handed, so their numbers and the list under them come from ONE rule. */
export type TableApi<T> = {
  chosen: Record<string, string>
  search: string
  /** The rows that pass the search and the filters on screen, with `patch` laid over them (client lists only). */
  matching: (patch: Record<string, string>) => T[]
  /** Is exactly this tile filter on? (an '' in the patch = that key must be empty) */
  selected: (patch: Record<string, string>) => boolean
  /** A tile tap: put the filter on, keeping the others; tap again to take it off. */
  pick: (patch: Record<string, string>) => void
  /** Nothing to list and nothing asked for: a company (or person) with no records yet. */
  blank: boolean
  /** Back to the order the page gives its rows in (a tile with its own order). */
  clearSort: () => void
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

/** Pure: is every word typed somewhere in the text? Upper and lower case and the order of the words do not matter. */
export function hasWords(text: string, search: string): boolean {
  const lower = text.toLowerCase()
  return search.toLowerCase().split(/[\s,]+/).filter(Boolean).every((w) => lower.includes(w))
}

/** The chosen values for just these keys (empty when none are kept). */
function keepOnly(chosen: Record<string, string>, keys: string[] | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const k of keys ?? []) if (chosen[k]) out[k] = chosen[k]
  return out
}

/** Rows drawn at a time in a list the browser holds whole. Counts, tiles, search and sort still use every row. */
export const ROW_WINDOW = 100

/** Is the screen phone width? null until known (or where the browser can't say): the caller then draws both layouts. */
export function useNarrow(): boolean | null {
  const [narrow, setNarrow] = React.useState<boolean | null>(null)
  React.useEffect(() => {
    const q = window.matchMedia?.('(max-width: 639px)')
    if (!q) return
    const read = () => setNarrow(q.matches)
    read()
    q.addEventListener?.('change', read)
    return () => q.removeEventListener?.('change', read)
  }, [])
  return narrow
}

/** The first `limit` rows, plus any a "Fix it" link points at (`?at=`), so the spot it looks for is on the page. */
function windowOf<R>(rows: R[], limit: number, fixOf: ((r: R) => string | undefined) | undefined): R[] {
  if (rows.length <= limit) return rows
  const head = rows.slice(0, limit)
  const asked = fixOf && typeof window !== 'undefined' ? (new URLSearchParams(window.location.search).get('at') ?? '').split(' ').filter(Boolean) : []
  if (asked.length === 0) return head
  const more = rows.slice(limit).filter((r) => (fixOf!(r) ?? '').split(' ').some((t) => asked.includes(t)))
  return [...head, ...more.slice(0, ROW_WINDOW)]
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
  /** The page's own controls after the search box; given the table's api when their counts must follow the search. */
  toolbar?: React.ReactNode | ((api: TableApi<T>) => React.ReactNode)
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
  /** `rowActions` on the phone row only: the computer's cells already carry them (no empty column). */
  rowActionsOnPhone?: boolean
  /** Start with these filter values (e.g. from URL params). */
  initialFilters?: Record<string, string>
  /** Reports search / filters / sorting whenever they change (lists that build deep links carrying the list context use this). */
  onStateChange?: (s: ViewState) => void
  /** Filter keys that are scope, not part of a view (dates, status, source): picking a view keeps what the person chose for these. */
  keepFilterKeys?: string[]
  /** Long tables: the header row stays visible while scrolling. The table box scrolls (both ways) inside the page, so the header sticks to its top. */
  stickyHeader?: boolean
  /** Drawn above the filter row (filter tiles). */
  above?: (api: TableApi<T>) => React.ReactNode
  /** Rows the tiles may count beyond the ones listed (a list narrowed to one tile still counts the others). Searched by the same rule. */
  universe?: T[]
  /** Headings over runs of rows ("Today", "Fri, Dec 25"), while the list is sorted by `column`. */
  group?: { column: string; of: (row: T) => string }
  /** How many rows the list shows now (the page's header line says it, so the filter row does not say it again). */
  onShown?: (n: number) => void
  /** What the rows are, for the phone sheet's "Show 12 leads". */
  noun?: [string, string]
  /** Rows a phone draws at first (then "Show more"). A computer is not changed. */
  phoneRows?: number
  /** Two-line rows at about 52px on a computer; on a phone the pill row uses the whole card, under the status too. */
  dense?: boolean
  /** Search these words instead of the columns: every word typed must be somewhere in them, in any order (`hasWords`). */
  searchText?: (row: T) => string
  /** No "Showing N" or "Reset" beside the controls (a page whose tiles and tabs say it), so the row never grows. */
  quietBar?: boolean
  /** Every sortable header carries an arrow, so people see that it sorts. */
  sortHints?: boolean
  /** A row opens in place to this (click the row, or its arrow; a second click closes it). Not with `getRowHref`. */
  expandRow?: (row: T) => React.ReactNode
  /** What an opening row is called, for its arrow button ("Show details for Ashley Gaines"). */
  rowName?: (row: T) => string
  /** The "More filters" button says "Filters", stays closed, and every filter on behind it shows as a chip that removes it. */
  filterChips?: boolean
  /** Drawn between the filter row and the list. */
  below?: (api: TableApi<T>) => React.ReactNode
  /** For an export or a printout: the listed rows in the order shown, and a way to draw them all before printing. */
  listRef?: React.MutableRefObject<{ rows: () => T[]; showAll: () => void } | null>
}

/**
 * Whole-row link (stretched link): the first cell holds a real <Link> whose ::after covers the row (the <tr> is the positioning box),
 * so click, Enter, cmd/ctrl-click and middle-click all behave like a normal link. Anything interactive inside the other cells is lifted
 * above the overlay (z-10) so chips, selects, tel: links and buttons keep working and never trigger the row.
 */
export const ROW_LINK_TR = 'relative cursor-pointer text-ink focus-within:bg-surface-subtle focus-within:outline focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-ink'
export const ROW_LINK_A = 'font-semibold text-ink underline-offset-2 hover:underline after:absolute after:inset-0 after:content-[\'\'] focus-visible:outline-none'
export const ROW_LINK_TD = '[&_a:not([data-row-link])]:relative [&_a:not([data-row-link])]:z-10 [&_button]:relative [&_button]:z-10 [&_input]:relative [&_input]:z-10 [&_select]:relative [&_select]:z-10 [&_textarea]:relative [&_textarea]:z-10 [&_label]:relative [&_label]:z-10 [&_[role=button]]:relative [&_[role=button]]:z-10'

export function DataTable<T>({ columns, data, tableKey, viewStore, loading, getRowId, getRowHref, onRowOpen, searchPlaceholder = 'Search', empty, toolbar, initialSorting = [], filters, systemViews, defaultViewId, server, onViewChange, initialSearch = '', rowActions, rowActionsOnPhone, rowFix, initialFilters, onStateChange, keepFilterKeys, stickyHeader, above, universe, onShown, group, noun = ['result', 'results'], phoneRows, dense, sortHints, searchText, quietBar, expandRow, rowName, filterChips, below, listRef }: Props<T>) {
  const [openRow, setOpenRow] = React.useState<string | null>(null)
  const toggleRow = (id: string) => setOpenRow((now) => (now === id ? null : id))
  // A click that was for a link, a button or a box inside the row, or that ends a text selection, is not a click on the row.
  const rowClick = (id: string) => (e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('a,button,input,select,textarea,label') || window.getSelection()?.toString()) return
    toggleRow(id)
  }
  const [sorting, setSorting] = React.useState<SortingState>(initialSorting)
  const [search, setSearch] = React.useState(initialSearch)
  const [chosen, setChosen] = React.useState<Record<string, string>>(initialFilters ?? {})
  React.useEffect(() => {
    onStateChange?.({ sorting, search, filters: chosen })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sorting, search, chosen])
  const [page, setPage] = React.useState(server?.page ?? 1)
  // The search runs first, on its own, so the tiles can count searched rows under other filters than the ones on.
  const searchTable = useReactTable({
    data: universe ?? data,
    columns,
    autoResetPageIndex: false,
    state: { globalFilter: searchText ? '' : search },
    getCoreRowModel: getCoreRowModel(),
    getFilteredRowModel: getFilteredRowModel(),
    // The words as typed; a phone number also by its digits, however either side is punctuated.
    globalFilterFn: (row, columnId, value) => {
      const cell = row.getValue(columnId)
      if (typeof cell !== 'string' && typeof cell !== 'number') return false
      const text = String(cell)
      return text.toLowerCase().includes(String(value).toLowerCase()) || holdsPhone(text, phoneQuery(String(value)))
    },
    // The library asks only the FIRST row whether a column is text, so a first row with no address made every address unfindable.
    getColumnCanGlobalFilter: () => true,
    manualFiltering: !!server,
  })
  const searchedRows = searchTable.getFilteredRowModel().rows
  const searched = React.useMemo(() => {
    const all = searchedRows.map((r) => r.original)
    return searchText && search ? all.filter((r) => hasWords(searchText(r), search)) : all
    // eslint-disable-next-line react-hooks/exhaustive-deps -- searchText is the page's own fixed rule
  }, [searchedRows, search])
  const listed = React.useMemo(() => {
    if (!universe) return searched
    const here = new Set(data)
    return searched.filter((r) => here.has(r))
  }, [universe, data, searched])
  const filtered = React.useMemo(() => (server ? data : applyTableFilters(listed, filters, chosen)), [server, data, listed, filters, chosen])
  const table = useReactTable({
    data: filtered,
    columns,
    // Paging is this component's own. Left on, the library queues a state change each time the rows are worked out, which restarts a
    // long render over and over (a list of 40+ rows never got its default view). Same for the search table above.
    autoResetPageIndex: false,
    getRowId: getRowId ? (r) => getRowId(r) : undefined,
    state: { sorting },
    onSortingChange: setSorting,
    getCoreRowModel: getCoreRowModel(),
    getSortedRowModel: getSortedRowModel(),
    manualSorting: !!server,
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

  // The picker names the view that matches what is on screen (a tile or a dropdown can leave the picked one), never a stale one.
  const viewKeys = (filters ?? []).map((f) => f.key).filter((k) => !(keepFilterKeys ?? []).includes(k))
  const says = (v: TableView | undefined) => !!v && viewKeys.every((k) => (chosen[k] || '') === (v.state.filters?.[k] || ''))
  const nothingChosen = viewKeys.every((k) => !chosen[k])
  const picked = allViews.find((v) => v.id === activeView)
  const shownView = says(picked) ? activeView : nothingChosen ? '' : allViews.find(says)?.id ?? 'custom'

  // "Reset" / "Clear" goes back to how the page opens (its default view, or no filter at all), the kept scope filters included:
  // picking a view keeps dates and the like, clearing does not.
  const home = (systemViews ?? []).find((v) => v.id === defaultViewId)
  const homeFilters: Record<string, string> = home?.state.filters ?? {}
  const changed = search !== '' || viewKeys.some((k) => (chosen[k] || '') !== (homeFilters[k] || '')) || (keepFilterKeys ?? []).some((k) => !!chosen[k])
  const reset = () => {
    setSearch('')
    setChosen({ ...homeFilters })
    setActiveView(home?.id ?? '')
    onViewChange?.(home?.id ?? '')
  }
  // Something worth keeping as a view: a search, a sort or filters that no listed view already holds.
  const sortKey = JSON.stringify(sorting)
  const worthSaving = search !== '' || (shownView === 'custom') || sortKey !== JSON.stringify(allViews.find((v) => v.id === shownView)?.state.sorting ?? initialSorting)

  const selected = (patch: Record<string, string>) => Object.entries(patch).every(([k, v]) => (chosen[k] || '') === v)
  const pick = (patch: Record<string, string>) => {
    const off = selected(patch)
    const back = Object.fromEntries(Object.keys(patch).map((k) => [k, homeFilters[k] ?? '']))
    const same = Object.keys(patch).every((k) => back[k] === patch[k])
    setChosen((c) => ({ ...c, ...(!off ? patch : same ? Object.fromEntries(Object.keys(patch).map((k) => [k, ''])) : back) }))
  }

  const shownCount = server ? server.total : filtered.length
  const onShownRef = React.useRef(onShown)
  onShownRef.current = onShown
  React.useEffect(() => { onShownRef.current?.(shownCount) }, [shownCount])

  // A company with no records has nothing to search: no filter row. Once shown it stays, so it can't vanish while someone types.
  // The page's own default view is not a question asked: a brand-new company opens on one (Customers, open quotes).
  const blankNow = !loading && (universe ?? data).length === 0 && (server ? !search && !Object.values(chosen).some(Boolean) : !changed)
  const hadRows = React.useRef(false)
  if ((universe ?? data).length > 0) hadRows.current = true
  const blank = blankNow && !hadRows.current

  const visible = (filters ?? []).filter((f) => !f.hidden)
  const moreFilters = visible.filter((f) => f.more)
  const moreOn = moreFilters.filter((f) => chosen[f.key]).length
  const [moreOpen, setMoreOpen] = React.useState(() => !filterChips && Object.entries(initialFilters ?? {}).some(([k, v]) => !!v && (filters ?? []).some((f) => f.key === k && f.more && !f.hidden)))
  const onCount = visible.filter((f) => chosen[f.key]).length + (shownView && shownView !== (home?.id ?? '') && !visible.some((f) => chosen[f.key]) ? 1 : 0)

  // A hidden filter shows as a chip only when it is not simply what the shown built-in view already says (the picker names that).
  const viewOwn = (systemViews ?? []).find((v) => v.id === shownView)?.state.filters ?? {}
  const chipFilters = (filters ?? []).filter((f) => (f.hidden && chosen[f.key] && chosen[f.key] !== viewOwn[f.key]) || (filterChips && f.more && !f.hidden && chosen[f.key]))
  const allRows = table.getRowModel().rows
  // A long list is drawn a window at a time, and in one layout only; a new question starts at the top again.
  const [limit, setLimit] = React.useState(ROW_WINDOW)
  const asked = JSON.stringify([search, sorting, chosen])
  const [phoneLimit, setPhoneLimit] = React.useState(phoneRows ?? ROW_WINDOW)
  React.useEffect(() => { setLimit(ROW_WINDOW); setPhoneLimit(phoneRows ?? ROW_WINDOW) }, [asked, phoneRows])
  // A printout: every row, in both layouts (the paper's width, not the screen's, decides which one shows).
  const [drawAll, setDrawAll] = React.useState(false)
  React.useEffect(() => { setDrawAll(false) }, [asked])
  const long = !server && !drawAll && allRows.length > ROW_WINDOW
  if (listRef) listRef.current = { rows: () => allRows.map((r) => r.original), showAll: () => { setDrawAll(true); setLimit(allRows.length); setPhoneLimit(allRows.length) } }
  const narrow = useNarrow()
  const rows = server ? allRows : windowOf(allRows, limit, rowFix ? (r) => rowFix(r.original) : undefined)
  const left = allRows.length - rows.length
  // The phone's own shorter window, with its own button.
  const phoneList = phoneRows && !server ? allRows.slice(0, phoneLimit) : rows
  const phoneLeft = phoneRows && !server ? allRows.length - phoneList.length : 0
  const grouped = !!group && sorting[0]?.id === group.column
  const headingAt = (i: number) => {
    if (!group || !grouped) return null
    const now = group.of(rows[i].original)
    return i === 0 || group.of(rows[i - 1].original) !== now ? now : null
  }
  const meta = (c: { columnDef: ColumnDef<T, any> }) => (c.columnDef.meta ?? {}) as DataTableColumnMeta
  const headers = table.getHeaderGroups()[0]?.headers ?? []
  const titleHeader = headers.find((h) => meta(h.column).mobile === 'title') ?? headers[0]
  const tableActions = rowActionsOnPhone ? undefined : rowActions

  // Keeping and dropping a saved view sits with "More filters" where there is one: it is not an everyday control.
  // Behind a "Filters" button that stays closed, a computer shows them beside it instead: a new sort would otherwise hide "Save view".
  const viewsBeside = !!filterChips && narrow !== true
  const viewButtons = (
    <>
      {store && worthSaving ? <Button variant="secondary" onClick={() => setNaming(true)}>Save view</Button> : null}
      {store && shownView && shownView === activeView && !isSystem(activeView) ? <Button variant="ghost" onClick={removeView}>Delete view</Button> : null}
    </>
  )

  const control = (f: TableFilter<T>) =>
    f.type === 'date' ? (
      <label key={f.key} className="flex w-full items-center gap-2 text-ui-sm text-ink sm:w-auto">
        <span className="shrink-0">{f.label}</span>
        <Input type="date" value={chosen[f.key] ?? ''} onChange={(e) => setChosen((c) => ({ ...c, [f.key]: e.target.value }))} className={cn('min-w-0 flex-1 sm:flex-none', filterChips ? 'sm:w-36' : 'sm:w-40')} />
      </label>
    ) : (
      <Select key={f.key} value={chosen[f.key] ?? ''} onChange={(e) => setChosen((c) => ({ ...c, [f.key]: e.target.value }))} aria-label={f.label} className="w-full sm:w-auto">
        <option value="">{f.allLabel ?? `${f.label}: all`}</option>
        {f.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
      </Select>
    )

  const slot = (name: DataTableColumnMeta['mobile']) => headers.filter((h) => meta(h.column).mobile === name)
  const compact = headers.some((h) => ['line', 'pill', 'end'].includes(meta(h.column).mobile ?? ''))
  const cellIn = (row: (typeof rows)[number], id: string) => {
    const cell = row.getVisibleCells().find((c) => c.column.id === id)!
    const m = meta(cell.column)
    if (grouped && m.groupedCell) return m.groupedCell(row.original)
    return m.mobileCell ? m.mobileCell(row.original) : flexRender(cell.column.columnDef.cell, cell.getContext())
  }
  const wide = 'max-[1399px]:hidden'
  const api: TableApi<T> = { chosen, search, matching: (patch) => applyTableFilters(searched, filters, { ...chosen, ...patch }), selected, pick, blank, clearSort: () => setSorting([]) }
  const controls = typeof toolbar === 'function' ? toolbar(api) : toolbar

  return (
    <div className="flex flex-col gap-3">
      {above ? above(api) : null}
      {/* Nothing to filter yet: the page's own buttons stay. */}
      {blank ? (controls ? <div className="flex flex-wrap items-center gap-2">{controls}</div> : null) : (
      <FilterBar className={filterChips ? 'print:hidden' : undefined} search={search} onSearch={setSearch} searchPlaceholder={searchPlaceholder} searchClassName={filterChips ? 'sm:max-w-[12rem]' : searchPlaceholder.length <= 24 ? 'sm:max-w-[15rem]' : undefined} actions={controls} collapse={!store && !(systemViews ?? []).length && visible.length === 0 ? undefined : { count: onCount, done: `Show ${shownCount.toLocaleString('en-US')} ${shownCount === 1 ? noun[0] : noun[1]}`, onClear: reset, inline: false }}>
        {store || (systemViews ?? []).length > 0 ? (
          <Select value={shownView} onChange={(e) => applyView(e.target.value)} aria-label="Saved views" className={cn('w-full', filterChips ? 'sm:w-48' : 'sm:w-auto')}>
            <option value="">All (default view)</option>
            {shownView === 'custom' ? <option value="custom" disabled>Custom view</option> : null}
            {(systemViews ?? []).map((v) => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
            {views.map((v) => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </Select>
        ) : null}
        {visible.filter((f) => !f.more).map(control)}
        {moreFilters.length > 0 ? (
          <>
            <Button variant="secondary" className="hidden sm:inline-flex" aria-expanded={moreOpen} onClick={() => setMoreOpen((o) => !o)}>
              {filterChips ? 'Filters' : 'More filters'}{moreOn > 0 ? ` (${moreOn})` : ''}
            </Button>
            <div className={cn('flex flex-col gap-3', moreOpen ? 'sm:order-last sm:w-full sm:flex-row sm:flex-wrap sm:gap-2' : 'sm:hidden')}>{moreFilters.map(control)}{viewsBeside ? null : viewButtons}</div>
            {viewsBeside ? viewButtons : null}
          </>
        ) : viewButtons}
        {changed && !quietBar && !filterChips ? (
          <>
            {onShown || server ? null : <p role="status" data-testid="showing-count" className="hidden self-center whitespace-nowrap text-ui-sm font-semibold text-ink sm:block">Showing {shownCount.toLocaleString('en-US')}</p>}
            <Button variant="secondary" className="hidden sm:inline-flex" onClick={reset}>
              <X aria-hidden="true" className="h-[18px] w-[18px] max-[1399px]:hidden" strokeWidth={1.75} />
              {/* Shorter below a wide screen, so a filtered row stays one line. */}
              <span>Reset<span className="max-[1399px]:hidden"> filters</span></span>
            </Button>
          </>
        ) : null}
      </FilterBar>
      )}

      {below ? below(api) : null}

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
          {filterChips ? <Button variant="ghost" size="sm" onClick={reset}>Clear all</Button> : null}
        </div>
      ) : filterChips && changed ? (
        <Button variant="ghost" size="sm" className="self-start" onClick={reset}>Clear all</Button>
      ) : null}

      {loading ? (
        <div className="flex flex-col gap-2">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-12" />)}</div>
      ) : rows.length === 0 ? (
        <EmptyState title={empty?.title ?? 'Nothing here yet'} body={empty?.body} action={empty?.action} />
      ) : (
        <>
          {/* Desktop / tablet: a real table */}
          {long && narrow === true ? null : <div className={cn('look-card hidden overflow-x-auto rounded-card border border-surface-line bg-surface shadow-card sm:block', stickyHeader && 'max-h-[75vh] overflow-y-auto print:max-h-none print:overflow-visible')}>
            <table className="w-full border-collapse text-ui-base text-ink">
              <thead className={cn('border-b border-surface-line', stickyHeader && 'sticky top-0 z-20 bg-surface shadow-[0_1px_0_0_#d1d5db] print:static')}>
                <tr>
                  {headers.map((h) => {
                    const m = meta(h.column)
                    const sorted = h.column.getIsSorted()
                    return (
                      <th key={h.id} scope="col" aria-sort={sorted === 'asc' ? 'ascending' : sorted === 'desc' ? 'descending' : undefined} className={cn('whitespace-nowrap py-1 text-left text-ui-sm font-semibold first:pl-4', dense ? 'px-1.5 min-[1400px]:px-3' : 'px-3', m.align === 'right' && 'text-right', m.desktop === 'wide' && wide, m.desktop === 'hidden' && 'hidden', m.stick && 'max-[1199px]:sticky max-[1199px]:left-0 max-[1199px]:bg-surface', !h.column.getCanSort() && 'py-3')}>
                        {m.headerControls ? m.headerControls(table) : h.column.getCanSort() ? (
                          <button type="button" onClick={h.column.getToggleSortingHandler()} className="inline-flex min-h-tap items-center gap-1 font-semibold">
                            {flexRender(h.column.columnDef.header, h.getContext())}
                            {sorted === 'asc' ? <ChevronUp aria-hidden="true" className="h-4 w-4" /> : sorted === 'desc' ? <ChevronDown aria-hidden="true" className="h-4 w-4" /> : sortHints ? <ChevronsUpDown aria-hidden="true" className="h-3.5 w-3.5 text-ink-muted" /> : null}
                          </button>
                        ) : (
                          flexRender(h.column.columnDef.header, h.getContext())
                        )}
                      </th>
                    )
                  })}
                  {tableActions ? <th scope="col" className="px-3 py-2"><span className="sr-only left-0">Actions</span></th> : null}
                </tr>
              </thead>
              <tbody>
                {rows.map((row, at) => (
                  <React.Fragment key={row.id}>
                  {headingAt(at) ? <tr className="border-t border-surface-line bg-inset first:border-t-0"><th scope="colgroup" colSpan={headers.length + (tableActions ? 1 : 0)} className="px-3 py-2 pl-4 text-left text-ui-sm font-semibold">{headingAt(at)}</th></tr> : null}
                  <tr data-fix={rowFix?.(row.original)} onClick={expandRow ? rowClick(row.id) : undefined} className={cn('border-t border-surface-line first:border-t-0 hover:bg-inset', getRowHref && ROW_LINK_TR, expandRow && 'cursor-pointer', openRow === row.id && 'bg-inset')}>
                    {row.getVisibleCells().map((cell, i) => {
                      const m = meta(cell.column)
                      const content = grouped && m.groupedCell ? m.groupedCell(row.original) : flexRender(cell.column.columnDef.cell, cell.getContext())
                      return (
                        <td key={cell.id} className={cn('align-middle first:pl-4', dense ? 'px-1.5 py-1 min-[1400px]:px-3' : 'px-3 py-2.5', m.align === 'right' && 'text-right tabular-nums', m.desktop === 'wide' && wide, m.desktop === 'hidden' && 'hidden', m.stick && 'max-[1199px]:sticky max-[1199px]:left-0 max-[1199px]:z-10 max-[1199px]:bg-surface', getRowHref && ROW_LINK_TD)}>
                          {i === 0 && getRowHref ? <Link href={getRowHref(row.original)} onClick={onRowOpen ? openInPanel(() => onRowOpen(row.original)) : undefined} data-row-link className={ROW_LINK_A}>{content}</Link> : i === 0 && expandRow ? (
                            <span className="flex items-start gap-1">
                              <button type="button" aria-expanded={openRow === row.id} aria-label={`Details for ${rowName?.(row.original) ?? row.id}`} onClick={() => toggleRow(row.id)} className="-ml-2 inline-flex min-h-tap min-w-tap shrink-0 items-center justify-center rounded-ui text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent">
                                {openRow === row.id ? <ChevronUp aria-hidden="true" className="h-[18px] w-[18px]" /> : <ChevronDown aria-hidden="true" className="h-[18px] w-[18px]" />}
                              </button>
                              <span className="min-w-0 self-center">{content}</span>
                            </span>
                          ) : content}
                        </td>
                      )
                    })}
                    {tableActions ? <td className={cn('w-px whitespace-nowrap px-3 py-1.5 text-right align-middle', getRowHref && ROW_LINK_TD)}>{tableActions(row.original)}</td> : null}
                  </tr>
                  {expandRow && openRow === row.id ? <tr className="bg-inset"><td colSpan={headers.filter((h) => meta(h.column).desktop !== 'hidden').length + (tableActions ? 1 : 0)} className="px-4 pb-4 pt-1">{expandRow(row.original)}</td></tr> : null}
                  </React.Fragment>
                ))}
              </tbody>
            </table>
          </div>}

          {/* Phone: one card of divided rows */}
          {long && narrow === false ? null : <ul data-tint="none" className="look-card divide-y divide-surface-line overflow-hidden rounded-card border border-surface-line bg-surface shadow-card sm:hidden">
            {phoneList.map((row, at) => {
              const cells = row.getVisibleCells()
              const titleId = titleHeader?.column.id ?? cells[0].column.id
              const pills = slot('pill').length > 0 ? <span className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-ui-sm text-ink empty:hidden">{slot('pill').map((h) => <React.Fragment key={h.id}>{cellIn(row, h.column.id)}</React.Fragment>)}</span> : null
              const body = compact ? (
                <>
                <span className="flex items-start gap-3">
                  <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                    {/* A row that opens in place has nowhere else to say its name, so it is never cut. */}
                    <span className={cn('break-words text-ui-base font-semibold text-ink', !expandRow && 'line-clamp-2')}>{cellIn(row, titleId)}</span>
                    {slot('line').map((h) => <span key={h.id} className="block truncate text-ui-sm text-ink">{cellIn(row, h.column.id)}</span>)}
                    {dense ? null : pills}
                  </span>
                  {slot('end').map((h) => <span key={h.id} className={cn('shrink-0 text-right text-ui-base font-semibold tabular-nums text-ink', rowActions && 'self-center')}>{cellIn(row, h.column.id)}</span>)}
                </span>
                {dense ? pills : null}
                </>
              ) : (
                <span className="flex flex-col gap-1.5">
                  <span className="text-ui-base font-semibold text-ink">{cellIn(row, titleId)}</span>
                  {cells.filter((c) => c.column.id !== titleId && meta(c.column).mobile !== 'hide').map((c) => {
                    const m = meta(c.column)
                    const header = typeof c.column.columnDef.header === 'string' ? c.column.columnDef.header : c.column.id
                    return (
                      <span key={c.id} className="flex items-baseline justify-between gap-3 text-ui-sm">
                        <span className="text-ink-muted">{m.mobileLabel ?? header}</span>
                        <span className={cn('text-right text-ink', m.align === 'right' && 'tabular-nums')}>{cellIn(row, c.column.id)}</span>
                      </span>
                    )
                  })}
                </span>
              )
              return (
                <React.Fragment key={row.id}>
                {headingAt(at) ? <li className="bg-inset px-3 py-2 text-ui-sm font-semibold text-ink">{headingAt(at)}</li> : null}
                <li data-fix={rowFix?.(row.original)} className={cn('flex', compact ? 'items-center' : 'flex-col', (slot('below').length > 0 || expandRow) && 'flex-wrap', openRow === row.id && 'bg-inset')}>
                  {getRowHref ? (
                    <Link href={getRowHref(row.original)} onClick={onRowOpen ? openInPanel(() => onRowOpen(row.original)) : undefined} data-row-link className="block min-h-tap min-w-0 flex-1 px-3 py-3 text-ink focus-visible:bg-inset focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">{body}</Link>
                  ) : expandRow ? (
                    <button type="button" aria-expanded={openRow === row.id} onClick={() => toggleRow(row.id)} className="block min-h-tap min-w-0 flex-1 px-3 py-3 text-left text-ink focus-visible:bg-inset focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent">{body}</button>
                  ) : <div className="min-w-0 flex-1 px-3 py-3">{body}</div>}
                  {rowActions ? <div className={cn('flex shrink-0 justify-end empty:hidden', compact ? 'pr-2' : 'px-3 pb-2')}>{rowActions(row.original)}</div> : null}
                  {slot('below').map((h) => <div key={h.id} className="basis-full px-3 pb-3 empty:hidden">{cellIn(row, h.column.id)}</div>)}
                  {expandRow && openRow === row.id ? <div className="basis-full px-3 pb-3">{expandRow(row.original)}</div> : null}
                </li>
                </React.Fragment>
              )
            })}
          </ul>}
          {phoneLeft > 0 ? (
            <Button variant="secondary" className="self-center sm:hidden" onClick={() => setPhoneLimit((n) => n + (phoneRows ?? ROW_WINDOW))}>
              Show {Math.min(phoneLeft, phoneRows ?? ROW_WINDOW).toLocaleString('en-US')} more of {allRows.length.toLocaleString('en-US')}
            </Button>
          ) : null}
          {left > 0 ? (
            <Button variant="secondary" className={cn('self-center', phoneRows && 'max-sm:hidden')} onClick={() => setLimit((n) => n + ROW_WINDOW)}>
              Show {Math.min(left, ROW_WINDOW).toLocaleString('en-US')} more of {allRows.length.toLocaleString('en-US')}
            </Button>
          ) : null}
        </>
      )}

      {server && (server.total > server.pageSize || page > 1) ? (
        <nav aria-label="Pages" className="flex items-center justify-between gap-2 text-ui-sm text-ink">
          <span>{`Page ${page} of ${Math.max(1, Math.ceil(server.total / server.pageSize))} · ${server.total.toLocaleString('en-US')} total`}</span>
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
