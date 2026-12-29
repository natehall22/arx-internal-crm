import { invoiceInScope, recordHiddenFrom } from '@/lib/category-scope'
import { requireAuth } from '@/lib/auth'
import { createServiceClient } from '@/lib/supabase/service'
import { redirect } from 'next/navigation'
import PrintButton from './PrintButton'
import BackLink from '@/components/BackLink'
import InvoicePaper from '@/components/invoices/InvoicePaper'
import { callerCanAccessJobBilling } from '@/lib/finance-access'
import { findPrintableInvoice, loadInvoiceDocument } from '@/lib/invoice-document'
import { invoicePaper } from '@/lib/invoice-paper'
import { loadCompanyFace } from '@/lib/portal/brand'

export default async function PrintInvoicePage({
  params,
}: {
  params: { invoiceId: string }
}) {
  // requireAuth redirects to /login and enforces the DEPLOYMENT_ORG_ID fence (the old raw Supabase user lookup skipped it).
  const { profile } = await requireAuth()
  const adminClient = createServiceClient()
  // Printing an invoice is part of the job's books: money:record (it had no check at all before).
  if (!(await callerCanAccessJobBilling(adminClient, profile))) {
    redirect('/dashboard')
  }

  // By id, else by invoice_number — both scoped to the caller's company (lib/invoice-document.ts findPrintableInvoice):
  // job invoices through their job, invoices without a job (recurring service) through their own org.
  const found = await findPrintableInvoice(adminClient, profile.org_id, params.invoiceId)
  if (!found || (await recordHiddenFrom(adminClient, profile, found.id, invoiceInScope))) {
    return <div className="p-8 text-center">Invoice not found</div>
  }

  // THE invoice model, shared with the customer email (lib/invoice-email.ts).
  const doc = await loadInvoiceDocument(adminClient, profile.org_id, found, { office: true })
  const face = await loadCompanyFace(adminClient, profile.org_id)
  return (
    <div data-light-only>
      <InvoicePaper
        view={invoicePaper(doc)}
        logoHref={face.logoHref}
        color={face.paperColor}
        fixKey={`invoice:${found.id}`}
        tools={<><BackLink href="/billing" label="Money" className="mb-0" /><PrintButton invoiceNumber={String(found.invoice_number ?? '')} /></>}
        warning={doc.billTo.isLinked ? undefined : 'No customer is linked to this job, so the name and address come from the proposal. Link a customer to the job. This box does not print.'}
      />
    </div>
  )
}
