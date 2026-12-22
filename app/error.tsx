'use client'

export default function Error({
  error,
  reset,
}: {
  error: Error & { digest?: string }
  reset: () => void
}) {
  return (
    <div style={{ padding: 24 }}>
      <h2>Something went wrong</h2>
      <p style={{ marginTop: 8, color: 'rgb(var(--p-hex-text-666, 102 102 102))' }}>
        {error?.message || 'Unexpected error'}
      </p>
      <button style={{ marginTop: 12 }} onClick={() => reset()}>
        Try again
      </button>
    </div>
  )
}
