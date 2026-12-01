/** @jest-environment node */

describe('payment options wait for the database update', () => {
  it('offers the newer values only after payment_types_ready() answers true, and remembers a yes', async () => {
    const { paymentTypesReady } = await import('@/lib/payment-options-server')
    const no = { rpc: jest.fn().mockResolvedValue({ data: null, error: { message: 'missing' } }) } as never
    expect(await paymentTypesReady(no)).toBe(false)
    const yes = { rpc: jest.fn().mockResolvedValue({ data: true, error: null }) }
    expect(await paymentTypesReady(yes as never)).toBe(true)
    expect(await paymentTypesReady(no)).toBe(true)
    expect(yes.rpc).toHaveBeenCalledTimes(1)
  })
})
