/**
 * The materials policy comes from the ONE per-request features read (features + stored profile), so a roofing company (ARX) and a
 * switched-off company cost no extra database read for it, and a roofing board never reads per-job tables.
 */
const mockState: { current: { features: { materialOrdering: boolean }; profileId: string | null } } = { current: { features: { materialOrdering: true }, profileId: 'roofing' } }
jest.mock('@/lib/org-features-server', () => ({
  isOrgFeatureOn: jest.fn(async () => mockState.current.features.materialOrdering),
  getOrgFeatureState: jest.fn(async () => mockState.current),
}))

import { loadMaterialsNeed, loadMaterialsPolicy } from '@/lib/job-materials-need'
import { jobHasMaterialsStep } from '@/lib/job-materials-state'
import { createFakeDb } from '@/lib/test-helpers/fake-db'

const jobs = [{ id: 'a', project_id: 'p', materials_status: 'not_ordered' }]

describe('materials policy reads', () => {
  it('roofing: policy answers always, from the shared features read, with NO database read; every job has the step', async () => {
    mockState.current = { features: { materialOrdering: true }, profileId: 'roofing' }
    const seen: string[] = []
    const db = createFakeDb({}, { onSelect: (t) => seen.push(t) })
    expect(await loadMaterialsPolicy(db.client as never, 'o')).toBe('always')
    const need = await loadMaterialsNeed(db.client as never, 'o', jobs)
    expect(jobHasMaterialsStep(need, 'a')).toBe(true)
    expect(seen).toEqual([])
  })

  it('switch off: off, no reads', async () => {
    mockState.current = { features: { materialOrdering: false }, profileId: 'lawn_landscape' }
    const seen: string[] = []
    const db = createFakeDb({}, { onSelect: (t) => seen.push(t) })
    expect(await loadMaterialsPolicy(db.client as never, 'o')).toBe('off')
    expect(jobHasMaterialsStep(await loadMaterialsNeed(db.client as never, 'o', jobs), 'a')).toBe(false)
    expect(seen).toEqual([])
  })

  it('non-roofing with the switch on: per job; an unreadable profile is treated as roofing (fail safe, step stays on)', async () => {
    mockState.current = { features: { materialOrdering: true }, profileId: 'lawn_landscape' }
    expect(await loadMaterialsPolicy({} as never, 'o')).toBe('per_job')
    mockState.current = { features: { materialOrdering: true }, profileId: null }
    expect(await loadMaterialsPolicy({} as never, 'o')).toBe('always')
  })
})
