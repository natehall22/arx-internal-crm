/** Phone numbers are typed and stored every which way, so a search for one compares digits. Pure. */

/** The digits of a search that is only phone characters (at least 3), without a leading US 1; '' for any other search. */
export function phoneQuery(query: string): string {
  const q = query.trim()
  if (!/^[\d\s().+-]+$/.test(q)) return ''
  let digits = q.replace(/\D/g, '')
  if (digits.startsWith('1') && (digits.length === 11 || q.startsWith('+'))) digits = digits.slice(1)
  return digits.length >= 3 ? digits : ''
}

/** Does this text hold those digits, however its number is punctuated? Punctuation is closed up only BETWEEN digits. */
export function holdsPhone(text: string, digits: string): boolean {
  return !!digits && text.replace(/(\d)[\s().+-]+(?=\d)/g, '$1').includes(digits)
}

/** The same rule for a database regular-expression match (`imatch`). */
export const phonePattern = (digits: string) => digits.split('').join('[^0-9]*')
