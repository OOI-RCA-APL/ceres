/** Crockford's base32 digits, the alphabet a setup code is written in. */
const setupCodeAlphabet = '0123456789ABCDEFGHJKMNPQRSTVWXYZ'

/** How many digits a setup code holds, shown in two groups of four. */
export const setupCodeLength = 8

/** One typed character as a setup code digit, read the way Crockford's base32 reads it, or `''`
when it is none. */
export function setupCodeDigit(character: string): string {
  const upper = character.toUpperCase()
  const digit = upper === 'O' ? '0' : upper === 'I' || upper === 'L' ? '1' : upper
  return digit.length === 1 && setupCodeAlphabet.includes(digit) ? digit : ''
}

/** The digits of a setup code written any way, dashes, spaces and case aside, at most eight. */
export function setupCodeDigits(text: string): string {
  return [...text].map(setupCodeDigit).join('').slice(0, setupCodeLength)
}
