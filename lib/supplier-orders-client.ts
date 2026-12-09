/**
 * Browser read of a job's supplier orders (GET /api/ops/jobs/[id]/supplier-orders), shared by the Supplier orders card and the
 * Materials Order List's "Order from" boxes. Calls made while one is in flight for the SAME version of the job's materials get that
 * same answer, so one change on the page (both cards reload on MATERIAL_ORDER_UPDATED_EVENT) costs one request, not one per card.
 * Every change bumps the version (`bumpSupplierOrdersVersion`, called by `dispatchMaterialOrderUpdated`), so a request that started
 * before the change is never handed out as the answer after it.
 */
export type SupplierOrdersFetch = { ok: boolean; status: number; json: Record<string, unknown> }

const version = new Map<string, number>()
const inFlight = new Map<string, { version: number; promise: Promise<SupplierOrdersFetch> }>()

export function bumpSupplierOrdersVersion(jobId: string): void {
  version.set(jobId, (version.get(jobId) ?? 0) + 1)
}

export function fetchSupplierOrders(jobId: string): Promise<SupplierOrdersFetch> {
  const v = version.get(jobId) ?? 0
  const pending = inFlight.get(jobId)
  if (pending && pending.version === v) return pending.promise
  const entry: { version: number; promise: Promise<SupplierOrdersFetch> } = { version: v, promise: Promise.resolve({ ok: false, status: 0, json: {} }) }
  entry.promise = (async () => {
    try {
      const res = await fetch(`/api/ops/jobs/${jobId}/supplier-orders`)
      const json = (await res.json().catch(() => ({}))) as Record<string, unknown>
      return { ok: res.ok, status: res.status, json }
    } finally {
      if (inFlight.get(jobId) === entry) inFlight.delete(jobId)
    }
  })()
  inFlight.set(jobId, entry)
  return entry.promise
}
