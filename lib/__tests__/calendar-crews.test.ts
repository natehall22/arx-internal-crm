import { crewsLiveInSubs, subsToCrews, loadSubCrews } from '@/lib/org-crew-list'
import { crewOptionGroups, jobMatchesCrew } from '../../app/ops/calendar/ProductionCalendarClient'
import { resolveOrgProfile } from '@/lib/org-profile'
import { t } from '@/lib/org-profile'
import { BASE_TERMS, manageSubsLabel, scheduleTitle } from '@/lib/industry-profiles'

describe('calendar crew list source per profile', () => {
  it('roofing / default keep the legacy crews table; every other profile reads sub_contractors', () => {
    expect(crewsLiveInSubs({ id: 'roofing' })).toBe(false)
    expect(crewsLiveInSubs(resolveOrgProfile({}))).toBe(false)
    for (const id of ['lawn_landscape', 'exterior_cleaning', 'home_builder']) expect(crewsLiveInSubs({ id })).toBe(true)
  })
  it('own crews come first and are typed, subs after', () => {
    const rows = subsToCrews([
      { id: 'b', company_name: 'Bob Mowing', tracks_time: false },
      { id: 'a', company_name: 'Crew 1', tracks_time: true },
      { id: 'c', company_name: null },
    ])
    expect(rows.map((r) => [r.id, r.crew_type])).toEqual([['a', 'our own crew'], ['b', 'sub'], ['c', 'sub']])
    expect(rows[2].name).toBe('Crew')
  })
  it('loadSubCrews is org-scoped, active-only, and falls back when tracks_time is missing', async () => {
    const log: string[] = []
    const mk = (withTracks: boolean) => {
      const r: any = {
        select: (c: string) => { log.push(`select ${c}`); return r },
        eq: (k: string, v: unknown) => { log.push(`eq ${k}=${String(v)}`); return r },
        order: () => r,
        then: (f: any) => f(withTracks ? { data: null, error: { message: 'no column' } } : { data: [{ id: 'z', company_name: 'Z' }], error: null }),
      }
      return r
    }
    const admin: any = { from: (table: string) => { log.push(`from ${table}`); return mk(log.filter((l) => l.startsWith('from ')).length === 1) } }
    const rows = await loadSubCrews(admin, 'org1')
    expect(rows).toHaveLength(1)
    expect(log).toEqual([
      'from sub_contractors', 'select id, company_name, tracks_time', 'eq org_id=org1', 'eq active=true',
      'from sub_contractors', 'select id, company_name', 'eq org_id=org1', 'eq active=true',
    ])
  })
})

describe('crew filter', () => {
  const sub = { assigned_crew: null, assigned_sub: { id: 's1', company_name: 'Crew 1' } }
  const legacy = { assigned_crew: { id: 'c1', name: 'A', color: '#000' }, assigned_sub: null }
  it('filters non-roofing jobs by their sub_contractors crew', () => {
    expect(jobMatchesCrew(sub, 's1')).toBe(true)
    expect(jobMatchesCrew(sub, 's2')).toBe(false)
    expect(jobMatchesCrew(sub, 'all')).toBe(true)
  })
  it('ARX: a job carrying both a legacy crew and a sub matches either id', () => {
    const both = { assigned_crew: { id: 'c1', name: 'A', color: '#000' }, assigned_sub: { id: 's1', company_name: 'S' } }
    expect(jobMatchesCrew(both, 'c1')).toBe(true)
    expect(jobMatchesCrew(both, 's1')).toBe(true)
    expect(jobMatchesCrew(both, 'x')).toBe(false)
  })
  it('ARX: legacy crew filtering unchanged', () => {
    expect(jobMatchesCrew(legacy, 'c1')).toBe(true)
    expect(jobMatchesCrew(legacy, 'c2')).toBe(false)
  })
  it('groups own crews and subs only when both exist; legacy list stays flat', () => {
    const own = { id: '1', name: 'A', color: '', crew_type: 'our own crew' }
    const s = { id: '2', name: 'B', color: '', crew_type: 'sub' }
    expect(crewOptionGroups([own, s]).map((g) => g.label)).toEqual(['Our crews', 'Subcontractors'])
    expect(crewOptionGroups([own])).toEqual([{ label: null, crews: [own] }])
    expect(crewOptionGroups([{ id: '3', name: 'L', color: '' }])[0].label).toBeNull()
  })
})

describe('crew wording', () => {
  it('non-roofing profiles never say Subcontractors for the list; roofing unchanged', () => {
    for (const id of ['lawn_landscape', 'exterior_cleaning']) expect(t(resolveOrgProfile({ profile: { id } }), 'subs')).toBe('Crews & subcontractors')
    expect(t(resolveOrgProfile({}), 'subs')).toBe('Subcontractors')
  })
  it('header words: roofing unchanged, lawn follows the profile', () => {
    expect([scheduleTitle(BASE_TERMS), manageSubsLabel(BASE_TERMS)]).toEqual(['Install Schedule', 'Manage Subs'])
    const lawn = resolveOrgProfile({ profile: { id: 'lawn_landscape' } }).terms
    expect([scheduleTitle(lawn), manageSubsLabel(lawn)]).toEqual(['Work Schedule', 'Crews & subcontractors'])
  })
})
