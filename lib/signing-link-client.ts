import { clientLinkBase } from '@/lib/app-url'
import { toast } from '@/components/ui/toast'

/**
 * Copy a still-waiting document's signing link (contract or change order) to the clipboard. The ONE copy for every
 * "Copy link" button; the server opens the token (old plaintext or encrypted) via GET /api/signing-link/<kind>/<id>.
 */
export async function copySigningLink(kind: 'contract' | 'change-order', id: string): Promise<void> {
  try {
    const res = await fetch(`/api/signing-link/${kind}/${id}`, { cache: 'no-store' })
    const data = await res.json().catch(() => ({}))
    if (!res.ok || typeof data.path !== 'string') throw new Error('This link is no longer available')
    await navigator.clipboard.writeText(`${clientLinkBase()}${data.path}`)
    toast.success('Signing link copied')
  } catch (e) {
    toast.error(e instanceof Error ? e.message : 'Could not copy the link')
  }
}
