/**
 * HQ (`hq.<APP_BASE_DOMAIN>`): where the owners of the product run it as a business. Its own fenced address: no company lives there,
 * and it lives on no company's address. Edge-runtime safe (middleware imports it).
 *
 * ONE setting: env HQ_PEOPLE, the sign-in ids (auth user ids, comma separated) of the people who may open HQ. Empty or missing = HQ is off
 * everywhere and `hq.` answers like any unknown address. Kept in the environment on purpose: no company, role, screen, API or
 * database row can add a person. Ids, not emails: an email can be changed from inside a company.
 */
import { appBaseDomain, deploymentOrgId, hostnameFromHeader } from '@/lib/company-host'

export const HQ_SUBDOMAIN = 'hq'
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/

export function hqPeople(): string[] {
  return (process.env.HQ_PEOPLE ?? '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => UUID_RE.test(s))
}

/** Never on a copy pinned to one company, never without the product domain. */
export function hqOn(): boolean {
  return hqPeople().length > 0 && appBaseDomain() !== null && deploymentOrgId() === null
}

export function isHqHost(host: string | null | undefined): boolean {
  return hqOn() && hostnameFromHeader(host) === `${HQ_SUBDOMAIN}.${appBaseDomain()}`
}
