import { render, screen, fireEvent, act } from '@testing-library/react'

import { OrderRow } from '@/components/ops/MaterialsOrderCard'
import { buildMaterialsOrderList } from '@/lib/materials-order-list'
import {
  applyMaterialOrderOverrides,
  materialQtyDiffers,
  materialQtyForEdit,
  type JobMaterialOrderOverrideRow,
} from '@/lib/materials-order-overrides'

jest.mock('@/components/ui/toast', () => ({ toast: { success: jest.fn(), error: jest.fn() } }))

const linear = {
  ridges_lf: 40, valleys_lf: 30, hips_lf: null, eaves_lf: 120, rakes_lf: 48,
  flashing_lf: null, step_flashing_lf: 20, wall_flashing_lf: null, drip_edge_lf: null,
}
const build = () => buildMaterialsOrderList({ totalSquaresWithWaste: 20, linear, penetrationCount: 3 })
const row = (item_key: string, qty_text: string | null, note: string | null): JobMaterialOrderOverrideRow => ({
  id: 'o1', job_id: 'j1', item_key, qty_text, excluded: false, note, updated_by: null, updated_at: '2026-12-08T00:00:00Z',
})

describe('quantity is just the amount', () => {
  it('pipe boots qty is the bare count, the source moves to detail', () => {
    const boots = build().find((i) => i.key === 'pipe_boots')!
    expect(boots.qty).toBe('3')
    expect(boots.detail).toBe('From the measurement')
  })
  it('no qty carries "if needed", "(from measure)" or a tilde', () => {
    for (const i of build()) expect(i.qty ?? '').not.toMatch(/if needed|from measure|\(|~/i)
  })
  it('the "if needed" words are in the detail of the lines that had them', () => {
    const byKey = Object.fromEntries(build().map((i) => [i.key, i]))
    expect(byKey.ice_water_valleys.detail).toMatch(/^If needed/)
    expect(byKey.drip_edge.detail).toMatch(/^If needed/)
    expect(byKey.step_flashing.detail).toMatch(/^Approximate count/)
  })
  it('keeps the shingle and vent text the supplier parsers read', () => {
    const byKey = Object.fromEntries(build().map((i) => [i.key, i]))
    expect(byKey.field_shingles.qty).toMatch(/\d+ bundles/)
    expect(byKey.ridge_vent.qty).toMatch(/LF · \d+ pieces/)
  })
})

describe('prefill strip', () => {
  it('drops words and brackets, keeps the amount', () => {
    expect(materialQtyForEdit('3 (from measure)')).toBe('3')
    expect(materialQtyForEdit('6 rolls if needed')).toBe('6 rolls')
    expect(materialQtyForEdit('~48 pieces')).toBe('48 pieces')
    expect(materialQtyForEdit('20.0 sq · 58 bundles')).toBe('20.0 sq · 58 bundles')
    expect(materialQtyForEdit(null)).toBe('')
  })
})

describe('edited only when the amount differs', () => {
  it('differs', () => {
    expect(materialQtyDiffers('4', '3')).toBe(true)
    expect(materialQtyDiffers('20 sq · 60 bundles', '20 sq · 58 bundles')).toBe(true)
  })
  it('same amount', () => {
    expect(materialQtyDiffers('3 (from measure)', '3')).toBe(false)
    expect(materialQtyDiffers('3', '3')).toBe(false)
    expect(materialQtyDiffers('20', '20.0 sq · 58 bundles')).toBe(false)
    expect(materialQtyDiffers('', '3')).toBe(false)
  })

  it('Nathan\'s row (qty "3 (from measure)", note "4, 25 year") shows as not changed, note kept', () => {
    const [boots] = applyMaterialOrderOverrides(
      build().filter((i) => i.key === 'pipe_boots'),
      [row('pipe_boots', '3 (from measure)', '4, 25 year')]
    )
    expect(boots.qty).toBe('3')
    expect(boots.note).toBe('4, 25 year')
    expect(materialQtyDiffers(boots.qty, boots.computedQty)).toBe(false)
  })

  it('a real change is kept and flagged', () => {
    const [boots] = applyMaterialOrderOverrides(build().filter((i) => i.key === 'pipe_boots'), [row('pipe_boots', '4', null)])
    expect(boots.qty).toBe('4')
    expect(boots.isEdited).toBe(true)
    expect(materialQtyDiffers(boots.qty, boots.computedQty)).toBe(true)
  })

  it('a quantity override equal to the computed one is not an edit at all', () => {
    const [boots] = applyMaterialOrderOverrides(build().filter((i) => i.key === 'pipe_boots'), [row('pipe_boots', '3 (from measure)', null)])
    expect(boots.isEdited).toBe(false)
  })
})

describe('edit form', () => {
  const item = () =>
    applyMaterialOrderOverrides(build().filter((i) => i.key === 'pipe_boots'), [row('pipe_boots', '3 (from measure)', null)])[0]

  it('shows visible labels and prefills the amount only', () => {
    render(<OrderRow item={item()} saving={false} showExcluded={false} onSave={jest.fn()} />)
    fireEvent.click(screen.getByText('Edit'))
    expect(screen.getByText('How many')).toBeTruthy()
    expect(screen.getByText('Note for the supplier (optional)')).toBeTruthy()
    expect((screen.getByLabelText('How many') as HTMLInputElement).value).toBe('3')
  })

  it('a note-only save writes no quantity override', async () => {
    const onSave = jest.fn().mockResolvedValue(undefined)
    render(<OrderRow item={item()} saving={false} showExcluded={false} onSave={onSave} />)
    fireEvent.click(screen.getByText('Edit'))
    fireEvent.change(screen.getByLabelText('Note for the supplier (optional)'), { target: { value: '4, 25 year' } })
    await act(async () => {
      fireEvent.click(screen.getByText('Save'))
    })
    expect(onSave).toHaveBeenCalledWith('pipe_boots', expect.objectContaining({ qty_text: null, note: '4, 25 year' }))
  })

  it('no strikethrough on the card when the amount is unchanged', () => {
    const { container } = render(<OrderRow item={item()} saving={false} showExcluded={false} onSave={jest.fn()} />)
    expect(container.querySelector('.line-through')).toBeNull()
  })
})

describe('a user-typed bracket is kept (review L3)', () => {
  it('"4 rolls (2 extra)" differs from "4 rolls" and keeps its bracket in the box', () => {
    expect(materialQtyDiffers('4 rolls (2 extra)', '4 rolls')).toBe(true)
    expect(materialQtyForEdit('4 rolls (2 extra)')).toBe('4 rolls (2 extra)')
  })
  it('the CRM\'s own "(from measure)" still counts as the same amount', () => {
    expect(materialQtyDiffers('3 (from measure)', '3')).toBe(false)
  })
})

describe('Materials Order List opens closed (Nathan, 2026-12-09)', () => {
  it('starts collapsed; the header button expands it', () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const src: string = require('fs').readFileSync(require('path').join(process.cwd(), 'components/ops/MaterialsOrderCard.tsx'), 'utf8')
    expect(src).toMatch(/const \[expanded, setExpanded\] = useState\(false\)/)
  })
})
