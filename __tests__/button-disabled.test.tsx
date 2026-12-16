// Disabled buttons must stay readable: muted fill + dark ink text, never opacity (Nathan, 2026-12-15).
import { buttonVariants } from '@/components/ui/button'

const VARIANTS = ['primary', 'secondary', 'ghost', 'danger'] as const

describe('shared Button disabled look', () => {
  it.each(VARIANTS)('%s: dark ink text on a muted fill, no opacity, no light-gray text', (variant) => {
    const classes = buttonVariants({ variant }).split(/\s+/)
    const disabled = classes.filter((c) => c.startsWith('disabled:'))
    expect(disabled).toContain('disabled:text-ink')
    expect(disabled).toContain('disabled:bg-gray-200')
    expect(disabled).toContain('disabled:cursor-not-allowed')
    expect(disabled.some((c) => /opacity/.test(c))).toBe(false)
    expect(disabled.some((c) => /^disabled:text-(gray|slate|zinc|neutral|stone)-/.test(c))).toBe(false)
  })
})
