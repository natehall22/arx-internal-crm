/** @jest-environment node */
import { readFileSync } from 'fs'

import { FILE_EVENT_KEYS, isFileEvent } from '@/lib/customer-file/events'

describe('file events', () => {
  it('accepts only fixed kinds and keys', () => {
    expect(isFileEvent('section_open', 'job')).toBe(true)
    expect(isFileEvent('quick_action', 'remind')).toBe(true)
    expect(isFileEvent('section_open', 'Ashley Gaines')).toBe(false)
    expect(isFileEvent('page_view', 'job')).toBe(false)
  })
  it('the migration CHECK lists exactly these keys and stores no customer detail', () => {
    const sql = readFileSync('supabase/migrations/202612010170_file_events.sql', 'utf8')
    for (const k of FILE_EVENT_KEYS) expect(sql).toContain(`'${k}'`)
    expect(sql).not.toMatch(/customer_id|opportunity_id|job_id|\bbody\b/i)
  })
})
