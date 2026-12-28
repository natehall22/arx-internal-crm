'use client'

import { useEffect, useState } from 'react'

import { useOrgFeatures, useRoofingWord } from '@/hooks/useOrgFeatures'
import { creditSelectOptions, setSelfGenerated, type CreditPerson, type SaleCreditForm } from '@/lib/sale-credit-form'
import { creditLaneWords } from '@/lib/sale-credit-words'

/** A deal's stored sale credit and the people it can name, for the confirm step before a sale is sent or recorded. */
export function useSaleCredit(opportunityId: string | null) {
  const [credit, setCredit] = useState<SaleCreditForm | null>(null)
  const [canChange, setCanChange] = useState(true)
  const [users, setUsers] = useState<Array<{ id: string; full_name: string | null }>>([])
  const [people, setPeople] = useState<CreditPerson[]>([])
  const [loadedSetter, setLoadedSetter] = useState('')
  /** Nobody has said yet whether the closer found this customer: an unticked box is not an answer. */
  const [unanswered, setUnanswered] = useState(false)
  useEffect(() => {
    if (!opportunityId) return
    void Promise.all([
      fetch(`/api/opportunities/${opportunityId}/sale-credit`, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)),
      fetch('/api/users').then((r) => (r.ok ? r.json() : { users: [] })),
    ])
      .then(([c, u]) => {
        if (c) {
          setCredit({ closerUserId: c.closerUserId || '', setterUserId: c.setterUserId || '', isSelfGenerated: c.isSelfGenerated === true })
          setLoadedSetter(c.setterUserId || '')
          setUnanswered(c.isSelfGenerated == null)
          setPeople(c.people ?? [])
          setCanChange(c.canChange !== false)
        }
        setUsers(u?.users ?? [])
      })
      .catch(() => null)
  }, [opportunityId])
  return { credit, setCredit, canChange, users, people, loadedSetter, unanswered }
}

/** What the routes take (`confirmSaleCredit`): a self-generated sale names no setter. */
export const saleCreditBody = (c: SaleCreditForm) => ({ closerUserId: c.closerUserId, setterUserId: c.isSelfGenerated ? null : c.setterUserId || null, isSelfGenerated: c.isSelfGenerated })

const select = 'min-h-tap w-full rounded-ui border border-surface-line px-3 text-base text-ink disabled:bg-gray-200'

export function SaleCreditFields({ state, disabled = false }: { state: ReturnType<typeof useSaleCredit>; disabled?: boolean }) {
  const { canvassing, payroll } = useOrgFeatures()
  const words = creditLaneWords(canvassing)
  const rw = useRoofingWord()
  const { credit, setCredit, users, people, loadedSetter } = state
  const off = disabled || !state.canChange
  if (!credit) return null
  const setterId = credit.isSelfGenerated ? '' : credit.setterUserId
  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="font-semibold">{payroll ? 'Sale credit (what commission is paid on)' : 'Sale credit'}</legend>
      <select value={credit.closerUserId} disabled={off} onChange={(e) => setCredit({ ...credit, closerUserId: e.target.value })} aria-label={words.closer} className={select}>
        <option value="">{words.pickCloser}</option>
        {creditSelectOptions(users, credit.closerUserId, people).map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
      </select>
      {words.showSetter && (
        <>
          <select value={setterId} disabled={off || credit.isSelfGenerated} onChange={(e) => setCredit({ ...credit, setterUserId: e.target.value })} aria-label={rw('Setter', 'Field rep')} className={select}>
            <option value="">{rw('No setter', 'No field rep')}</option>
            {creditSelectOptions(users, setterId, people).map((u) => <option key={u.id} value={u.id}>{u.label}</option>)}
          </select>
          <label className="flex min-h-tap items-center gap-3">
            <input type="checkbox" className="h-5 w-5" checked={credit.isSelfGenerated} disabled={off} onChange={(e) => setCredit(setSelfGenerated(credit, e.target.checked, loadedSetter))} />
            <span>{rw('The closer found this customer themselves', 'The salesperson found this customer themselves')}</span>
          </label>
          {state.unanswered && !credit.isSelfGenerated && <p className="text-ui-sm text-ink">Not answered yet. Leaving it unchecked means no.</p>}
        </>
      )}
    </fieldset>
  )
}
