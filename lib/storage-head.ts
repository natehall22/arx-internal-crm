/**
 * The first bytes of a stored object, read with a ranged request through a short-lived signed link (a 50 MB photo is
 * never downloaded just to check its type). Server only. Null = could not be read.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

export async function readStorageHead(admin: SupabaseClient, bucket: string, path: string, bytes: number): Promise<Uint8Array | null> {
  try {
    const { data, error } = await admin.storage.from(bucket).createSignedUrl(path, 60)
    if (error || !data?.signedUrl) return null
    const res = await fetch(data.signedUrl, { headers: { Range: `bytes=0-${bytes - 1}` }, cache: 'no-store' })
    if (!res.ok) return null
    // Read only what is needed, even if the store ignored the range, then drop the rest of the stream.
    const reader = res.body?.getReader()
    if (!reader) return new Uint8Array(await res.arrayBuffer()).subarray(0, bytes)
    const out = new Uint8Array(bytes)
    let got = 0
    while (got < bytes) {
      const { done, value } = await reader.read()
      if (done || !value) break
      const take = Math.min(value.length, bytes - got)
      out.set(value.subarray(0, take), got)
      got += take
    }
    await reader.cancel().catch(() => undefined)
    return out.subarray(0, got)
  } catch {
    return null
  }
}
