import type { Config } from 'tailwindcss'

import plugin from 'tailwindcss/plugin'

import { THEME_TOKENS, tintRules } from './lib/company-look'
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
        ink: { DEFAULT: '#2c2c2a', muted: '#454440' },
        surface: { DEFAULT: '#ffffff', subtle: '#f6f5f2', line: '#e3e1db' },
        // Brand accent (olive-gold). On white: 700 = 6.29:1, 800 = 8.57:1, 900 = 11.5:1 (AA); 600 = 4.37:1 and 500 = 2.87:1 FAIL AA, so
        // 500/600 are for large non-text shapes only (never white text on them, never as text on white). Light text on a 700+ fill
        // uses 100 (5.21:1 on 700) or white, never 200 (4.34:1). scripts/contrast-sweep.mjs --check enforces this.
        brand: BRAND,
        danger: { DEFAULT: '#b42318' },
        // The one accent, as text / icon and as a wash (lib/company-look.ts keeps both readable for any company color).
        accent: { DEFAULT: 'var(--theme-accent-ink, #6a6119)', soft: 'var(--theme-accent-soft, #eae9df)' },
        /** Fact tiles, table heads, row hover. */
        inset: 'var(--ui-inset, #f6f5f2)',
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
        /** A section's heading inside a page: one size. */
        'ui-section': ['1.125rem', { lineHeight: '1.75rem' }],
        /** The page title (24px on a phone, 30px from 640px) and a number tile's value (30px, app/globals.css). */
        'ui-title': ['var(--ui-title-size, 1.625rem)', { lineHeight: 'var(--ui-title-line, 2rem)', letterSpacing: '-0.02em', fontWeight: '650' }],
        'ui-value': ['var(--ui-value-size, 1.625rem)', { lineHeight: 'var(--ui-title-line, 2rem)', letterSpacing: '-0.02em', fontWeight: '600' }],
      },
      // Staff screens set --ui-r-* (app/globals.css), so hand-written corners fall into two sizes: controls and cards. Customer,
      // signing, canvass and print pages set nothing and keep the fallbacks (today's sizes).
      borderRadius: {
        ui: 'var(--ui-r-control, 0.625rem)',
        md: 'var(--ui-r-control, 0.375rem)',
        lg: 'var(--ui-r-control, 0.5rem)',
        xl: 'var(--ui-r-card, 0.75rem)',
        '2xl': 'var(--ui-r-card, 1rem)',
        card: 'var(--ui-r-card, 1rem)',
        box: 'var(--ui-r-box, 0.75rem)',
      },
      boxShadow: { card: 'var(--ui-shadow-card, 0 1px 2px rgba(20,28,24,.04), 0 10px 28px rgba(20,28,24,.05))' },
      minHeight: { tap: '2.75rem' },
      minWidth: { tap: '2.75rem' },
    },
  },
  plugins: [plugin(({ addBase }) => addBase(darkRules() as never)), plugin(({ addBase }) => addBase(tintRules() as never))],
}
export default config
