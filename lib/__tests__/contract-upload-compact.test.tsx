import { render, screen } from '@testing-library/react'

import ContractUpload from '@/components/ContractUpload'

jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }) }))
jest.mock('@/lib/supabase/client', () => ({ uploadToSignedUrl: jest.fn() }))

beforeAll(() => {
  global.fetch = jest.fn(async () => ({ ok: false, json: async () => ({}) })) as unknown as typeof fetch
})

const props = { opportunityId: 'opp-1', today: '2026-12-26', compact: true }

describe('the signed contract on the Customer File', () => {
  it('is one row only when nothing is on the deal yet', () => {
    render(<ContractUpload {...props} />)
    expect(screen.getByText('None yet')).toBeInTheDocument()
    expect(screen.getByText('Upload')).toBeInTheDocument()
  })

  it('a saved contract without its job never reads "None yet"', () => {
    render(<ContractUpload {...props} unfinished />)
    expect(screen.queryByText('None yet')).not.toBeInTheDocument()
    expect(screen.getByText('The contract is saved, but its job was not created yet.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create the job' })).toBeInTheDocument()
  })

  it('a file waiting for its price and credit never reads "None yet"', () => {
    render(<ContractUpload {...props} waitingFile="signed.pdf" />)
    expect(screen.queryByText('None yet')).not.toBeInTheDocument()
    expect(screen.getByText(/signed\.pdf is saved on this deal/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create the job' })).toBeInTheDocument()
  })
})
