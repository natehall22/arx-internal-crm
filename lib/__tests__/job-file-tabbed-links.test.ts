/** @jest-environment node */
/**
 * The customer file around the tabbed job (source checks, as the page is a server component): having a job is not seeing
 * it, and links to papers go to the job's Files tab.
 */
import { readFileSync } from 'fs'

const src = readFileSync('components/customer-file/FileSinglePage.tsx', 'utf8')

it('the newest notes are left out only when the tabbed job page is what renders', () => {
  expect(src).toContain('const tabbedJob = inJob && !!ctx.job && !asksElsewhere')
  expect(src).toContain('{notes && !tabbedJob ? (')
  expect(src).not.toContain('notes && !ctx.job')
})

it('"All files" and an unsigned agreement go to the job’s Files tab', () => {
  expect(src).toContain('allHref={inJob && ctx.job ? `${base}/job?tab=files`')
  expect(src).toContain('href: onJob ? `${base}/job?tab=files`')
  expect(src).not.toContain('#sec-job')
})
