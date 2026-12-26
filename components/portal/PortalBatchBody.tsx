import { CUSTOMER_PRIMARY } from '@/components/customer/ui'
import { PrintButton } from '@/components/portal/PortalActions'
import { money, shortDate } from '@/components/portal/format'
import { Panel } from '@/components/portal/PortalShell'
import { batchLineWhere, type BatchDocument } from '@/lib/invoice-batch'

/** The master invoice as the customer reads it (portal + the mobile harness): every house, one total. Never notes or costs. */
export default function PortalBatchBody({ doc, payOnline = false }: { doc: BatchDocument; /** Paying one house online works (its own invoice page has the Pay button). */ payOnline?: boolean }) {
  const showCommunity = !doc.development
  return (
    <Panel>
      <h1 className="text-2xl font-semibold">Invoice {doc.batch.number}</h1>
      <p className="mt-1 text-base">{doc.billTo.name}{doc.development ? ` · ${doc.development}` : ''}{doc.dueAt ? ` · due ${shortDate(doc.dueAt)}` : ''}</p>
      <ul className="mt-4 divide-y divide-[#e5e3dc]">
        {doc.lines.map((l) => (
          <li key={l.invoiceId} className="py-2 text-base">
            <div className="flex justify-between gap-3">
            <span className="min-w-0 break-words">
              <span className="block font-semibold">{batchLineWhere(l, showCommunity) || `Job ${l.jobNumber}`}</span>
              <span className="block">Job {l.jobNumber}{l.customerPo ? ` · PO ${l.customerPo}` : ''}</span>
            </span>
            <span className="font-semibold tabular-nums">{money(l.amountCents)}</span>
            </div>
            {payOnline && doc.balanceCents > 0 && l.amountCents > l.paidCents ? (
              <a href={`/portal/invoices/${l.invoiceId}`} className={`${CUSTOMER_PRIMARY} mt-2 inline-flex items-center`}>Pay this house</a>
            ) : null}
          </li>
        ))}
      </ul>
      <dl className="mt-3 space-y-1 border-t border-[#e5e3dc] pt-3 text-base">
        <div className="flex justify-between text-lg font-semibold"><dt>Total</dt><dd className="tabular-nums">{money(doc.totalCents)}</dd></div>
        <div className="flex justify-between"><dt>Paid</dt><dd className="tabular-nums">{money(doc.paidCents)}</dd></div>
        <div className="flex justify-between text-lg font-semibold"><dt>{doc.balanceCents <= 0 ? 'Balance' : 'Left to pay'}</dt><dd className="tabular-nums">{money(Math.max(0, doc.balanceCents))}</dd></div>
      </dl>
      {doc.batch.publicNote ? <p className="mt-3 whitespace-pre-wrap text-base">{doc.batch.publicNote}</p> : null}
      <div className="mt-4 flex flex-wrap gap-2"><PrintButton /></div>
    </Panel>
  )
}
