'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'

import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/field'
import { FileDropZone } from '@/components/ui/file-drop-zone'

interface ContractUploadProps {
  opportunityId: string
  /** The accepted quote's price, when there is one. */
  defaultPrice?: number | null
  /** The contract is saved but its job was never made: offer to finish, not to upload again. */
  unfinished?: boolean
}

export default function ContractUpload({ opportunityId, defaultPrice = null, unfinished = false }: ContractUploadProps) {
  const router = useRouter()
  const [file, setFile] = useState<File | null>(null)
  const [price, setPrice] = useState(defaultPrice && defaultPrice > 0 ? String(defaultPrice) : '')
  const [saving, setSaving] = useState(false)
  // The contract was saved but the job was not: the next tap finishes it without the file.
  const [finishing, setFinishing] = useState(unfinished)
  const [error, setError] = useState<string | null>(null)
  const [done, setDone] = useState<string | null>(null)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (saving || done) return
    setError(null)
    if (!finishing) {
      if (!file) return setError('Choose the signed contract first.')
      if (!(Number(price) > 0)) return setError('Type the contract price from the signed contract.')
    }
    setSaving(true)
    try {
      const formData = new FormData()
      if (!finishing && file) formData.append('signed_contract', file)
      formData.append('contract_price', price)
      const response = await fetch(`/api/opportunities/${opportunityId}/contract`, { method: 'POST', body: formData })
      const data = await response.json().catch(() => ({}))
      if (!response.ok) {
        if (data.code === 'not_finished') setFinishing(true)
        throw new Error(data.error || 'Failed to upload contract')
      }
      setDone(data.message || 'Contract uploaded.')
      setTimeout(() => router.push(`/projects/${data.projectId}`), 1500)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to upload contract')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card className="mb-6" data-testid="contract-upload">
      <CardHeader className="block">
        <CardTitle>Signed contract</CardTitle>
        <CardDescription className="mt-1 text-ink">
          {finishing ? 'The contract is saved, but its job was not created yet.' : 'Signed on paper or somewhere else? Upload it here to win the deal and create the job.'}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={handleSubmit} noValidate className="space-y-4">
          {!finishing && (
            <>
              <FileDropZone
                accept=".pdf,.doc,.docx,.png,.jpg,.jpeg"
                multiple={false}
                disabled={saving || !!done}
                label={file ? `${file.name} (tap to change)` : 'Drop the signed contract here or tap to choose'}
                hint="PDF, Word or photo"
                className="[&_button]:break-words [&_span]:max-w-full"
                onFiles={(files) => setFile(files[0] ?? null)}
              />
              <label className="block text-ui-base font-semibold text-ink">
                Contract price
                <Input type="number" inputMode="decimal" min="0" step="0.01" placeholder="0.00" value={price} disabled={saving || !!done} onChange={(e) => setPrice(e.target.value)} className="mt-1 font-normal sm:max-w-xs" />
                <span className="mt-1 block text-ui-sm font-normal text-ink">The full amount on the signed contract, tax included.</span>
              </label>
            </>
          )}
          {error && <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p>}
          {done && <p role="status" className="text-ui-base font-semibold text-ink">{done}</p>}
          <Button type="submit" size="lg" loading={saving} disabled={!!done} className="w-full sm:w-auto">
            {saving ? 'Saving…' : finishing ? 'Create the job' : 'Upload and create job'}
          </Button>
        </form>
      </CardContent>
    </Card>
  )
}
