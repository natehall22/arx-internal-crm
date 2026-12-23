import { buildCompanyMaterialOrder, buildJobRunSheet, jobHasRoofWork } from '@/lib/job-run-sheet'
import { jobPacketPhotoChecklist } from '@/lib/industry-profiles'

const crew = (trade: string, status = 'pending') => ({ trade, status })
const siding = [{ category: 'Siding' }]

describe('jobHasRoofWork', () => {
  it('siding-only and gutter-only jobs have none', () => {
    expect(jobHasRoofWork({ jobType: 'siding', trades: [crew('siding'), crew('windows', 'cancelled')], soldLines: siding })).toBe(false)
    expect(jobHasRoofWork({ jobType: 'siding', trades: [], soldLines: [] })).toBe(false)
    expect(jobHasRoofWork({ jobType: 'gutters', trades: [crew('gutters')], soldLines: [{ category: 'addons' }] })).toBe(false)
    expect(jobHasRoofWork({ jobType: 'mixed', trades: [crew('siding'), crew('gutters')], soldLines: siding })).toBe(false)
  })
  it('roofing jobs keep it, with or without crews', () => {
    expect(jobHasRoofWork({ jobType: 'roofing', trades: [], soldLines: [] })).toBe(true)
    expect(jobHasRoofWork({ jobType: 'roofing', trades: [crew('roofing'), crew('gutters')], soldLines: [] })).toBe(true)
    expect(jobHasRoofWork({ jobType: 'roofing', trades: [crew('gutters')], soldLines: [] })).toBe(true)
    expect(jobHasRoofWork({ jobType: 'mixed', trades: [], soldLines: [{ category: 'addons' }] })).toBe(true)
  })
  it('a mixed job with a roofing crew or sold roofing lines has it', () => {
    expect(jobHasRoofWork({ jobType: 'siding', trades: [crew('siding'), crew('roofing')], soldLines: siding })).toBe(true)
    expect(jobHasRoofWork({ jobType: 'siding', trades: [crew('siding')], soldLines: [...siding, { category: 'Roofing' }] })).toBe(true)
  })
  it('sold tear-off counts', () => {
    expect(jobHasRoofWork({ jobType: 'siding', trades: [crew('siding')], soldLines: [{ category: 'Tear-off' }] })).toBe(true)
  })
  it('a removed roofing crew says no unless roofing was sold', () => {
    expect(jobHasRoofWork({ jobType: 'roofing', trades: [crew('roofing', 'cancelled'), crew('siding')], soldLines: siding })).toBe(false)
  })
})

describe('computed list', () => {
  const input = { totalSquaresWithWaste: null, linear: null }
  const gutterAddOn = { id: 'l1', name: 'Gutter guards', quantity: 10, unit: 'lf', is_adder: true }
  it('no roof work: no roof lines, sold add-ons still listed', () => {
    expect(buildCompanyMaterialOrder(true, input, [], [], false)).toEqual([])
    expect(buildCompanyMaterialOrder(true, input, [], [gutterAddOn], false).map((i) => i.key)).toEqual(['addon:l1'])
  })
  it('roof work (the default): unchanged', () => {
    expect(buildCompanyMaterialOrder(true, input, []).map((i) => i.key)).toEqual(['field_shingles', 'pipe_boots'])
  })
})

/** Just enough of the client for the run sheet: one job, its crew rows, everything else empty. */
function fakeAdmin(jobType: string, trades: { trade: string; status: string }[]) {
  const job = { id: 'j1', org_id: 'o1', job_number: '26-1', job_type: jobType, status: 'sold', address_text: '1 Main', project_id: null, customer: null, assigned_crew: null, assigned_sub: null, salesperson: null, project: null }
  const make = (table: string) => {
    const state = { single: false }
    const result = () => {
      if (table === 'orgs') return { data: { name: 'Co', phone: null }, error: null }
      if (table === 'production_jobs') return { data: job, error: null }
      if (table === 'work_orders') return { data: trades, error: null }
      return { data: state.single ? null : [], error: null }
    }
    const b: any = new Proxy({}, {
      get(_t, prop: string) {
        if (prop === 'then') return (res: (v: unknown) => unknown) => res(result())
        if (prop === 'maybeSingle' || prop === 'single') return () => Promise.resolve(((state.single = true), result()))
        return () => b
      },
    })
    return b
  }
  return { from: make } as any
}

describe('run sheet by job', () => {
  it('a siding job on a roofing company has an empty list', async () => {
    const sheet = await buildJobRunSheet(fakeAdmin('siding', [{ trade: 'siding', status: 'pending' }]), 'o1', 'j1')
    expect(sheet?.materialOrder).toEqual([])
  })
  it('a roofing job still has it', async () => {
    const sheet = await buildJobRunSheet(fakeAdmin('roofing', []), 'o1', 'j1')
    expect(sheet?.materialOrder.map((i) => i.key)).toContain('field_shingles')
  })
})

describe('one value for every screen', () => {
  it('a siding job with a Roofing crew has it', async () => {
    const sheet = await buildJobRunSheet(fakeAdmin('siding', [{ trade: 'siding', status: 'pending' }, { trade: 'roofing', status: 'pending' }]), 'o1', 'j1')
    expect(sheet?.roofWork).toBe(true)
    expect(sheet?.materialOrder.map((i) => i.key)).toContain('field_shingles')
    expect(sheet?.photoChecklist).toContain('Flashings + pipe boots')
  })
  it('a roofing job whose roof crew was removed does not', async () => {
    const sheet = await buildJobRunSheet(fakeAdmin('roofing', [{ trade: 'roofing', status: 'cancelled' }, { trade: 'siding', status: 'pending' }]), 'o1', 'j1')
    expect(sheet?.roofWork).toBe(false)
    expect(sheet?.materialOrder).toEqual([])
    expect(sheet?.photoChecklist).not.toContain('Flashings + pipe boots')
    expect(jobPacketPhotoChecklist(false)).not.toContain('Pipe boots')
  })
})
