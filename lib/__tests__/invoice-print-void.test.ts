import { readFileSync } from 'fs'
import { join } from 'path'

const src = readFileSync(join(process.cwd(), 'app/invoices/[invoiceId]/print/page.tsx'), 'utf8')

describe('invoice print page, void invoice', () => {
  it('shows VOID instead of Balance Due and hides payment instructions', () => {
    expect(src).toContain("const isVoid = invoice.status === 'void'")
    expect(src).toContain('data-testid="invoice-void"')
    expect(src).toContain('{!isPaid && !isVoid && (')
    expect(src.indexOf('isVoid ? (')).toBeLessThan(src.indexOf('Balance Due'))
  })
})
