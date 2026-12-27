import Nav from '@/components/Nav'
import { Skeleton } from '@/components/ui/skeleton'

/**
 * A staff page while it loads: the menu stays and the page's shape shows (heading, number tiles, a list). Only the loading.tsx
 * of STAFF route folders use it; everything else gets the plain spinner of app/loading.tsx (lib/__tests__/loading-routes).
 */
export default function PageLoading() {
  return (
    <div className="min-h-screen bg-surface-subtle">
      <Nav />
      <div role="status" className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 sm:py-6 lg:px-8">
        <span className="sr-only">Loading...</span>
        <Skeleton className="h-9 w-48" />
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}
        </div>
        <Skeleton className="h-64" />
      </div>
    </div>
  )
}
