import { createPanelGuard, panelUrl, parsePanelState, withoutPanelParams } from '@/lib/side-panel'

const params = (q: string) => new URLSearchParams(q)

describe('side panel URL state', () => {
  it('reads open and tab', () => {
    expect(parsePanelState(params('open=j1&tab=money'))).toEqual({ id: 'j1', tab: 'money' })
    expect(parsePanelState(params('tab=money'))).toEqual({ id: null, tab: null })
    expect(parsePanelState(params('open='))).toEqual({ id: null, tab: null })
    expect(parsePanelState(null)).toEqual({ id: null, tab: null })
  })

  it('opens, switches and closes without touching the other parameters', () => {
    expect(panelUrl('/ops', '?filter=stuck', { id: 'j1', tab: null })).toBe('/ops?filter=stuck&open=j1')
    expect(panelUrl('/ops', '?filter=stuck&open=j1&tab=money', { id: 'j2', tab: null })).toBe('/ops?filter=stuck&open=j2')
    expect(panelUrl('/ops', '?open=j1', { id: 'j1', tab: 'history' })).toBe('/ops?open=j1&tab=history')
    expect(panelUrl('/ops', '?open=j1&tab=money', { id: null, tab: 'money' })).toBe('/ops')
    expect(withoutPanelParams('view=inside_sales&open=d1&tab=notes')).toBe('view=inside_sales')
    expect(withoutPanelParams('open=d1')).toBe('')
  })
})

describe('unsaved-changes guard', () => {
  it('does not ask when nothing is unsaved', async () => {
    const ask = jest.fn(async () => false)
    const guard = createPanelGuard()
    guard.set('a', true)
    guard.set('a', false)
    expect(await guard.confirmLeave(ask)).toBe(true)
    expect(ask).not.toHaveBeenCalled()
  })

  it('stays on "keep editing" and still asks next time', async () => {
    const guard = createPanelGuard()
    guard.set('a', true)
    expect(await guard.confirmLeave(async () => false)).toBe(false)
    expect(guard.isDirty()).toBe(true)
  })

  it('leaves on "discard", once', async () => {
    const guard = createPanelGuard()
    guard.set('a', true)
    guard.set('b', true)
    expect(await guard.confirmLeave(async () => true)).toBe(true)
    expect(guard.isDirty()).toBe(false)
  })
})
