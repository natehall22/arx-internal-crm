/**
 * The switch for the new public sales page (`/`) and the new look of `/trial`. OFF unless the server has NEW_FRONT_PAGE=true,
 * and then only on the product's own address: the bare APP_BASE_DOMAIN or www. (lib/company-host.ts). Every other address
 * (a company's, the old hosting address, anything unknown, or APP_BASE_DOMAIN unset) keeps the page as it was.
 * Only the Host header counts; a forwarded host is never read.
 */
import { appBaseDomain, classifyHost } from '@/lib/company-host'

type RequestHeaders = { get(name: string): string | null }

const switchedOn = () => process.env.NEW_FRONT_PAGE?.trim() === 'true' && appBaseDomain() !== null

export function showsNewFrontPage(headers: RequestHeaders): boolean {
  return switchedOn() && classifyHost(headers.get('host')).kind === 'apex'
}

/**
 * What search engines are told. The new page names the product's address as the real one; once it is switched on, the old
 * page on any other address asks not to be listed. Switched off: nothing changes.
 */
export function frontPageSearch(headers: RequestHeaders, path: '/' | '/trial') {
  if (!switchedOn()) return {}
  if (!showsNewFrontPage(headers)) return { robots: { index: false, follow: false } }
  const site = `https://${appBaseDomain()}`
  return { metadataBase: new URL(site), alternates: { canonical: `${site}${path === '/' ? '' : path}` }, robots: { index: true, follow: true } }
}
