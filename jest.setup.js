// Optional: configure or set up a testing framework before each test.
// If you delete this file, remove `setupFilesAfterEnv` from `jest.config.js`

// Used for __tests__/testing-library.js
// Learn more: https://github.com/testing-library/jest-dom
import '@testing-library/jest-dom'

// The app address every link is built from (lib/app-url.ts has no fallback host). Same placeholder CI sets
// (.github/workflows/ci.yml), so local gates and CI run the same; tests that need it missing delete it themselves.
if (!process.env.NEXT_PUBLIC_APP_URL) process.env.NEXT_PUBLIC_APP_URL = 'http://localhost:3000'

// Counting numbers (components/ui/count-to.tsx) count from 0 on every mount. In tests the user "asked for less motion" unless a test
// says otherwise, so a number is its final value at once and no test reads a number mid-count. Tests of the motion itself set their own
// window.matchMedia. Any other media query answers "no match", as an unmatched query does.
if (typeof window !== 'undefined' && typeof window.matchMedia !== 'function') {
  window.matchMedia = (query) => ({
    matches: /prefers-reduced-motion:\s*reduce/.test(query),
    media: query,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
    addEventListener: () => {},
    removeEventListener: () => {},
    dispatchEvent: () => false,
  })
}
