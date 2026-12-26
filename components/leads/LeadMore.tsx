'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { confirmDialog } from '@/components/ui/confirm-dialog'
import { MoreMenu } from '@/components/ui/more-menu'
import { toast } from '@/components/ui/toast'

/**
 * The lead page's More menu: the two rare actions. "Create opportunity" is only for a lead whose deal was not made automatically (it
 * stays off when one is linked). "Delete lead" shows only to someone who may delete it; the server decides again.
 */
export default function LeadMore({ leadId, hasOpportunity, canDelete }: { leadId: string; hasOpportunity: boolean; canDelete: boolean }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)

  async function createDeal() {
    if (hasOpportunity || busy) return
    setBusy(true)
    try {
      const res = await fetch(`/api/leads/${leadId}/opportunity`, { method: 'POST', credentials: 'same-origin' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return void toast.error(typeof data.error === 'string' ? data.error : 'Could not create opportunity')
      router.refresh()
    } catch {
      toast.error('Could not create opportunity')
    } finally {
      setBusy(false)
    }
  }

  async function remove() {
    if (!(await confirmDialog({ title: 'Are you sure you want to delete this lead? This action cannot be undone.', destructive: true }))) return
    setBusy(true)
    try {
      const res = await fetch(`/api/leads/${leadId}`, { method: 'DELETE' })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return void toast.error(data.error || 'Failed to delete lead')
      router.push('/leads')
      router.refresh()
    } catch {
      toast.error('Failed to delete lead')
    } finally {
      setBusy(false)
    }
  }

  return (
    <MoreMenu
      items={[
        { key: 'create-deal', label: hasOpportunity ? 'Deal already linked' : 'Create opportunity from lead', disabled: hasOpportunity || busy, onSelect: () => void createDeal() },
        ...(canDelete ? [{ key: 'delete', label: 'Delete Lead', disabled: busy, onSelect: () => void remove() }] : []),
      ]}
    />
  )
}
