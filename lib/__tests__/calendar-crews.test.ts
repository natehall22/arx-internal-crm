import { crewsLiveInSubs, subsToCrews, loadSubCrews } from '@/lib/org-crew-list'
import { crewOptionGroups, jobMatchesCrew } from '../../app/ops/calendar/ProductionCalendarClient'
import { resolveOrgProfile } from '@/lib/org-profile'
import { t } from '@/lib/org-profile'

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
  it('loadSubCrews is org-scoped and falls back when tracks_time is missing', async () => {
    const calls: string[] = []
    const chain = (cols: string) => {
      const r: any = { select: (c: string) => { calls.push(c); return r }, eq: () => r, order: () => r,
        then: (f: any) => f(cols.includes('tracks_time') ? { data: null, error: { message: 'x' } } : { data: [{ id: 'z', company_name: 'Z' }], error: null }) }
      return r
    }
    let n = 0
    const admin: any = { from: () => { n++; return { select: (c: string) => chain(c).select(c) } } }
    const rows = await loadSubCrews(admin, 'org1')
    expect(rows).toHaveLength(1)
    expect(calls).toEqual(['id, company_name, tracks_time', 'id, company_name'])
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
})
