import { Skeleton } from '@/components/ui/skeleton'

/** The shape of a page (heading, number tiles, a list) while it loads, never a blank screen. No words or brand: customer pages show it too. */
export default function Loading() {
  return (
    <div role="status" className="mx-auto flex w-full max-w-7xl flex-col gap-4 px-4 py-4 sm:px-6 sm:py-6 lg:px-8">
      <span className="sr-only">Loading...</span>
      <Skeleton className="h-9 w-48" />
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-24" />)}
      </div>
      <Skeleton className="h-64" />
    </div>
  )
}
