/** @jest-environment node */
/** The one-step phone hand-over: what the route's caller gets from each database answer. */
import { claimPhoneToken } from '@/lib/push-token-claim'

let answer: { data: unknown; error: { code?: string; message: string } | null }
const rpc = jest.fn(async () => answer)
jest.mock('@/lib/supabase/service', () => ({ createServiceClient: () => ({ rpc: (...a: unknown[]) => rpc(...(a as [])) }) }))
const phone = { userId: 'bob', orgId: 'lawn', deviceToken: 'f'.repeat(64), environment: 'production' }

it('done by the database: true, with the person and company from the session', async () => {
  answer = { data: true, error: null }
  expect(await claimPhoneToken(phone)).toBe(true)
  expect(rpc).toHaveBeenCalledWith('claim_phone_token', { p_user_id: 'bob', p_org_id: 'lawn', p_device_token: phone.deviceToken, p_environment: 'production' })
})
it('not applied yet, or no clear yes: false, so the two-step way runs', async () => {
  answer = { data: null, error: { code: 'PGRST202', message: 'Could not find the function public.claim_phone_token in the schema cache' } }
  expect(await claimPhoneToken(phone)).toBe(false)
  answer = { data: null, error: null }
  expect(await claimPhoneToken(phone)).toBe(false)
})
it('a real error is an error, never "not applied"', async () => {
  answer = { data: null, error: { code: '42501', message: 'permission denied for function claim_phone_token' } }
  await expect(claimPhoneToken(phone)).rejects.toThrow('permission denied')
})
