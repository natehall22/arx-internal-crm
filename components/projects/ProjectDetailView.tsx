/** The single project page's drawing. app/projects/[id]/page.tsx does every read and permission check and passes the answers in. */
import type { ComponentProps } from 'react'

import BackLink from '@/components/BackLink'
import Nav from '@/components/Nav'
import SendToOpsButton from '@/components/SendToOpsButton'
import DeleteProjectButton from '@/components/DeleteProjectButton'
import ProjectFinancialSnapshot from '@/components/ProjectFinancialSnapshot'
import LinkCustomerButton from '@/components/customers/LinkCustomerButton'
import ProjectFileUpload from '@/components/ProjectFileUpload'
import JobNotesReadOnly from '@/components/JobNotesReadOnly'
import ChangeOrdersSection from '@/components/change-orders/ChangeOrdersSection'
import ProjectReviewButton from '@/components/projects/ProjectReviewButton'
import ProjectAddressEdit from '@/components/projects/ProjectAddressEdit'
import PayrollAttributionEditor, { type PayrollAttributionData } from '@/components/payroll/PayrollAttributionEditor'
import RemindButton from '@/components/reminders/RemindButton'
import ReviewRequestCard from '@/components/reviews/ReviewRequestCard'
import Link from 'next/link'
import { projectStatusLabelForJobStatus } from '@/lib/job-status'
import { filesDocHref, filesObjectHref } from '@/lib/files/files-object'
import { formatDate } from '@/lib/format'
import { isOrgSuperuserRoleSlug } from '@/lib/permissions'
import type { ProjectReviewStored } from '@/lib/project-review'

export type ProjectDetailViewProps = {
  project: any
  productionJob: any
  profile: { role: string; full_name?: string | null }
  showOpsJobLinks: boolean
  canViewJobBilling: boolean
  canEditProjectAddress: boolean
  updateAddress: (formData: FormData) => Promise<void>
  suggestedSendToOpsSale: number | null
  projectReviewStored: ProjectReviewStored | null
  tradeNames: string
  /** null = not shown to this person. */
  showPayrollAttribution: PayrollAttributionData | null
  canEditPayrollAttribution: boolean
  installationAgreement: { pdf_url: string | null } | null
  agreementLabel: string
  originalContract: { id: string; created_at: string; payment_method: string | null } | null
  currentContractTotal: ComponentProps<typeof ChangeOrdersSection>['originalContractAmount']
  amountCollected: number | null
  changeOrders: any[]
  customerName: string
  customerEmail: string | null
  reviewEligible: boolean
  activities: any[] | null
  files: any[] | null
}

/** Called as a function by the page (no hooks), so the drawn tree stays the page's own. */
export default function ProjectDetailView({ project, productionJob, profile, showOpsJobLinks, canViewJobBilling, canEditProjectAddress, updateAddress, suggestedSendToOpsSale, projectReviewStored, tradeNames, showPayrollAttribution, canEditPayrollAttribution, installationAgreement, agreementLabel, originalContract, currentContractTotal, amountCollected, changeOrders, customerName, customerEmail, activities, files, reviewEligible }: ProjectDetailViewProps) {
  return (
    <div className="min-h-screen bg-gray-50">
      <Nav />
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8 max-sm:py-3 max-sm:break-words">
        <div className="mb-6 max-sm:mb-2">
          <BackLink href="/projects" label="Projects" />
        </div>

        <ProjectFinancialSnapshot
          projectId={project.id}
          jobId={productionJob?.id || null}
          jobNumber={productionJob?.job_number || null}
          contractTotal={productionJob?.sale_amount || null}
          showJobDetailLink={showOpsJobLinks}
          canViewPayments={canViewJobBilling}
        />

        <div className="bg-white shadow rounded-lg p-6 mb-6 max-sm:p-4 max-sm:mb-3">
          <div className="flex justify-between items-start mb-4 max-sm:flex-col max-sm:gap-2">
            <h1 className="look-h1 text-ui-title text-ink">Project Details</h1>
            <div className="flex items-center gap-3 flex-wrap justify-end max-sm:w-full max-sm:justify-start max-sm:gap-2 max-sm:[&_button]:min-h-tap max-sm:[&_a]:min-h-tap max-sm:[&>a]:inline-flex">
              {(project.customer_id || (showOpsJobLinks && productionJob?.id)) && (
                <RemindButton target={{ ...(project.customer_id ? { customerId: project.customer_id } : {}), ...(showOpsJobLinks && productionJob?.id ? { jobId: productionJob.id } : {}) }} />
              )}
              {(isOrgSuperuserRoleSlug(profile.role) ||
                ['regional_manager', 'operations', 'manager', 'sales_manager'].includes(profile.role)) && (
                <SendToOpsButton 
                  projectId={project.id}
                  existingJobId={productionJob?.id}
                  existingJobNumber={productionJob?.job_number}
                  canOpenOpsJobDetail={showOpsJobLinks}
                  defaultSaleAmount={suggestedSendToOpsSale}
                />
              )}
              <ProjectReviewButton
                key={projectReviewStored?.submittedAt ?? 'none'}
                projectId={project.id}
                jobId={productionJob?.id ?? null}
                initialReview={projectReviewStored}
              />
              {isOrgSuperuserRoleSlug(profile.role) && (
                <DeleteProjectButton 
                  projectId={project.id}
                  address={project.address_text}
                />
              )}
            </div>
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-6 max-sm:grid-cols-2 max-sm:gap-3 max-sm:[&>*]:min-w-0">
            <div className="max-sm:col-span-2">
              <h3 className="text-sm font-medium text-gray-700">Customer</h3>
              <div className="mt-1">
                {!project.customer_id && project.leads?.homeowner_name && (
                  <p className="text-sm text-gray-900 mb-1">
                    {project.leads.homeowner_name}
                  </p>
                )}
                <LinkCustomerButton 
                  sourceType="project" 
                  sourceId={project.id} 
                  currentCustomerId={project.customer_id}
                  currentCustomerName={project.customers?.name}
                />
              </div>
            </div>
            <div>
              <h3 className="text-sm font-medium text-gray-700">Status</h3>
              <p className="mt-1 text-sm text-gray-900 capitalize">
                {productionJob?.status
                  ? projectStatusLabelForJobStatus(productionJob.status)
                  : String(project.status || 'open').replace('_', ' ')}
              </p>
              {productionJob?.id ? (
                <p className="mt-1 text-xs text-gray-700">
                  {showOpsJobLinks ? (
                    <>
                      Set on the{' '}
                      <Link
                        href={`/ops/jobs/${productionJob.id}`}
                        className="text-brand-700 hover:text-brand-900 font-medium max-sm:inline-flex max-sm:min-h-tap max-sm:items-center"
                      >
                        Job Board
                      </Link>
                      .
                    </>
                  ) : (
                    <>Production status follows the linked job (Job Board).</>
                  )}
                </p>
              ) : (
                <p className="mt-1 text-xs text-gray-700">Updates when a job is created from this project (Send to Ops).</p>
              )}
            </div>
            <div>
              <h3 className="text-sm font-medium text-gray-700">Project Type</h3>
              <p className="mt-1 text-sm text-gray-900">{tradeNames}</p>
            </div>
            <div className="md:col-span-2 max-sm:col-span-2">
              <h3 className="text-sm font-medium text-gray-700">Address</h3>
              {canEditProjectAddress ? (
                <ProjectAddressEdit
                  currentAddress={project.address_text}
                  updateAddressAction={updateAddress}
                />
              ) : (
                <>
                  <p className="mt-1 text-sm text-gray-900">{project.address_text || 'N/A'}</p>
                  <p className="mt-1 text-xs text-gray-700">
                    Job site address stored on the project (from proposal/lead when created). Ask an admin or
                    ops to correct it if needed.
                  </p>
                </>
              )}
            </div>
            {project.roof_squares && (
              <div>
                <h3 className="text-sm font-medium text-gray-700">Roof Squares</h3>
                <p className="mt-1 text-sm text-gray-900">{project.roof_squares}</p>
              </div>
            )}
            {project.siding_squares && (
              <div>
                <h3 className="text-sm font-medium text-gray-700">Siding Squares</h3>
                <p className="mt-1 text-sm text-gray-900">{project.siding_squares}</p>
              </div>
            )}
            {project.vents_count > 0 && (
              <div>
                <h3 className="text-sm font-medium text-gray-700">Vents Count</h3>
                <p className="mt-1 text-sm text-gray-900">{project.vents_count}</p>
              </div>
            )}
            {project.layers > 1 && (
              <div>
                <h3 className="text-sm font-medium text-gray-700">Layers</h3>
                <p className="mt-1 text-sm text-gray-900">{project.layers}</p>
              </div>
            )}
            {project.total_windows > 0 && (
              <div>
                <h3 className="text-sm font-medium text-gray-700">Total Windows</h3>
                <p className="mt-1 text-sm text-gray-900">{project.total_windows}</p>
              </div>
            )}
            {project.windows_by_type && (
              <div className="md:col-span-2 max-sm:col-span-2">
                <h3 className="text-sm font-medium text-gray-700">Windows by Type</h3>
                <pre className="mt-1 text-sm text-gray-900 max-sm:whitespace-pre-wrap max-sm:break-all">
                  {JSON.stringify(project.windows_by_type, null, 2)}
                </pre>
              </div>
            )}
            {project.notes && (
              <div className="md:col-span-2 max-sm:col-span-2">
                <h3 className="text-sm font-medium text-gray-700">Notes</h3>
                <p className="mt-1 text-sm text-gray-900 whitespace-pre-wrap">{project.notes}</p>
              </div>
            )}
          </div>
        </div>

        {productionJob?.id && reviewEligible && (
          <div className="mb-6">
            <ReviewRequestCard jobId={productionJob.id} />
          </div>
        )}

        {showPayrollAttribution && (
          <div className="mb-6 scroll-mt-20" id="payroll-attribution-section">
            <PayrollAttributionEditor
              opportunityId={showPayrollAttribution.opportunity_id}
              initial={showPayrollAttribution}
              canEdit={canEditPayrollAttribution}
            />
          </div>
        )}

        {/* Sale agreement - from order_form_contracts */}
        {installationAgreement && (
          <div className="bg-white shadow rounded-lg p-6 mb-6 max-sm:p-4 max-sm:mb-3">
            <div className="flex items-center justify-between max-sm:flex-col max-sm:items-stretch max-sm:gap-3">
              <h2 className="text-xl font-bold text-gray-900">{agreementLabel}</h2>
              {installationAgreement.pdf_url ? (
                <a
                  href={filesDocHref(null, installationAgreement.pdf_url) ?? undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-4 py-2 bg-green-600 text-white text-sm font-medium rounded-lg hover:bg-green-700 max-sm:min-h-tap max-sm:justify-center"
                >
                  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                  </svg>
                  View {agreementLabel}
                </a>
              ) : (
                <span className="text-sm text-gray-700 flex items-center gap-2">
                  <svg className="w-4 h-4 animate-spin" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                  </svg>
                  PDF generating...
                </span>
              )}
            </div>
          </div>
        )}

        {/* Change Orders Section */}
        {(originalContract || productionJob?.sale_amount) && (
          <ChangeOrdersSection
            projectId={project.id}
            projectAddress={project.address_text || ''}
            customerName={customerName}
            customerEmail={customerEmail}
            originalContractAmount={currentContractTotal}
            originalContractDate={originalContract?.created_at?.split('T')[0] || null}
            originalContractId={originalContract?.id || null}
            paymentMethod={originalContract?.payment_method || null}
            amountCollected={amountCollected}
            jobId={productionJob?.id || null}
            repName={profile.full_name || ''}
            changeOrders={changeOrders}
          />
        )}

        {/* What Was Sold — the job page's Sold Scope card (lib/job-sold-scope.ts) is the single
            source of truth for squares/line items; this project page only links to it rather
            than re-resolving the sold proposal itself. */}
        {(productionJob?.id || project.sold_roof_squares) && (
          <div className="bg-white shadow rounded-lg p-6 mb-6 max-sm:p-4 max-sm:mb-3">
            <h2 className="text-xl font-bold text-gray-900 mb-4">What Was Sold</h2>
            {productionJob?.id ? (
              showOpsJobLinks ? (
                <Link
                  href={`/ops/jobs/${productionJob.id}`}
                  className="text-brand-700 hover:text-brand-900 text-sm font-medium max-sm:inline-flex max-sm:min-h-tap max-sm:items-center"
                >
                  View sold scope, squares, and line items on the job page →
                </Link>
              ) : (
                <p className="text-sm text-gray-600">
                  Sold scope, squares, and line items are tracked on this project&apos;s job record.
                </p>
              )
            ) : (
              <p className="text-sm text-gray-600">
                {Number(project.sold_roof_squares).toFixed(1)} sq recorded on the project.
                No production job yet, so no linked proposal or line items to show.
              </p>
            )}
          </div>
        )}

        {/* Job Notes - Read Only from associated production job */}
        {productionJob && (
          <div className="bg-white shadow rounded-lg p-6 mb-6 max-sm:p-4 max-sm:mb-3">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-xl font-bold text-gray-900">Job Notes</h2>
              {showOpsJobLinks ? (
                <Link
                  href={`/ops/jobs/${productionJob.id}`}
                  className="text-brand-700 hover:text-brand-900 text-sm font-medium max-sm:inline-flex max-sm:min-h-tap max-sm:items-center"
                >
                  View Job →
                </Link>
              ) : null}
            </div>
            <JobNotesReadOnly jobId={productionJob.id} limit={10} />
          </div>
        )}

        {/* Operations Snapshot - Read Only (edit on Job Detail page) */}
        {(project.scope_of_work || project.product_summary || project.permits_status || project.install_date || project.ops_notes) && (
          <div className="bg-white shadow rounded-lg p-6 mb-6 max-sm:p-4 max-sm:mb-3">
            <div className="flex justify-between items-center mb-4">
              <h2 className="text-xl font-bold text-gray-900">Operations Snapshot</h2>
              {productionJob && showOpsJobLinks ? (
                <Link
                  href={`/ops/jobs/${productionJob.id}`}
                  className="text-brand-700 hover:text-brand-900 text-sm font-medium max-sm:inline-flex max-sm:min-h-tap max-sm:items-center"
                >
                  Edit on Job →
                </Link>
              ) : null}
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-sm">
              {project.scope_of_work && (
                <div className="md:col-span-2 max-sm:col-span-2">
                  <span className="font-medium text-gray-700">Scope of Work</span>
                  <p className="mt-1 text-gray-900 whitespace-pre-wrap">{project.scope_of_work}</p>
                </div>
              )}
              {project.product_summary && (
                <div>
                  <span className="font-medium text-gray-700">Product</span>
                  <p className="mt-1 text-gray-900">{project.product_summary}</p>
                </div>
              )}
              {project.permits_status && (
                <div>
                  <span className="font-medium text-gray-700">Permits</span>
                  <p className="mt-1 text-gray-900">{project.permits_status}</p>
                </div>
              )}
              {project.install_date && (
                <div>
                  <span className="font-medium text-gray-700">Install Date</span>
                  <p className="mt-1 text-gray-900">{formatDate(project.install_date)}</p>
                </div>
              )}
              {project.ops_notes && (
                <div className="md:col-span-2 max-sm:col-span-2">
                  <span className="font-medium text-gray-700">Ops Notes</span>
                  <p className="mt-1 text-gray-900 whitespace-pre-wrap">{project.ops_notes}</p>
                </div>
              )}
            </div>
          </div>
        )}

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white shadow rounded-lg p-6 max-sm:p-4 max-sm:min-w-0">
            <h2 className="text-xl font-bold text-gray-900 mb-4">Activities</h2>
            <div className="space-y-4">
              {activities && activities.length > 0 ? (
                activities.map((activity: any) => (
                  <div key={activity.id} className="border-b border-gray-200 pb-3">
                    <div className="flex justify-between">
                      <span className="text-sm font-medium text-gray-900">
                        {activity.users?.full_name || 'Unknown'}
                      </span>
                      <span className="text-xs text-gray-700">
                        {new Date(activity.created_at).toLocaleDateString()}
                      </span>
                    </div>
                    <p className="text-sm text-gray-600 mt-1 capitalize">
                      {activity.type.replace('_', ' ')}
                    </p>
                    <p className="text-sm text-gray-800 mt-1">{activity.body}</p>
                  </div>
                ))
              ) : (
                <p className="text-gray-700 text-sm">No activities</p>
              )}
            </div>
          </div>

          <div className="bg-white shadow rounded-lg p-6 max-sm:p-4 max-sm:min-w-0">
            <h2 className="text-xl font-bold text-gray-900 mb-4">Files & Photos</h2>
            <ProjectFileUpload projectId={project.id} />
            <div className="space-y-2 mt-4">
              {files && files.length > 0 ? (
                files.map((file: any) => {
                  const fileUrl = filesObjectHref(file.storage_path)
                  return (
                    <div key={file.id} className="flex items-center justify-between p-3 border rounded-lg hover:bg-gray-50 max-sm:gap-2 max-sm:py-2">
                      <div className="flex items-center gap-3 max-sm:min-w-0">
                        <div className="max-sm:hidden w-8 h-8 bg-gray-100 rounded flex items-center justify-center">
                          {file.mime_type?.startsWith('image/') ? (
                            <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" />
                            </svg>
                          ) : (
                            <svg className="w-4 h-4 text-gray-500" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
                            </svg>
                          )}
                        </div>
                        <div className="max-sm:min-w-0">
                          <p className="text-sm font-medium text-gray-900 max-sm:break-all">{file.file_name}</p>
                          <p className="text-xs text-gray-700 capitalize">{file.tag}</p>
                        </div>
                      </div>
                      {fileUrl ? (
                      <a
                        href={fileUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-brand-700 hover:text-brand-900 text-sm font-medium flex items-center gap-1 max-sm:min-h-tap max-sm:shrink-0"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" />
                        </svg>
                        Download
                      </a>
                      ) : (
                        <span className="text-sm text-[#4b4b48]">Not available</span>
                      )}
                    </div>
                  )
                })
              ) : (
                <p className="text-gray-700 text-sm">No files</p>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
