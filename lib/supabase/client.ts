import { createClient as createSupabaseClient, type SupabaseClient } from '@supabase/supabase-js'

/**
 * The ONLY thing page JavaScript does with Supabase directly: put a file into storage with a signed upload token that a server
 * route just issued (`createSignedUploadUrl`). That needs no sign-in, which is why it works in the browser at all.
 *
 * The browser never holds the sign-in session (the session cookie is httpOnly, and no route hands the token to page
 * JavaScript, security audit M1), so a browser Supabase client is ALWAYS anonymous: every table read or write through it
 * fails (401 / "permission denied"). The general browser client (`createClientBrowser`) was removed 2026-12-23 after a dozen
 * screens were found silently broken that way (work orders, the commission card, Sold scope, the Team calendar...). Read and
 * write through a server route instead (requireAuthApi + permission gate + orgDb / service client).
 * Guard: `lib/__tests__/no-browser-db-calls.test.ts`.
 */
let storageClient: SupabaseClient | null = null

function anonStorageClient(): SupabaseClient {
  if (storageClient) return storageClient
  storageClient = createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY!, {
    auth: { autoRefreshToken: false, persistSession: false, detectSessionInUrl: false },
  })
  return storageClient
}

/** Upload a file to `bucket/path` with a signed upload token from a server route. */
export async function uploadToSignedUrl(
  bucket: string,
  path: string,
  token: string,
  body: Blob | File | ArrayBuffer,
  options?: { contentType?: string; upsert?: boolean }
): Promise<{ error: { message: string } | null }> {
  const { error } = await anonStorageClient().storage.from(bucket).uploadToSignedUrl(path, token, body, options)
  return { error: error ? { message: error.message } : null }
}
