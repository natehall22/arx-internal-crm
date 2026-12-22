/** The CSS variable a light-surface utility reads (lib/theme-tokens.ts). No imports: a look preset (client code) names them too. */
export function tokenName(t: { role: 't' | 'b' | 'l'; family: string; shade: string }): string {
  return `--p-${t.role}-${t.family}${t.shade === 'DEFAULT' ? '' : `-${t.shade}`}`
}
