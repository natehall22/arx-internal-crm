/**
 * @jest-environment jsdom
 */
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'

import FeedbackSteps, { STEP_PAUSE_MS, type FeedbackStep } from '@/components/inspection/FeedbackSteps'

const steps: FeedbackStep[] = ['outcome', 'call', 'claim', 'notes'].map((k) => ({ key: k, title: k, body: <p>{k} body</p>, ready: true }))

describe('visit feedback steps', () => {
  beforeEach(() => {
    jest.useFakeTimers({ now: new Date('2026-11-10T12:00:00Z') })
    window.scrollTo = jest.fn()
  })
  afterEach(() => {
    cleanup()
    jest.useRealTimers()
  })
  const at = () => screen.getByTestId('feedback-step').textContent
  const wait = () => act(() => void jest.advanceTimersByTime(STEP_PAUSE_MS))
  const tap = (name: string) => fireEvent.click(screen.getByRole('button', { name }))

  it('a double tap on every Next moves one question, never two', () => {
    render(<FeedbackSteps steps={steps} error={null} submitting={false} onSubmit={jest.fn()} />)
    for (const n of [2, 3, 4]) {
      wait()
      tap('Next')
      const second = screen.queryByRole('button', { name: 'Next' }) ?? screen.getByRole('button', { name: 'Submit feedback' })
      fireEvent.click(second)
      expect(at()).toBe(`${n} of 4`)
    }
  })

  it('a fast tap on arriving at the last question does not send; a later one sends once', () => {
    const onSubmit = jest.fn()
    render(<FeedbackSteps steps={steps} error={null} submitting={false} onSubmit={onSubmit} />)
    tap('Next')
    wait()
    tap('Next')
    wait()
    tap('Next')
    act(() => void jest.advanceTimersByTime(STEP_PAUSE_MS - 100))
    tap('Submit feedback')
    expect(onSubmit).not.toHaveBeenCalled()
    act(() => void jest.advanceTimersByTime(100))
    tap('Submit feedback')
    expect(onSubmit).toHaveBeenCalledTimes(1)
  })

  it('a double tap on Back goes back one', () => {
    render(<FeedbackSteps steps={steps} error={null} submitting={false} onSubmit={jest.fn()} />)
    tap('Next')
    wait()
    tap('Next')
    wait()
    tap('Back')
    tap('Back')
    expect(at()).toBe('2 of 4')
  })
})
