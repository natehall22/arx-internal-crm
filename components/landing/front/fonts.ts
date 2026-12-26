import localFont from 'next/font/local'

/** Headline serif (Newsreader, OFL: app/fonts/newsreader-LICENSE.txt), Latin only, display cut. Served from this app like Inter. */
export const serif = localFont({
  src: '../../../app/fonts/newsreader-latin-display.woff2',
  weight: '400 500',
  display: 'swap',
  fallback: ['Iowan Old Style', 'Palatino Linotype', 'Georgia', 'serif'],
  variable: '--front-serif',
})
