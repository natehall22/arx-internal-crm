'use client'

import { useRouter } from 'next/navigation'
import { useState } from 'react'

import CustomizePanel, { type CustomizeOffer } from '@/components/dashboard/CustomizePanel'
import DashboardCockpit, { type CockpitProps } from '@/components/dashboard/DashboardCockpit'

/**
 * The card dashboard's top: the cockpit, and — for the people who may change the company's card list (owners and admins) —
 * Customize dashboard on the page. It edits the SAME list as Settings → Dashboard settings (`orgs.settings.dashboardCards.cards`
 * through /api/admin/dashboard-cards): the whole company list, every role's cards included (each tagged with who sees it), so
 * saving here never drops a card someone else sees. Goals set in Settings are kept as they are.
 */
export type CompanyEditor = { layout: string[]; goals: Record<string, number | null>; offered: CustomizeOffer[]; custom: boolean }

export default function CompanyCockpit({ editor, ...cockpit }: Omit<CockpitProps, 'onCustomize' | 'customizing' | 'children'> & { editor: CompanyEditor | null }) {
  const router = useRouter()
  const [editing, setEditing] = useState(false)
  const [saved, setSaved] = useState<'saved' | 'reset' | null>(null)
  const byKey = new Map((editor?.offered ?? []).map((o) => [o.key, o]))
  const call = async (method: 'PUT' | 'DELETE', keys?: string[]): Promise<string | null> => {
    const r = await fetch('/api/admin/dashboard-cards', {
      method,
      headers: { 'Content-Type': 'application/json' },
      ...(method === 'PUT' ? { body: JSON.stringify({ cards: (keys ?? []).map((key) => ({ key, goal: editor?.goals[key] ?? null })) }) } : {}),
    })
    const d = await r.json().catch(() => ({}))
    return r.ok ? null : typeof d.error === 'string' ? d.error : 'Could not save. Try again.'
  }
  return (
    <>
      <DashboardCockpit {...cockpit} customizing={editing} onCustomize={editor ? () => { setSaved(null); setEditing(true) } : undefined}>
        {saved && !editing ? <p role="status" className="mb-3 text-sm font-semibold text-green-900">{saved === 'reset' ? 'Back to the standard cards.' : 'Saved. The dashboard is updated for everyone.'}</p> : null}
      </DashboardCockpit>
      {editing && editor ? (
        <CustomizePanel
          layout={editor.layout}
          offered={editor.offered}
          labelOf={(k) => byKey.get(k)?.label ?? k}
          tagOf={(k) => byKey.get(k)?.tag}
          intro="The company’s dashboard: each person sees the cards for their role, in this order. Goals stay as set in Settings → Dashboard settings."
          canReset={editor.custom}
          save={(keys) => (keys.length === 0 ? Promise.resolve('Keep at least one card.') : call('PUT', keys))}
          reset={() => call('DELETE')}
          onCancel={() => setEditing(false)}
          onDone={(kind) => { setEditing(false); setSaved(kind); router.refresh() }}
        />
      ) : null}
    </>
  )
}
