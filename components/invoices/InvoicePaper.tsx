import CompanyMark from '@/components/CompanyMark'
import { INK, mix } from '@/lib/company-look'
import { telHref } from '@/lib/format'
import type { InvoicePaperView } from '@/lib/invoice-paper'
import { PAID_COLORS, paperColors } from '@/lib/invoice-paper-colors'


/** Any text as a CSS string: every character but plain letters, digits and spaces is a code, so a company name cannot leave the quotes. */
export function cssString(s: string): string {
  return `"${Array.from(s).map((ch) => (/[A-Za-z0-9 ]/.test(ch) ? ch : `\\${ch.codePointAt(0)!.toString(16)} `)).join('')}"`
}

// Set as raw HTML below: React would escape the quotes, and the browser would drop the font rule.
const CSS = `
.inv { font-family: var(--font-inter, ui-sans-serif), ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, Arial, sans-serif; color: ${INK}; font-size: 14px; line-height: 1.5; min-height: 100vh; background: #f7f6f2; padding: 20px 16px 48px; -webkit-text-size-adjust: 100%; }
.inv * { box-sizing: border-box; }
.inv-bar { max-width: 816px; margin: 0 auto 12px; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.inv-page { position: relative; max-width: 816px; margin: 0 auto; background: #fff; border: 1px solid #e5e3dc; border-radius: 16px; padding: 56px; overflow-wrap: anywhere; }
.inv-head { display: flex; justify-content: space-between; align-items: flex-start; gap: 32px; }
.inv-from { min-width: 0; }
.inv-mark { margin-bottom: 14px; }
.inv-mark img { display: block; height: 60px; width: auto; max-width: 260px; object-fit: contain; object-position: left center; }
.inv-company { font-weight: 650; }
.inv-company-big { font-size: 24px; line-height: 1.25; font-weight: 700; letter-spacing: -0.015em; margin-bottom: 6px; }
.inv-lines { white-space: pre-line; text-wrap: pretty; }
.inv a { color: inherit; text-decoration: none; }
.inv-title { flex: none; max-width: 50%; text-align: right; }
.inv-title h1 { font-size: 32px; line-height: 1.15; font-weight: 700; letter-spacing: -0.025em; margin: 0; }
.inv-number { margin-top: 4px; font-size: 15px; font-weight: 600; }
.inv-panel { margin-top: 32px; border-radius: 14px; padding: 22px 26px; background: var(--inv-panel); border: 1px solid var(--inv-panel-line); display: grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap: 20px 40px; align-items: start; break-inside: avoid; }
.inv-label { font-size: 13px; line-height: 1.4; font-weight: 500; }
.inv-amount { font-size: 36px; line-height: 1.15; font-weight: 700; letter-spacing: -0.03em; margin-top: 2px; overflow-wrap: normal; }
.inv-facts { margin: 0; display: grid; grid-template-columns: 1fr 1fr; gap: 12px 20px; }
.inv-facts dd { margin: 0; font-weight: 650; }
.inv-paid { display: flex; align-items: center; gap: 12px; margin-top: 7px; color: ${PAID_COLORS.ink}; font-size: 30px; }
.inv-paid svg { flex: none; width: 32px; height: 32px; }
.inv-who { margin-top: 30px; display: grid; grid-template-columns: 1fr 1fr; gap: 24px 40px; break-inside: avoid; }
.inv h2 { font-size: 13px; line-height: 1.4; font-weight: 500; margin: 0 0 4px; break-after: avoid; }
.inv-strong { font-weight: 650; font-size: 15px; }
.inv-table { width: 100%; border-collapse: collapse; margin-top: 34px; }
.inv-table thead { display: table-header-group; }
.inv-table tr { break-inside: avoid; page-break-inside: avoid; }
.inv-table th { font-size: 13px; font-weight: 650; text-align: left; vertical-align: bottom; padding: 0 0 9px 20px; border-bottom: 2px solid var(--inv-rule); }
.inv-table td { padding: 13px 0 13px 20px; border-bottom: 1px solid #e5e3dc; vertical-align: top; }
.inv-table th:first-child, .inv-table td:first-child { padding-left: 0; width: 100%; }
.inv-table .inv-r { text-align: right; white-space: nowrap; }
.inv-table .inv-c { white-space: nowrap; }
.inv-item { font-weight: 550; }
.inv-table .inv-n, .inv-sum dd { font-variant-numeric: tabular-nums; }
.inv-small { display: none; }
.inv-table td.inv-amt { font-weight: 650; }
.inv-sums { margin-top: 12px; break-inside: avoid; page-break-inside: avoid; break-before: avoid; page-break-before: avoid; }
.inv-sums dl { margin: 0 0 0 auto; width: calc(50% - 20px); min-width: 300px; max-width: 100%; }
.inv-sum { display: flex; justify-content: space-between; gap: 20px; padding: 6px 0; }
.inv-sum dt { min-width: 0; }
.inv-sum dd { margin: 0; white-space: nowrap; }
.inv-sum-strong { font-weight: 650; }
.inv-sum-last { margin-top: 8px; padding: 13px 0 0; border-top: 2px solid var(--inv-rule); font-size: 20px; line-height: 1.3; font-weight: 700; letter-spacing: -0.015em; }
.inv-sum-last dd { font-variant-numeric: normal; }
.inv-note { margin-top: 32px; }
.inv-note p { margin: 0; white-space: pre-line; orphans: 3; widows: 3; }
.inv-warn { background: #fdf0cf; border: 1px solid #ecc865; border-radius: 12px; padding: 12px 16px; margin: 0 auto 12px; max-width: 816px; }
@media screen { .inv a:hover { text-decoration: underline; } }
@media screen and (max-width: 640px) {
  .inv { padding: 8px 10px 32px; font-size: 15px; }
  .inv-page { padding: 24px 18px 28px; border-radius: 14px; }
  .inv-head { flex-direction: column; gap: 10px; }
  .inv-mark { margin-bottom: 10px; }
  .inv-mark img { height: 52px; }
  .inv-title { text-align: left; max-width: 100%; display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; }
  .inv-title h1 { font-size: 26px; }
  .inv-number { margin-top: 0; }
  .inv-panel { grid-template-columns: minmax(0, 1fr); margin-top: 18px; padding: 18px; gap: 16px; }
  .inv-amount { font-size: 34px; }
  .inv-paid { font-size: 28px; }
  .inv-facts { grid-template-columns: 1fr 1fr; gap: 12px 16px; }
  .inv-who { grid-template-columns: minmax(0, 1fr); margin-top: 24px; gap: 20px; }
  .inv-facts { font-size: 14px; }
  .inv-contact { display: flex; flex-wrap: wrap; column-gap: 20px; }
  .inv-from a, .inv-who a { display: inline-flex; min-height: 44px; align-items: center; text-decoration: underline; text-underline-offset: 3px; }
  .inv-table { margin-top: 28px; }
  .inv-table, .inv-table tbody { display: block; }
  .inv-table thead tr, .inv-table tbody tr { display: flex; justify-content: space-between; gap: 16px; }
  .inv-table thead { display: block; }
  .inv-table thead tr { border-bottom: 2px solid var(--inv-rule); }
  .inv-table tbody tr { border-bottom: 1px solid #e5e3dc; }
  .inv-table th, .inv-table td { border: 0; padding-left: 0; }
  .inv-table th:first-child, .inv-table td:first-child { flex: 1; min-width: 0; width: auto; }
  .inv-table .inv-c { display: none; }
  .inv-small { display: block; }
  .inv-sums dl { width: 100%; min-width: 0; }
}
@media print {
  .inv, .inv * { -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  .inv { min-height: 0; background: #fff; padding: 0; font-size: 13px; line-height: 1.45; }
  .inv-page { max-width: none; border: 0; border-radius: 0; padding: 0 1px; } /* 1px: the sheet's edge would cut the panel's border */
  .inv-panel { margin-top: 22px; padding: 16px 22px; }
  .inv-amount { font-size: 32px; }
  .inv-paid { font-size: 28px; }
  .inv-who { margin-top: 20px; }
  .inv-table { margin-top: 24px; }
  .inv-table td { padding-top: 9px; padding-bottom: 9px; }
  .inv-sum { padding-top: 4px; padding-bottom: 4px; }
  .inv-sum-last { padding-top: 10px; }
  .inv-note { margin-top: 20px; }
  body:has(.inv) { page: invoice; }
}
`

/** A second sheet and the ones after it say whose invoice it is and "Page 2 of 3"; a one-page invoice has no number at all. */
function pageRules(view: InvoicePaperView): string {
  const font = 'font: 9pt Inter, Helvetica, Arial, sans-serif; color: ' + INK
  const who = [view.company.name, `Invoice ${view.number}`].filter(Boolean).join(' · ')
  return `@page invoice { size: letter; margin: 0.65in; @bottom-left { content: ${cssString(who)}; ${font}; } @bottom-right { content: "Page " counter(page) " of " counter(pages); ${font}; } }
@page invoice:first { @bottom-left { content: none; } @bottom-right { content: none; } }`
}

/** A ZIP code never sits alone on the next line. */
const keepZip = (s: string) => s.replace(/\b([A-Z]{2}) (\d{5})\b/g, '$1\u00a0$2')

const Paid = () => (
  <svg viewBox="0 0 32 32" aria-hidden="true"><circle cx="16" cy="16" r="16" fill={PAID_COLORS.solid} /><path d="M9.5 16.5l4.5 4.5 8.5-9.5" fill="none" stroke="#fff" strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" /></svg>
)

/**
 * THE invoice as paper: the one drawing behind Print / Save as PDF for a single invoice and a master invoice. The company's own logo
 * and color only, words always in ink. `tools` and `warning` are for the office and never print.
 */
export default function InvoicePaper({ view: v, logoHref, color, fixKey, tools, warning }: { view: InvoicePaperView; logoHref: string | null; color: string; fixKey?: string; tools?: React.ReactNode; warning?: string }) {
  const paid = v.kind === 'paid'
  const { rule, panel } = paperColors(color)
  const vars = { '--inv-rule': rule, '--inv-panel': paid ? PAID_COLORS.panel : panel, '--inv-panel-line': paid ? PAID_COLORS.line : mix(panel, rule, 0.16) } as React.CSSProperties
  const tel = telHref(v.company.phone)
  const phone = tel ? <a href={tel}>{v.company.phone}</a> : v.company.phone
  const email = v.company.email ? <a href={`mailto:${v.company.email}`}>{v.company.email}</a> : null
  const last = v.amounts ? v.columns.length - 1 : -1
  return (
    <div className="inv" data-light-only data-testid="invoice-paper" style={vars}>
      <style dangerouslySetInnerHTML={{ __html: CSS }} />
      {/* On its own: a browser that does not know page-number boxes drops only this. */}
      <style dangerouslySetInnerHTML={{ __html: pageRules(v) }} />
      {tools ? <div className="inv-bar no-print">{tools}</div> : null}
      {warning ? <div className="inv-warn no-print" role="status">{warning}</div> : null}
      <article className="inv-page">
        <header className="inv-head">
          <div className="inv-from">
            {logoHref ? <div className="inv-mark"><CompanyMark name={v.company.name} logoHref={logoHref} /></div> : null}
            <div className={logoHref ? 'inv-company' : 'inv-company-big'}>{v.company.name}</div>
            {v.company.address ? <div className="inv-lines">{keepZip(v.company.address)}</div> : null}
            <div className="inv-contact">{phone ? <div>{phone}</div> : null}{email ? <div>{email}</div> : null}</div>
          </div>
          <div className="inv-title">
            <h1>{v.title}</h1>{/* ui-ok: the title of a printed paper, not a page header */}
            <div className="inv-number">{v.number}</div>
          </div>
        </header>

        <section className="inv-panel" data-testid="invoice-headline">
          <div>
            <div className="inv-label">{v.headline.label}</div>
            {paid ? <div className="inv-amount inv-paid"><Paid />{v.headline.value}</div> : <div className="inv-amount" data-testid={v.kind === 'void' ? 'invoice-void-badge' : undefined}>{v.headline.value}</div>}
          </div>
          {v.facts.length > 0 ? <dl className="inv-facts">{v.facts.map((f) => <div key={f.label}><dt className="inv-label">{f.label}</dt><dd>{f.value}</dd></div>)}</dl> : null}
        </section>

        <section className="inv-who">
          <div>
            <h2>Bill to</h2>
            <div className="inv-strong">{v.billTo.name}</div>
            {v.billTo.lines.map((l) => <div key={l} className="inv-lines">{keepZip(l)}</div>)}
          </div>
          {v.pay ? (
            <div data-testid="invoice-pay">
              <h2>How to pay</h2>
              <div className="inv-strong">{v.pay.methods}</div>
              {v.pay.by ? <div>{v.pay.by}</div> : null}
              <div>Questions? Contact {v.pay.contact === v.company.phone ? phone : v.pay.contact === v.company.email ? email : v.pay.contact}</div>
            </div>
          ) : null}
        </section>

        <table className="inv-table">
          <thead><tr>{v.columns.map((c, i) => <th key={c} scope="col" className={i === last ? 'inv-r' : i > 0 ? 'inv-r inv-c' : undefined}>{c}</th>)}</tr></thead>
          <tbody>
            {v.rows.map((r) => (
              <tr key={r.id}>
                <td>
                  <div className="inv-item">{r.title}</div>
                  {r.sub ? <div className="inv-lines">{r.sub}</div> : null}
                  {r.small ? <div className="inv-small">{r.small}</div> : null}
                </td>
                {r.cells.map((c, i) => <td key={i} className={`inv-r inv-c${/[A-Za-z-]/.test(c) ? '' : ' inv-n'}`}>{c}</td>)}
                {v.amounts ? <td className="inv-r inv-n inv-amt">{r.amount}</td> : null}
              </tr>
            ))}
          </tbody>
        </table>

        <div className="inv-sums">
          <dl data-fix={fixKey}>
            {v.totals.map((t, i) => <div key={`${i}-${t.label}`} className={`inv-sum${t.strong ? ' inv-sum-strong' : ''}`}><dt>{t.label}</dt><dd>{t.value}</dd></div>)}
            <div className="inv-sum inv-sum-last" data-testid={v.kind === 'void' ? 'invoice-void' : 'invoice-balance'} style={paid ? { borderColor: PAID_COLORS.solid } : undefined}><dt>{v.balance.label}</dt><dd style={paid ? { color: PAID_COLORS.ink } : undefined}>{v.balance.value}</dd></div>
          </dl>
        </div>

        {v.note ? <section className="inv-note"><h2>{v.note.label}</h2><p>{v.note.text}</p></section> : null}
      </article>
    </div>
  )
}
