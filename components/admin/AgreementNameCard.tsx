'use client'

import { useState } from 'react'

import { Button, Card, CardContent, CardHeader, CardTitle, Input, toast } from '@/components/ui'
import { DEFAULT_AGREEMENT_NAME } from '@/lib/contracts/terms'
import { AGREEMENT_NAME_MAX, cleanAgreementName } from '@/lib/org-profile'

/**
 * Settings → Quotes & signing → Agreement name: the company's own name for its main signed agreement (lib/org-profile.ts
 * `t(profile, 'agreement')`). Owners only (the page and PATCH /api/admin/settings `agreement_name` both check).
 * Only new documents use it: a sent or signed agreement keeps the name it went out under (lib/signing/envelope.ts).
 */
export default function AgreementNameCard({ initialName, where }: { initialName: string; /** Where the name shows for THIS company (`agreementNameWhere`). */ where: string }) {
  const [saved, setSaved] = useState(initialName)
  const [name, setName] = useState(initialName)
  const [saving, setSaving] = useState(false)
  const typed = name.replace(/\s+/g, ' ').trim()
  const invalid = typed !== '' && typed !== DEFAULT_AGREEMENT_NAME && cleanAgreementName(typed) === null

  async function save(value: string) {
    setSaving(true)
    try {
      const res = await fetch('/api/admin/settings', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ type: 'agreement_name', name: value }) })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) return toast.error(data.error || 'Could not save')
      setSaved(data.name)
      setName(data.name)
      toast.success('Saved')
    } catch {
      toast.error('Could not save')
    } finally {
      setSaving(false)
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Agreement name</CardTitle>
      </CardHeader>
      <CardContent>
        <label htmlFor="agreement-name" className="block text-ui-sm text-ink">
          What you call the agreement customers sign. {where}{' '}
          Agreements already sent or signed keep the name they went out with.
        </label>
        <div className="mt-3 flex flex-col gap-3 sm:flex-row">
          <Input
            id="agreement-name"
            type="text"
            value={name}
            maxLength={AGREEMENT_NAME_MAX + 10}
            onChange={(e) => setName(e.target.value)}
            placeholder={DEFAULT_AGREEMENT_NAME}
            aria-invalid={invalid}
            aria-describedby="agreement-name-help"
            className="min-w-0"
          />
          <Button variant="primary" className="min-h-tap" loading={saving} disabled={invalid || typed === saved} onClick={() => void save(typed)}>
            Save
          </Button>
        </div>
        <p id="agreement-name-help" className="mt-2 text-ui-sm text-ink">
          {invalid ? `Use 3 to ${AGREEMENT_NAME_MAX} letters, numbers and spaces.` : `Example: Contractor Agreement. Leave blank for “${DEFAULT_AGREEMENT_NAME}”.`}
        </p>
        {saved !== DEFAULT_AGREEMENT_NAME ? (
          <Button variant="secondary" className="mt-3 min-h-tap" disabled={saving} onClick={() => void save('')}>
            Go back to “{DEFAULT_AGREEMENT_NAME}”
          </Button>
        ) : null}
      </CardContent>
    </Card>
  )
}
