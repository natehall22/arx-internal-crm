import type { Config } from 'tailwindcss'

import { THEME_TOKENS } from './lib/company-look'

/**
 * Design tokens for the app UI kit (components/ui). One neutral palette, one brand accent, semantic colors.
 * Additive: Tailwind's default palette is untouched, so the canvass app and every existing screen render as before.
 * Text never goes below 14px in the kit (`text-sm`); body copy is 16px.
 */
const config: Config = {
  content: [
    './pages/**/*.{js,ts,jsx,tsx,mdx}',
    './components/**/*.{js,ts,jsx,tsx,mdx}',
    './app/**/*.{js,ts,jsx,tsx,mdx}',
    './lib/**/*.{js,ts,jsx,tsx,mdx}',
  ],
  theme: {
    extend: {
      colors: {
        background: 'var(--background)',
        foreground: 'var(--foreground)',
        // Ink: all text. #2c2c2a on white = 13.9:1; ink-muted = 7.4:1 (both AAA). No lighter text tone exists on purpose.
        ink: { DEFAULT: '#2c2c2a', muted: '#55544f' },
        surface: { DEFAULT: '#ffffff', subtle: '#f6f5f2', line: '#e3e1db' },
        // Brand accent (olive-gold). On white: 700 = 6.29:1, 800 = 8.57:1, 900 = 11.5:1 (AA); 600 = 4.37:1 and 500 = 2.87:1 FAIL AA, so
        // 500/600 are for large non-text shapes only (never white text on them, never as text on white). Light text on a 700+ fill
        // uses 100 (5.21:1 on 700) or white, never 200 (4.34:1). scripts/contrast-sweep.mjs --check enforces this.
        brand: {
          50: '#f7f5e6', 100: '#efebc9', 200: '#e0d89b', 500: '#a79a2e', 600: '#857a20', 700: '#6a6119', 800: '#544d16', 900: '#3f3a12',
        },
        danger: { DEFAULT: '#b42318' },
        // The company's look (lib/company-look.ts maps each company's look to these CSS variables; Plain values as fallbacks).
        theme: THEME_TOKENS.colors,
      },
      backgroundImage: THEME_TOKENS.backgroundImage,
      fontSize: {
        // Kit scale. Nothing under 14px.
        'ui-sm': ['0.875rem', { lineHeight: '1.25rem' }],
        'ui-base': ['1rem', { lineHeight: '1.5rem' }],
        'ui-lg': ['1.125rem', { lineHeight: '1.75rem' }],
        'ui-xl': ['1.5rem', { lineHeight: '2rem' }],
      },
      borderRadius: { ui: '0.625rem' },
      minHeight: { tap: '2.75rem' },
      minWidth: { tap: '2.75rem' },
    },
  },
  plugins: [],
}
export default config
