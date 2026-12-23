/** The confirm sheet starts with focus on Cancel in both layouts, so Enter never confirms (e.g. never spends prize points). */
import { act, render, screen } from '@testing-library/react'

import { ConfirmHost, confirmDialog } from '@/components/ui/confirm-dialog'

describe('confirm dialog focus', () => {
  it.each([
    ['stacked', true],
    ['side by side', false],
  ])('%s: Cancel has focus when it opens; the bold line shows', async (_n, stacked) => {
    render(<ConfirmHost />)
    let answer: Promise<boolean> = Promise.resolve(true)
    await act(async () => {
      answer = confirmDialog({ title: 'Request Yeti cup?', emphasis: '440 → 240 to spend after this', confirmLabel: 'Request', stacked })
    })
    expect(screen.getByText('440 → 240 to spend after this')).toBeTruthy()
    expect(document.activeElement?.textContent).toBe('Cancel')
    await act(async () => { (document.activeElement as HTMLButtonElement).click() })
    await expect(answer).resolves.toBe(false)
  })
})
