/**
 * The ONE way typed text goes into a PostgREST filter string (`.or('…')`, `.filter(…)`). Pure.
 *
 * Double-quoted, because `or()` splits on commas and parens at the top level: an unquoted search for "Smith, John" is rejected
 * with PGRST100, and a term carrying a quote can otherwise close the value and append a real filter operand (verified against
 * this project's PostgREST -- an unescaped `x",status.eq.paid,name.ilike."y` resolved `status` as a column). So `"` and `\` are
 * escaped, and are honoured.
 */
export function postgrestQuoted(value: string): string {
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
}

/**
 * A quoted `%term%` operand for an `ilike` filter (substring match).
 * LIKE wildcards are stripped rather than escaped: `\%` and `\_` are NOT honoured through this path (both still matched
 * everything when tested), so escaping them would be a silent lie that turns a typed `%` into match-all.
 */
export function ilikeContains(term: string): string {
  return postgrestQuoted(`%${term.replace(/[%_]/g, ' ')}%`)
}
