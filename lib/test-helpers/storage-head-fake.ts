/**
 * Test stand-in for lib/storage-head.ts (which reads a stored file's first bytes over the network). A test sets
 * `FAKE_HEADS[path]` to the bytes a fake object really holds (missing = unreadable), then:
 *   jest.mock('@/lib/storage-head', () => jest.requireActual('@/lib/test-helpers/storage-head-fake').fakeStorageHead)
 * `checkStoredUpload` runs the real rule (lib/file-sniff.ts) on those bytes.
 */
import { sniffFileType, uploadContentAllowed, type UploadKind } from '@/lib/file-sniff'

export const FAKE_HEADS: Record<string, Uint8Array | null> = {}

export const fakeStorageHead = {
  readStorageHead: async (_a: unknown, _b: string, p: string) => FAKE_HEADS[p] ?? null,
  checkStoredUpload: async (_a: unknown, _b: string, p: string, kind: UploadKind, claimed?: string | null) => {
    const head = FAKE_HEADS[p]
    if (!head) return { ok: false as const, reason: 'unreadable' as const }
    const r = uploadContentAllowed(sniffFileType(head), kind, claimed)
    return r.ok ? r : { ok: false as const, reason: 'refused' as const }
  },
}

export function clearFakeHeads() {
  for (const k of Object.keys(FAKE_HEADS)) delete FAKE_HEADS[k]
}
