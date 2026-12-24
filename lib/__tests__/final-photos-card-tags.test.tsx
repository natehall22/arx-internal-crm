import { fireEvent, render, screen } from '@testing-library/react'
import FinalPhotosCard from '@/components/ops/FinalPhotosCard'

jest.mock('@/lib/supabase/client', () => ({ createClientBrowser: () => ({}) }))
jest.mock('@/components/job/useJobPhotoQueue', () => ({ useJobPhotoQueue: () => ({ add: jest.fn() }) }))
jest.mock('@/components/job/PhotoQueueNotice', () => () => null)

beforeEach(() => {
  global.fetch = jest.fn(async () => ({ ok: true, json: async () => ({ photos: [] }) })) as unknown as typeof fetch
})

// With no crew rows the list follows the job's roof work (`loadJobRoofWork`), whatever its job_type says.
it.each([
  [true, true],
  [false, false],
])('no crews, roofWork %s: roof tags offered %s', async (roofWork, offered) => {
  render(<FinalPhotosCard jobId="j1" trades={[]} roofing roofWork={roofWork} />)
  fireEvent.click(await screen.findByRole('button', { name: 'Add photos' }))
  await screen.findByText(/No final photos yet/)
  expect(screen.queryByRole('option', { name: 'Pipe Boots' }) !== null).toBe(offered)
})
