/** "Create another lead" never keeps the last category unseen: the folded summary names it and the reset clears it. */
import { readFileSync } from 'fs'
import { join } from 'path'

const form = readFileSync(join(process.cwd(), 'components/LeadFormWithReferral.tsx'), 'utf8')

it('names the category in the folded summary', () => {
  expect(form).toContain("categories.find((c) => c.slug === category)?.label ?? 'No category'")
})
it('clears it for the next lead', () => {
  const reset = form.slice(form.indexOf('const startAnotherLead'), form.indexOf('const selectedScheduleLabel'))
  expect(reset).toContain('setCategory(null)')
})
