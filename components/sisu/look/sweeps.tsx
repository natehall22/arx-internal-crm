/** Thin sweeps of the company's accent light behind a photo or a medal. One static SVG: no image files, nothing moves. */
export function Sweeps({ className = 'top-0 h-72' }: { className?: string }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 400 260" preserveAspectRatio="none" fill="none" className={`sisu-sweeps pointer-events-none absolute inset-x-0 -z-10 w-full ${className}`}>
      <defs>
        <linearGradient id="sisu-sweep" x1="0" x2="1" y1="0" y2="0">
          <stop offset="0" stopColor="currentColor" stopOpacity="0" />
          <stop offset="0.55" stopColor="currentColor" stopOpacity="1" />
          <stop offset="0.8" stopColor="#fff3cf" stopOpacity="0.9" />
          <stop offset="1" stopColor="currentColor" stopOpacity="0" />
        </linearGradient>
      </defs>
      <g stroke="url(#sisu-sweep)" strokeLinecap="round">
        <path d="M205 150 C285 128 345 92 420 22" strokeWidth="21" opacity="0.19" />
        <path d="M225 140 C300 116 355 84 420 30" strokeWidth="4.5" opacity="1" />
        <path d="M250 142 C312 124 362 100 420 60" strokeWidth="1.8" opacity="0.81" />
        <path d="M262 112 C316 92 350 68 396 26" strokeWidth="1.2" opacity="0.68" />
        <path d="M-20 236 C40 214 92 186 168 132" strokeWidth="16.5" opacity="0.16" />
        <path d="M-20 224 C44 204 96 178 156 136" strokeWidth="3.6" opacity="0.88" />
        <path d="M-20 250 C50 230 100 205 148 176" strokeWidth="1.5" opacity="0.61" />
      </g>
    </svg>
  )
}
