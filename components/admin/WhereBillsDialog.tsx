'use client'

import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Dialog, DialogContent } from '@/components/ui/dialog'
import { Field, Select } from '@/components/ui/field'
import type { MappingScreen } from '@/lib/quickbooks/mapping-screen'
import type { QbSettings } from '@/lib/quickbooks/mapping'
import { PRODUCT_NAME } from '@/lib/product'

export type WhereBills = { /** Null = QuickBooks could not be read right now. */ settings: QbSettings | null; accounts: MappingScreen['lists']['expenseAccounts'] }

/**
 * Before Trade bills goes on: does the company need to be asked where supplier bills are typed? Only when it is connected to QuickBooks and
 * has not already said "send bills" there. 'no' = turn it on without asking.
 */
export async function readWhereBills(): Promise<'no' | 'failed' | WhereBills> {
  const get = async <T,>(url: string): Promise<{ ok: boolean; data: T } | null> => fetch(url, { cache: 'no-store' }).then(async (r) => ({ ok: r.ok, data: (await r.json()) as T })).catch(() => null)
  const status = await get<{ status?: string; featureOn?: boolean }>('/api/admin/quickbooks')
  if (!status?.ok) return 'failed'
  if (!status.data.featureOn || (status.data.status !== 'connected' && status.data.status !== 'needs_reconnect')) return 'no'
  const map = await get<MappingScreen>('/api/admin/quickbooks/mapping')
  if (!map?.ok) return { settings: null, accounts: [] }
  const { settings, suggested, lists } = map.data
  if (settings.bills.enabled) return 'no'
  return { settings: { ...settings, bills: { ...settings.bills, expenseAccountId: settings.bills.expenseAccountId ?? suggested.bills?.expenseAccountId ?? null } }, accounts: lists.expenseAccounts }
}

/**
 * "Where do you enter supplier bills?" One answer, so no bill is typed twice or sent twice. Here = the QuickBooks setting for sending bills goes on
 * (the one that is there already) and Trade bills too. In QuickBooks = Trade bills stays off.
 */
export default function WhereBillsDialog({ ask, onHere, onQuickBooks, onClose }: { ask: WhereBills; /** Turn Trade bills on. */ onHere: () => Promise<void>; onQuickBooks: () => void; onClose: () => void }) {
  const [where, setWhere] = useState<'here' | 'quickbooks' | null>(null)
  const [account, setAccount] = useState(ask.settings?.bills.expenseAccountId ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    if (busy || !where) return
    if (where === 'quickbooks') return onQuickBooks()
    if (ask.settings && !account) return setError('Pick the QuickBooks account bills go under.')
    setBusy(true)
    setError(null)
    if (ask.settings) {
      const s = ask.settings
      // Already sending: it keeps sending, now with bills. Not started yet: "Start sending" stays the owner's own press.
      const res = await fetch('/api/admin/quickbooks/mapping', { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...s, bills: { ...s.bills, enabled: true, expenseAccountId: account }, ...(s.confirmedAt ? { confirm: true } : {}) }) }).catch(() => null)
      if (!res?.ok) {
        setBusy(false)
        return setError(((await res?.json().catch(() => null)) as { error?: string } | null)?.error ?? 'Could not save. Try again.')
      }
    }
    await onHere()
    setBusy(false)
  }
  const choice = (v: 'here' | 'quickbooks', title: string, text: string) => (
    <label className={`flex cursor-pointer items-start gap-3 rounded-box border p-3 ${where === v ? 'border-accent bg-accent-soft' : 'border-surface-line bg-surface hover:bg-inset'}`}>
      <input type="radio" name="where-bills" className="mt-0.5 h-5 w-5 shrink-0" checked={where === v} disabled={busy} onChange={() => { setWhere(v); setError(null) }} />
      <span className="text-ui-base text-ink"><strong className="block">{title}</strong>{text}</span>
    </label>
  )
  return (
    <Dialog open onOpenChange={(o) => { if (!o && !busy) onClose() }}>
      <DialogContent title="Where do you enter supplier bills?" showClose data-testid="where-bills">
        <p className="text-ui-base text-ink">Pick one place, so no bill is entered twice.</p>
        <div role="radiogroup" aria-label="Where do you enter supplier bills?" className="flex flex-col gap-2">
          {choice('here', 'Here', `Type each bill once in ${PRODUCT_NAME}. It goes to QuickBooks for you.`)}
          {choice('quickbooks', 'In QuickBooks', 'Keep entering bills there. Supplier bills stays off here.')}
        </div>
        {where === 'here' && ask.settings ? (
          <Field label="QuickBooks account for bills" hint="Your bookkeeper knows which one. It is often Job Materials or Cost of Goods Sold.">
            {(f) => <Select {...f} value={account} disabled={busy} onChange={(e) => { setAccount(e.target.value); setError(null) }}><option value="">Pick an account</option>{ask.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}</Select>}
          </Field>
        ) : null}
        {where === 'here' && !ask.settings ? <p className="text-ui-base text-ink">QuickBooks isn’t answering, so bills stay here for now. To send them, turn on sending bills in Settings, QuickBooks once it is connected again.</p> : null}
        {where === 'here' && ask.settings && !ask.settings.confirmedAt ? <p className="text-ui-base text-ink">Bills start going once you finish the QuickBooks setup in Settings.</p> : null}
        {error ? <p role="alert" className="text-ui-base font-semibold text-danger">{error}</p> : null}
        <Button loading={busy} disabled={!where} onClick={() => void save()}>{where === 'quickbooks' ? 'Keep Supplier bills off' : where === 'here' ? 'Turn on Supplier bills' : 'Save'}</Button>
      </DialogContent>
    </Dialog>
  )
}
