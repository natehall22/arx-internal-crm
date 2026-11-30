import {
  CLAIM_STAGES,
  DEFAULT_STEP_RULES,
  HOMEOWNER_STAGE_WORDS,
  claimMoney,
  claimNeedsAttention,
  portalClaimVisible,
  claimQueueReasons,
  defaultClaimSettings,
  effectiveNextStep,
  packageFollowUpDue,
  parseClaimSettingsPatch,
  readClaimSettings,
} from '@/lib/insurance-claims/rules'

const settings = defaultClaimSettings()

describe('claim settings', () => {
  it('junk or nothing stored = the defaults', () => {
    expect(readClaimSettings(undefined)).toEqual(settings)
    expect(readClaimSettings('x')).toEqual(settings)
    expect(readClaimSettings({ steps: { claim_filed: { step: 5, days: -2 } }, packageReminderDays: 999 })).toEqual(settings)
  })
  it('an owner change is kept and the rest stay default', () => {
    const s = readClaimSettings({ steps: { claim_filed: { step: 'Call the carrier', days: 5 } }, packageReminderDays: 10 })
    expect(s.steps.claim_filed).toEqual({ step: 'Call the carrier', days: 5 })
    expect(s.steps.claim_approved).toEqual(DEFAULT_STEP_RULES.claim_approved)
    expect(s.packageReminderDays).toBe(10)
  })
  it('a save refuses unknown keys, unknown stages, bad days and a step with days but no words', () => {
    expect(parseClaimSettingsPatch({ nope: 1 })).toHaveProperty('error')
    expect(parseClaimSettingsPatch({ steps: { bogus: { step: 'x', days: 1 } } })).toHaveProperty('error')
    expect(parseClaimSettingsPatch({ steps: { claim_filed: { step: 'x', days: 91 } } })).toHaveProperty('error')
    expect(parseClaimSettingsPatch({ steps: { claim_filed: { step: '', days: 3 } } })).toHaveProperty('error')
    expect(parseClaimSettingsPatch({ packageReminderDays: -1 })).toHaveProperty('error')
    expect(parseClaimSettingsPatch({ steps: { claim_filed: { step: '', days: 0 } }, packageReminderDays: 0 })).toHaveProperty('set')
  })
})

describe('next step', () => {
  const base = { stage: 'claim_filed' as const, enteredOn: '2026-12-01', manual: null, settings }
  it('default step is due N days after the stage was entered', () => {
    const n = effectiveNextStep({ ...base, today: '2026-12-05' })
    expect(n).toMatchObject({ source: 'default', dueOn: '2026-12-08', state: 'upcoming' })
    expect(effectiveNextStep({ ...base, today: '2026-12-08' })?.state).toBe('due_today')
    expect(effectiveNextStep({ ...base, today: '2026-12-11' })).toMatchObject({ state: 'overdue', overdueDays: 3 })
  })
  it('a person step wins while it was written in this stage and is retired by a stage change', () => {
    const manual = { step: 'Call Dana', dueOn: '2026-12-03', setOn: '2026-12-02' }
    expect(effectiveNextStep({ ...base, manual, today: '2026-12-04' })).toMatchObject({ source: 'manual', state: 'overdue' })
    const old = { step: 'Call Dana', dueOn: '2026-11-20', setOn: '2026-11-18' }
    expect(effectiveNextStep({ ...base, manual: old, today: '2026-12-04' })?.source).toBe('default')
  })
  it('no known entry day invents no default; a finished claim has none; 0 days = none', () => {
    expect(effectiveNextStep({ ...base, enteredOn: null, today: '2026-12-05' })).toBeNull()
    expect(effectiveNextStep({ ...base, stage: 'fully_collected', today: '2026-12-05' })).toBeNull()
    const off = readClaimSettings({ steps: { claim_filed: { step: 'x', days: 0 } } })
    expect(effectiveNextStep({ ...base, settings: off, today: '2026-12-05' })).toBeNull()
  })
  it('works across a month boundary', () => {
    const n = effectiveNextStep({ ...base, enteredOn: '2026-12-28', today: '2027-01-02' })
    expect(n?.dueOn).toBe('2027-01-04')
  })
})

describe('depreciation package follow-up', () => {
  const i = { stage: 'depreciation_filed' as const, sentOn: '2026-12-01', followUpOn: null, everyDays: 7 }
  it('is due every N days until the depreciation is received', () => {
    expect(packageFollowUpDue({ ...i, today: '2026-12-07' }).due).toBe(false)
    expect(packageFollowUpDue({ ...i, today: '2026-12-08' })).toEqual({ due: true, daysSince: 7 })
    expect(packageFollowUpDue({ ...i, followUpOn: '2026-12-08', today: '2026-12-10' }).due).toBe(false)
    expect(packageFollowUpDue({ ...i, followUpOn: '2026-12-08', today: '2026-12-15' }).due).toBe(true)
    expect(packageFollowUpDue({ ...i, stage: 'depreciation_received', today: '2026-12-30' }).due).toBe(false)
    expect(packageFollowUpDue({ ...i, everyDays: 0, today: '2026-12-30' }).due).toBe(false)
    expect(packageFollowUpDue({ ...i, sentOn: null, today: '2026-12-30' }).due).toBe(false)
  })
})

describe('queue text is email-safe', () => {
  it('names stage words and day counts only, never the typed step', () => {
    const next = effectiveNextStep({ stage: 'claim_filed', enteredOn: '2026-12-01', manual: { step: 'Call Dana at 704-555-0100', dueOn: '2026-12-02', setOn: '2026-12-01' }, settings, today: '2026-12-05' })
    const text = claimQueueReasons({ stage: 'claim_filed', next, package: { due: true, daysSince: 9 } }).map((r) => r.text).join(' | ')
    expect(text).toContain('3 days late')
    expect(text).toContain('9 days ago')
    expect(text).not.toMatch(/Dana|704/)
  })
  it('nothing due = no reasons', () => {
    const next = effectiveNextStep({ stage: 'claim_filed', enteredOn: '2026-12-05', manual: null, settings, today: '2026-12-05' })
    expect(claimQueueReasons({ stage: 'claim_filed', next, package: { due: false, daysSince: 0 } })).toEqual([])
  })
})

describe('who owes what', () => {
  it('carrier owes ACV + supplement + final; homeowner owes the deductible; invoices replace expectations; void is ignored; collected owes nothing', () => {
    const m = claimMoney({ stage: 'acv_received', acvAmount: 8000, supplementAmount: 1500, depreciationAmount: 3000, deductibleCents: 100000, invoices: {} })
    expect(m.carrierOwedCents).toBe(1250000)
    expect(m.homeownerOwedCents).toBe(100000)
    const m2 = claimMoney({ stage: 'acv_received', acvAmount: 8000, supplementAmount: null, depreciationAmount: null, deductibleCents: 100000, invoices: { acv: { id: 'i', status: 'sent', totalCents: 800000, paidCents: 300000 }, deductible: { id: 'd', status: 'void', totalCents: 100000, paidCents: 0 } } })
    expect(m2.carrierOwedCents).toBe(500000)
    expect(m2.homeownerOwedCents).toBe(100000)
    expect(claimMoney({ stage: 'fully_collected', acvAmount: 8000, supplementAmount: 1, depreciationAmount: 1, deductibleCents: 5, invoices: {} })).toMatchObject({ carrierOwedCents: 0, homeownerOwedCents: 0 })
  })
})

describe('everything beyond the card is off by default', () => {
  it('next steps, the portal and the package are all off until an owner turns them on', () => {
    expect(readClaimSettings(undefined)).toMatchObject({ nextSteps: false, portalShowClaim: false, packageEnabled: false })
    expect(parseClaimSettingsPatch({ packageEnabled: true })).toEqual({ set: { packageEnabled: true } })
    expect(parseClaimSettingsPatch({ packageEnabled: 'yes' })).toHaveProperty('error')
  })
  it('collected and cancelled jobs, and finished jobs stuck at an early stage, need no chasing', () => {
    expect(claimNeedsAttention('collected', 'depreciation_filed')).toBe(false)
    expect(claimNeedsAttention('cancelled', 'claim_filed')).toBe(false)
    expect(claimNeedsAttention('complete', 'acv_received')).toBe(false)
    expect(claimNeedsAttention('complete', 'job_complete')).toBe(true)
    expect(claimNeedsAttention('scheduled', 'claim_filed')).toBe(true)
    expect(portalClaimVisible('complete', 'claim_approved')).toBe(false)
    expect(portalClaimVisible('collected', 'acv_received')).toBe(false)
    expect(portalClaimVisible('complete', 'job_complete')).toBe(true)
    expect(portalClaimVisible('sold', 'claim_filed')).toBe(true)
    expect(portalClaimVisible('on_hold', 'claim_filed')).toBe(false)
  })
})

describe('owed money follows THE collection rule', () => {
  const base = { stage: 'job_complete' as const, acvAmount: 8000, supplementAmount: 1500, depreciationAmount: 3000, deductibleCents: 100000, invoices: {} }
  it('a job paid in full owes nothing', () => {
    expect(claimMoney({ ...base, paidInFull: true })).toMatchObject({ carrierOwedCents: 0, homeownerOwedCents: 0 })
  })
  it('no combination of steps owes more than the job still has to collect (ACV, deductible, supplement, final order)', () => {
    const m = claimMoney({ ...base, remainingCents: 950000 })
    expect(m.rows.map((r) => [r.kind, r.owedCents])).toEqual([['acv', 800000], ['deductible', 100000], ['supplement', 50000], ['final', 0]])
    expect(m.carrierOwedCents + m.homeownerOwedCents).toBe(950000)
    expect(claimMoney({ ...base, remainingCents: 5000000 }).carrierOwedCents).toBe(800000 + 150000 + 300000)
    expect(claimMoney({ ...base, remainingCents: null }).carrierOwedCents).toBe(800000 + 150000 + 300000)
  })
})

describe('homeowner words', () => {
  it('every stage has plain words with no amounts, claim numbers or internal terms', () => {
    for (const s of CLAIM_STAGES) {
      const w = HOMEOWNER_STAGE_WORDS[s]
      expect(w.now.length).toBeGreaterThan(5)
      expect(`${w.now} ${w.next}`).not.toMatch(/\$|\d|ACV|supplement|deductible|depreciation|commission|invoice/i)
    }
  })
})
