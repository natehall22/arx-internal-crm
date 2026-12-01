/**
 * Server side of lib/payment-options.ts: the company's payment choices (profile + Insurance feature + whether the database
 * already accepts the newer values). The payments API hands these to the form and checks every payment against them.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { loadOrgProfile } from '@/lib/org-profile'
import { getOrgFeatures } from '@/lib/org-features-server'
import { paymentOptionsFor, type PaymentOptions } from '@/lib/payment-options'

let readyCached = false

/**
 * True once migration 202612010150 is applied (it creates `payment_types_ready()` in the same file as the widened checks).
 * A "yes" is remembered for the life of the server; a "no" is asked again, so applying the migration needs no deploy.
 */
export async function paymentTypesReady(admin: SupabaseClient): Promise<boolean> {
  if (readyCached) return true
  const { data, error } = await admin.rpc('payment_types_ready')
  if (error || data !== true) return false
  readyCached = true
  return true
}

export async function loadPaymentOptions(admin: SupabaseClient, orgId: string): Promise<PaymentOptions> {
  const [profile, features, extended] = await Promise.all([loadOrgProfile(admin, orgId), getOrgFeatures(orgId), paymentTypesReady(admin)])
  return paymentOptionsFor({ profileId: profile.id, insuranceOn: features.insurance, extended })
}
