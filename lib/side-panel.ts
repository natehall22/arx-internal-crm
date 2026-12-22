/**
 * The right-side record panel (components/ui/side-panel.tsx), pure parts.
 * State lives in the URL: ?open=<record id>&tab=<tab>. A link is shareable and Back closes the panel.
 */
export type PanelState = { id: string | null; tab: string | null }

export const PANEL_ID_PARAM = 'open'
export const PANEL_TAB_PARAM = 'tab'

type Params = { get(name: string): string | null; toString(): string } | null | undefined

export function parsePanelState(params: Params): PanelState {
  const id = params?.get(PANEL_ID_PARAM)?.trim() || null
  return { id, tab: id ? params?.get(PANEL_TAB_PARAM) || null : null }
}

/** The address with the panel set (or closed when id is null). Every other parameter (filters, view) is kept. */
export function panelUrl(pathname: string, search: string, state: PanelState): string {
  const next = new URLSearchParams(search)
  next.delete(PANEL_ID_PARAM)
  next.delete(PANEL_TAB_PARAM)
  if (state.id) {
    next.set(PANEL_ID_PARAM, state.id)
    if (state.tab) next.set(PANEL_TAB_PARAM, state.tab)
  }
  const q = next.toString()
  return q ? `${pathname}?${q}` : pathname
}

/** The query without the panel's own parameters, for screens that key their state on the address. */
export function withoutPanelParams(search: string): string {
  return panelUrl('', search, { id: null, tab: null }).replace(/^\?/, '')
}

/** Unsaved changes inside the panel. Child forms set a flag; leaving asks first. */
export function createPanelGuard() {
  const dirty = new Set<string>()
  return {
    set(key: string, isDirty: boolean) {
      if (isDirty) dirty.add(key)
      else dirty.delete(key)
    },
    isDirty: () => dirty.size > 0,
    /** true = go ahead. Asks only when something is unsaved; a yes forgets the flags (the forms are going away). */
    async confirmLeave(ask: () => Promise<boolean>): Promise<boolean> {
      if (dirty.size === 0) return true
      const ok = await ask()
      if (ok) dirty.clear()
      return ok
    },
  }
}

export type PanelGuard = ReturnType<typeof createPanelGuard>
