/**
 * The first bytes of a stored object, read with a ranged request through a short-lived signed link (a 50 MB photo is
 * never downloaded just to check its type). Server only. Null = could not be read.
 */
import type { SupabaseClient } from '@supabase/supabase-js'

import { SNIFF_BYTES, sniffFileType, uploadContentAllowed, type UploadKind } from '@/lib/file-sniff'

const READ_TIMEOUT_MS = 10_000

export async function readStorageHead(admin: SupabaseClient, bucket: string, path: string, bytes: number): Promise<Uint8Array | null> {
  try {
    const { data, error } = await admin.storage.from(bucket).createSignedUrl(path, 60)
    if (error || !data?.signedUrl) return null
    // The signal is a time limit AND keeps Next from sharing (splitting) the response between callers.
    const res = await fetch(data.signedUrl, { headers: { Range: `bytes=0-${bytes - 1}` }, cache: 'no-store', signal: AbortSignal.timeout(READ_TIMEOUT_MS) })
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
    // Never awaited: Next splits a response in two, and cancelling one half waits for the other half forever (every job
    // upload hung on "Uploading..." from 2026-12-22 to 2026-12-24).
    void reader.cancel().catch(() => undefined)
    return out.subarray(0, got)
  } catch {
    return null
  }
}

/**
 * Is a file that landed in storage allowed for this kind of upload (lib/file-sniff.ts `uploadContentAllowed`), judged from
 * its first bytes? 'unreadable' = couldn't read it right now (leave it, let the caller retry); 'refused' = the caller removes it.
 */
export async function checkStoredUpload(
  admin: SupabaseClient,
  bucket: string,
  path: string,
  kind: UploadKind,
  claimed?: string | null
): Promise<{ ok: true; mime: string } | { ok: false; reason: 'refused' | 'unreadable' }> {
  const head = await readStorageHead(admin, bucket, path, SNIFF_BYTES)
  if (!head) return { ok: false, reason: 'unreadable' }
  const r = uploadContentAllowed(sniffFileType(head), kind, claimed)
  return r.ok ? r : { ok: false, reason: 'refused' }
}
