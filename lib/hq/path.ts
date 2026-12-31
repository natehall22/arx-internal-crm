/** HQ's own pages, whatever the address. Alone in this file so the browser code that asks (components/SessionOnly.tsx) loads nothing else. */
export function isHqPath(pathname: string | null | undefined): boolean {
  return pathname === '/hq' || !!pathname?.startsWith('/hq/')
}
