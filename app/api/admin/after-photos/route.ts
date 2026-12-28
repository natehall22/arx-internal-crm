import { NextResponse } from 'next/server'

import { AFTER_PHOTOS_SETTINGS_KEY, afterPhotosOn, parseAfterPhotosPatch } from '@/lib/after-photos'
import { loadAfterPhotoRules } from '@/lib/after-photos-db'
import { loadJobPhotoRule, loadJobPhotosRequired } from '@/lib/job-photos-db'
import { loadOrgProfile } from '@/lib/org-profile'
import { mergeOrgSettings } from '@/lib/org-settings'
import { servicePlanRouteAuth } from '@/lib/service-plans-access'

export const dynamic = 'force-dynamic'

/**
 * Settings → Jobs & plans → "Required after photos (front, back, left, right)": checkboxes for Lot stops, Service visits and Finished jobs.
 * Owners and admins (the same gate as plan templates), this company only. Not tied to the time clock module.
 */
async function answer(a: Exclude<Awaited<ReturnType<typeof servicePlanRouteAuth>>, Response>) {
  const rules = await loadAfterPhotoRules(a.admin, a.orgId)
  const def = afterPhotosOn(null, (await loadOrgProfile(a.admin, a.orgId)).id)
  const jobs = await loadJobPhotosRequired(a.admin, a.orgId)
  // Left as is, a company that is not roofing asks only the crews photographed from four sides: the card says so.
  const jobsByTrade = jobs && !(await loadJobPhotoRule(a.admin, a.orgId))('other')
  return NextResponse.json({ lot: rules.lot, visits: rules.visits, startAway: rules.startAway, jobs, jobsByTrade, companyDefault: def })
}

export async function GET() {
  const a = await servicePlanRouteAuth('templates')
  if (a instanceof Response) return a
  return answer(a)
}

/** PATCH { lot?, visits?, startAway?, jobs? } (boolean | null = back to the company default) */
export async function PATCH(request: Request) {
  const a = await servicePlanRouteAuth('templates')
  if (a instanceof Response) return a
  const parsed = parseAfterPhotosPatch(await request.json().catch(() => null))
  if ('error' in parsed) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const { error } = await mergeOrgSettings(a.admin, a.orgId, parsed.set, { path: [AFTER_PHOTOS_SETTINGS_KEY] })
  if (error) return NextResponse.json({ error: 'Could not save' }, { status: 500 })
  return answer(a)
}
