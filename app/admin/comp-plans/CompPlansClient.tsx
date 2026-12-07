'use client'

/**
 * Comp plans in one section (Nathan, 2026-12-07: "Wouldn't just making one section for plans be easier?").
 * One card per plan: what it pays (Own sales, Team override, Hourly, …) and People on this plan, with Add person / End
 * inside the card. Old (turned-off) plans sit collapsed at the bottom. Company rates, the default plan by role and the
 * per-job changes stay reachable below. Every company sees the same screen; a company's own role names are its setting
 * (orgs.settings.compPlanRoles), never a code branch.
 *
 * Reads: GET /api/admin/data?resource=comp_plans. Writes: only through the existing tools (see PlanEditor / PeopleSheets).
 * The card model is lib/comp-plan-cards.ts (pure; reads the same rows payroll reads, decides nobody's pay).
 */
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'

import CompanyCommissionRatesCard from '@/components/admin/CompanyCommissionRatesCard'
import DefaultPlansCard from '@/components/admin/DefaultPlansCard'
import PerJobOverridesCard from '@/components/admin/PerJobOverridesCard'
import SettingsBackLink from '@/components/admin/SettingsBackLink'
import { AddPersonSheet, allUndoable, EndPersonSheet, UndoRateSheet, type SheetManagerLink, type SheetUser } from '@/components/admin/comp-plans/PeopleSheets'
import PlanEditor, { laneWords, type EditorPlan } from '@/components/admin/comp-plans/PlanEditor'
import Nav from '@/components/Nav'
import { Button } from '@/components/ui/button'
import { PageHeader } from '@/components/ui/page-header'
import { useOrgFeatures } from '@/hooks/useOrgFeatures'
import {
  buildPlanCards,
  inactiveDefaultWarnings,
  shortDate,
  type CardDefault,
  type CardOverlayAssignment,
  type CardOverlayVersion,
  type CardPerson,
  type CardPrimaryAssignment,
  type PlanCard,
  type TeamLane,
} from '@/lib/comp-plan-cards'
import { compPlanRoleLabelFor, compPlanRoleOptionsFor, type CompPlanRoleSetting } from '@/lib/comp-plan-roles'
import { KNOWN_COMP_PLAN_UNIT_TYPES } from '@/lib/comp-plan-unit-types'
import { eligibleOverrideManagerIds } from '@/lib/management-override-admin'
import { hasFieldCrews } from '@/lib/role-presets'

type Data = {
  compPlans: EditorPlan[]
  userAssignments: CardPrimaryAssignment[]
  managementOverlayAssignments: CardOverlayAssignment[]
  managementOverlayVersions: CardOverlayVersion[]
  managerAssignments: SheetManagerLink[]
  users: Array<SheetUser & { is_test_account?: boolean | null }>
  defaults: CardDefault[]
  today: string
  roleSetting: CompPlanRoleSetting
}

export default function CompPlansClient() {
  const router = useRouter()
  const features = useOrgFeatures()
  const setterLane = features.canvassing
  const [data, setData] = useState<Data | null>(null)
  const [loadError, setLoadError] = useState(false)
  const [editor, setEditor] = useState<{ plan: EditorPlan | null; key: number } | null>(null)
  const [adding, setAdding] = useState<{ card: PlanCard; person?: CardPerson } | null>(null)
  const [undoRate, setUndoRate] = useState<{ card: PlanCard; lane: TeamLane } | null>(null)
  const [ending, setEnding] = useState<{ card: PlanCard; person: CardPerson } | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/data?resource=comp_plans')
      if (res.status === 401) return router.push('/login')
      if (res.status === 403) return router.push('/dashboard')
      if (!res.ok) throw new Error('load')
      const json = await res.json()
      setData({
        compPlans: json.compPlans ?? [],
        userAssignments: json.userAssignments ?? [],
        managementOverlayAssignments: json.managementOverlayAssignments ?? [],
        managementOverlayVersions: json.managementOverlayVersions ?? [],
        managerAssignments: json.managerAssignments ?? [],
        users: json.users ?? [],
        defaults: json.defaults ?? [],
        today: json.today,
        roleSetting: json.roleSetting ?? null,
      })
      setLoadError(false)
    } catch {
      setLoadError(true)
    }
  }, [router])

  useEffect(() => {
    void load()
  }, [load])

  const roleOptions = useMemo(
    () => compPlanRoleOptionsFor({ canvassing: features.canvassing, fieldCrews: hasFieldCrews(features), setting: data?.roleSetting }),
    [features, data?.roleSetting]
  )
  const roleLabel = useCallback((role: string) => compPlanRoleLabelFor(role, data?.roleSetting), [data?.roleSetting])

  const cards = useMemo(() => {
    if (!data) return null
    return buildPlanCards({
      plans: data.compPlans,
      primary: data.userAssignments,
      overlays: data.managementOverlayAssignments,
      overlayVersions: data.managementOverlayVersions,
      users: data.users,
      defaults: data.defaults,
      today: data.today,
      managersToday: eligibleOverrideManagerIds({ managerAssignments: data.managerAssignments, activeUserIds: new Set(data.users.map((u) => u.id)), onDate: data.today }),
      lanesInUse: setterLane ? ['closer', 'setter'] : ['closer'],
    })
  }, [data, setterLane])

  const currentPlanByUser = useMemo(() => {
    const out = new Map<string, string>()
    if (!data) return out
    const names = new Map(data.compPlans.map((p) => [p.id, p.name]))
    for (const a of data.userAssignments) {
      if (a.effective_from <= data.today && (a.effective_to === null || a.effective_to >= data.today)) out.set(a.user_id, names.get(a.comp_plan_id) ?? 'a plan')
    }
    return out
  }, [data])

  const unitOptions = useMemo(
    () => KNOWN_COMP_PLAN_UNIT_TYPES.filter((u) => (u !== 'square' && u !== 'kw') || features.squaresPricing).filter((u) => u !== 'sit' || setterLane),
    [features.squaresPricing, setterLane]
  )

  const done = () => {
    setEditor(null)
    setAdding(null)
    setEnding(null)
    setUndoRate(null)
    void load()
  }

  if (!data || !cards) {
    return (
      <div className="min-h-screen bg-gray-50">
        <Nav />
        <main className="mx-auto max-w-5xl px-4 py-6">
          {loadError ? (
            <div className="flex flex-col items-start gap-3">
              <p className="text-ui-base font-semibold text-red-900">Could not load the plans.</p>
              <Button variant="secondary" onClick={() => void load()}>Try again</Button>
            </div>
          ) : (
            <p className="text-ui-base text-ink">Loading…</p>
          )}
        </main>
      </div>
    )
  }

  const defaultWarnings = inactiveDefaultWarnings(data.compPlans, data.defaults, data.today)
  const planById = new Map(data.compPlans.map((p) => [p.id, p]))
  const editorTeam = editor?.plan ? [...cards.active, ...cards.old].find((c) => c.id === editor.plan!.id)?.team ?? [] : []
  const editorPeople = editor?.plan ? [...cards.active, ...cards.old].find((c) => c.id === editor.plan!.id)?.people.length ?? 0 : 0

  const renderCard = (card: PlanCard) => (
    <PlanCardView
      key={card.id}
      card={card}
      today={data.today}
      setterLane={setterLane}
      roleLabel={roleLabel}
      onEdit={() => setEditor({ plan: planById.get(card.id) ?? null, key: Date.now() })}
      onAdd={(person) => setAdding({ card, person })}
      onEnd={(person) => setEnding({ card, person })}
      onUndoRate={(lane) => setUndoRate({ card, lane })}
    />
  )

  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <main className="mx-auto max-w-5xl px-4 py-6">
        <div className="mb-4">
          <SettingsBackLink />
        </div>
        <PageHeader title="Compensation plans" primary={<Button onClick={() => setEditor({ plan: null, key: Date.now() })}>New plan</Button>} />

        {defaultWarnings.length > 0 && (
          <p className="mb-4 rounded-ui border border-red-300 bg-red-50 px-4 py-3 text-ui-base font-semibold text-red-900" role="alert">
            {defaultWarnings.map((w) => `The default plan for ${roleLabel(w.role)} is "${w.planName}", which is turned off.`).join(' ')} Pick an active default under Default plan by role.
          </p>
        )}

        <section aria-label="Plans" className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          {cards.active.map(renderCard)}
          {cards.active.length === 0 && <p className="text-ui-base text-ink">No plans yet. Tap New plan to make one.</p>}
        </section>

        <div className="mt-8">
          {setterLane && <CompanyCommissionRatesCard />}
          <DefaultPlansCard roleOptions={roleOptions} roleLabel={roleLabel} />
          <details className="mb-6 rounded-ui border border-gray-200 bg-white">
            <summary className="flex min-h-tap cursor-pointer items-center px-4 text-ui-base font-semibold text-ink">Per-job pay changes</summary>
            <div className="px-2 pb-2">
              <PerJobOverridesCard />
            </div>
          </details>
          {cards.old.length > 0 && (
            <details className="rounded-ui border border-gray-200 bg-white">
              <summary className="flex min-h-tap cursor-pointer items-center px-4 text-ui-base font-semibold text-ink">Old plans ({cards.old.length})</summary>
              <div className="grid grid-cols-1 gap-4 p-3 lg:grid-cols-2">{cards.old.map(renderCard)}</div>
            </details>
          )}
        </div>
      </main>

      {editor && (
        <PlanEditor
          key={editor.key}
          open
          plan={editor.plan}
          team={editorTeam}
          peopleCount={editorPeople}
          roleOptions={roleOptions}
          setterLane={setterLane}
          servicePlans={features.servicePlans}
          unitOptions={unitOptions}
          today={data.today}
          onClose={() => setEditor(null)}
          onSaved={done}
        />
      )}
      {adding && (
        <AddPersonSheet
          card={adding.card}
          person={adding.person}
          users={data.users}
          managerLinks={data.managerAssignments}
          currentPlanByUser={currentPlanByUser}
          roleLabel={roleLabel}
          setterLane={setterLane}
          today={data.today}
          onClose={() => setAdding(null)}
          onSaved={done}
        />
      )}
      {ending && (
        <EndPersonSheet card={ending.card} person={ending.person} setterLane={setterLane} today={data.today} onClose={() => setEnding(null)} onSaved={done} />
      )}
      {undoRate?.lane.change && (
        <UndoRateSheet card={undoRate.card} change={undoRate.lane.change} lane={undoRate.lane.lane} setterLane={setterLane} today={data.today} onClose={() => setUndoRate(null)} onSaved={done} />
      )}
    </div>
  )
}

function PlanCardView({
  card,
  today,
  setterLane,
  roleLabel,
  onEdit,
  onAdd,
  onEnd,
  onUndoRate,
}: {
  card: PlanCard
  today: string
  setterLane: boolean
  roleLabel: (role: string) => string
  onEdit: () => void
  onAdd: (person?: CardPerson) => void
  onEnd: (person: CardPerson) => void
  onUndoRate: (lane: TeamLane) => void
}) {
  const team = card.team.filter((t) => t.ratePercent !== null && (t.ratePercent > 0 || t.next || t.change))
  return (
    <article className="flex flex-col gap-3 rounded-ui border border-gray-200 bg-white p-4 sm:p-5" aria-label={card.name}>
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold text-ink">{card.name}</h2>
          {card.forRoles.length > 0 && <p className="text-ui-sm text-ink">For: {card.forRoles.map(roleLabel).join(', ')}</p>}
          {card.defaultFor.length > 0 && (
            <p className={`text-ui-sm ${card.isActive ? 'text-ink' : 'font-semibold text-red-900'}`}>
              Default plan for {card.defaultFor.map(roleLabel).join(', ')}{card.isActive ? '' : ' (turned off)'}
            </p>
          )}
        </div>
        <Button variant="secondary" size="sm" className="min-w-[5.5rem]" onClick={onEdit}>Edit</Button>
      </header>

      <dl className="divide-y divide-gray-200 rounded-ui border border-gray-200">
        {card.lines.map((l, i) => (
          <div key={`${l.label}-${i}`} className="grid grid-cols-[7.5rem_1fr] gap-2 px-3 py-2 text-ui-base">
            <dt className="font-semibold text-ink">{l.label}</dt>
            <dd className="text-ink">{l.value}</dd>
          </div>
        ))}
        {team.map((t) => (
          <div key={t.lane} className="grid grid-cols-[7.5rem_1fr] gap-2 px-3 py-2 text-ui-base">
            <dt className="font-semibold text-ink">Team override</dt>
            <dd className="text-ink">
              {t.ratePercent}% of {laneWords(t.lane, setterLane)}
              {t.next ? <span className="block text-ui-sm">{t.next.ratePercent}% from {shortDate(t.next.from, today)}</span> : null}
              {t.change && card.isActive ? (
                <Button variant="secondary" size="sm" className="mt-1 min-w-[8.5rem]" onClick={() => onUndoRate(t)}>
                  Undo {t.change.from === today ? 'today\u2019s' : 'scheduled'} change
                </Button>
              ) : null}
            </dd>
          </div>
        ))}
        {card.lines.length === 0 && team.length === 0 && (
          <div className="px-3 py-2 text-ui-base text-ink">Pays nothing yet. Tap Edit.</div>
        )}
      </dl>

      <div>
        <h3 className="text-ui-base font-semibold text-ink">People on this plan ({card.people.length})</h3>
        {card.people.length > 0 && (
          <ul className="mt-1 divide-y divide-gray-200">
            {card.people.map((p) => {
              const own = p.own
              const bits: string[] = []
              if (own?.kind === 'assigned') bits.push(own.scheduled ? `Starts ${shortDate(own.from, today)}` : `Since ${shortDate(own.from, today)}`)
              if (own?.kind === 'assigned' && own.to) bits.push(`ends ${shortDate(own.to, today)}`)
              if (own?.kind === 'assigned' && own.personalRate !== null) bits.push(`their own rate ${own.personalRate}%`)
              if (own?.kind === 'default') bits.push(`By default for ${roleLabel(own.role)}`)
              if (p.team.length > 0) {
                const t = p.team[0]
                bits.push(card.teamOnly ? (t.scheduled ? `Starts ${shortDate(t.from, today)}` : `Since ${shortDate(t.from, today)}`) : `+ team override${t.scheduled ? ` from ${shortDate(t.from, today)}` : ''}`)
                if (card.teamOnly && t.to) bits.push(`ends ${shortDate(t.to, today)}`)
              }
              const canEnd = own?.kind === 'assigned' || p.team.length > 0
              const undo = canEnd && allUndoable(p)
              const startedToday = (own?.kind === 'assigned' && own.from === today) || p.team.some((t) => t.from === today)
              const missing = card.isActive && p.missingTeam.length > 0
              return (
                <li key={p.userId} className="flex flex-col gap-2 py-2">
                  <div className="min-w-0">
                    <p className="text-ui-base font-semibold text-ink">{p.name}</p>
                    <p className="text-ui-sm text-ink">{bits.join(' · ')}</p>
                    {missing && <p className="text-ui-sm font-semibold text-ink">Team override not added</p>}
                  </div>
                  {(canEnd || missing) && (
                    <div className="grid grid-cols-2 gap-2">
                      {missing && (
                        <Button variant="secondary" size="sm" className="w-full" onClick={() => onAdd(p)}>Add team override</Button>
                      )}
                      {canEnd && (
                        <Button variant="secondary" size="sm" className={`w-full ${missing ? '' : 'col-start-2'}`} onClick={() => onEnd(p)}>
                          {undo ? (startedToday ? 'Undo' : 'Cancel') : 'End'}
                        </Button>
                      )}
                    </div>
                  )}
                </li>
              )
            })}
          </ul>
        )}
        {card.isActive && (
          <Button variant="secondary" className="mt-2 w-full" onClick={() => onAdd()}>Add person</Button>
        )}
      </div>
    </article>
  )
}
