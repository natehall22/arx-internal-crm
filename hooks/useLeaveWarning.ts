'use client'

import * as React from 'react'

/**
 * While `unsaved`, leaving asks first: the browser's own prompt on reload / close, and plain words before an in-app link
 * (which never fires beforeunload). A link that opens elsewhere leaves this page as it is, so it is not asked about.
 */
export function useLeaveWarning(unsaved: boolean) {
  React.useEffect(() => {
    if (!unsaved) return
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); e.returnValue = '' }
    const onLink = (e: MouseEvent) => {
      const a = (e.target as HTMLElement | null)?.closest?.('a[href]')
      if (!a || a.getAttribute('target') === '_blank' || e.metaKey || e.ctrlKey || e.shiftKey) return
      if (!window.confirm('This isn’t saved. Leave anyway?')) { e.preventDefault(); e.stopPropagation() }
    }
    window.addEventListener('beforeunload', warn)
    document.addEventListener('click', onLink, true)
    return () => { window.removeEventListener('beforeunload', warn); document.removeEventListener('click', onLink, true) }
  }, [unsaved])
}
