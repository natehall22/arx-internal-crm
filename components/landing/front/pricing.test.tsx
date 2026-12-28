/** The public prices: the approved numbers, and never the old per-person ones. */
import fs from 'fs'
import path from 'path'

import { EVERYONE, PLANS } from './copy'
import { DOOR_TO_DOOR_LABEL, PLAN_LABELS } from '@/lib/plan-presets'

it('shows the approved plans, named as the plan switches name them', () => {
  expect(PLANS.map((p) => [p.name, p.price])).toEqual([[PLAN_LABELS.essentials, '$199'], [PLAN_LABELS.growth, '$399'], [DOOR_TO_DOOR_LABEL, '+$299']])
  expect(EVERYONE).toMatch(/Unlimited people/)
})

it('no per-person price or old startup fee is left on the new page', () => {
  const dir = path.join(process.cwd(), 'components/landing/front')
  for (const f of ['FrontPage.tsx', 'copy.ts', 'WalkthroughForm.tsx']) expect(fs.readFileSync(path.join(dir, f), 'utf8')).not.toMatch(/\$35\b|\$1,200|per person|per seat/)
})
