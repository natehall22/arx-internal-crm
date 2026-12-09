/**
 * Browser read of a job's supplier orders (GET /api/ops/jobs/[id]/supplier-orders), shared by the Supplier orders card and the
 * Materials Order List's "Order from" boxes. Calls made while one is in flight get that same answer, so one change on the page
 * (both cards reload on MATERIAL_ORDER_UPDATED_EVENT) costs one request, not one per card.
 */
export type SupplierOrdersFetch = { ok: boolean; status: number; json: Record<string, any> }

const inFlight = new Map<string, Promise<SupplierOrdersFetch>>()

export function fetchSupplierOrders(jobId: string): Promise<SupplierOrdersFetch> {
  const pending = inFlight.get(jobId)
  if (pending) return pending
  const p = (async () => {
    try {
      const res = await fetch(`/api/ops/jobs/${jobId}/supplier-orders`)
      const json = (await res.json().catch(() => ({}))) as Record<string, any>
      return { ok: res.ok, status: res.status, json }
    } finally {
      inFlight.delete(jobId)
    }
  })()
  inFlight.set(jobId, p)
  return p
}
