/** While any page loads: a small neutral spinner, no words or brand (customers, crews and visitors see it). Staff folders have their own. */
export default function Loading() {
  return (
    <div role="status" className="flex min-h-[50vh] items-center justify-center">
      <span aria-hidden className="h-8 w-8 animate-spin rounded-full border-4 border-gray-300 border-t-gray-600 motion-reduce:animate-none" />
      <span className="sr-only">Loading...</span>
    </div>
  )
}
