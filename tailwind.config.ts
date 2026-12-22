import type { Config } from 'tailwindcss'

import plugin from 'tailwindcss/plugin'

import { THEME_TOKENS } from './lib/company-look'
import { BRAND, darkRules, themeColors } from './lib/theme-tokens'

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
        brand: BRAND,
        danger: { DEFAULT: '#b42318' },
        // The company's look (lib/company-look.ts maps each company's look to these CSS variables; Plain values as fallbacks).
        theme: THEME_TOKENS.colors,
      },
      backgroundImage: THEME_TOKENS.backgroundImage,
      // Light surfaces read a variable with today's color as the fallback; dark mode sets it (lib/theme-tokens.ts).
      textColor: themeColors('t'),
      backgroundColor: themeColors('b'),
      gradientColorStops: themeColors('b'),
      // DEFAULT = a bare `border` (preflight), which is gray-200.
      borderColor: { ...themeColors('l'), DEFAULT: 'rgb(var(--p-l-gray-200, 229 231 235))' },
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
  plugins: [plugin(({ addBase }) => addBase(darkRules() as never))],
}
export default config
