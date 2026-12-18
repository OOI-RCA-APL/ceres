import type { FilterDefinition } from '@/filters/definitions'
import type { FilterOperator } from '@/filters/model'
import { parseDuration, utc } from '@/time'

/** A condition read from text typed into the filter bar, such as `level >= warning`. */
export type TypedCondition = {
  definition: FilterDefinition
  operator: FilterOperator
  /** What follows the operator, as typed. Blank when the condition still needs its value. */
  valueText: string
  /** Whether the operator was written out rather than assumed, which makes the text plainly a
  condition rather than words to search for. */
  isOperatorWritten: boolean
}

/** The ways each operator can be written, symbols and phrases alike. A phrase matches with any
mix of spaces, `_` and `-` between its words, so `starts with`, `starts_with` and `starts-with`
read the same. */
const operatorSpellings: Record<FilterOperator, readonly string[]> = {
  eq: ['=', '==', 'eq', 'is', 'equals', 'equal', 'equal to'],
  ne: ['!=', '<>', '≠', 'ne', 'neq', 'not', 'is not', 'not equal', 'not equal to', 'isnt'],
  lt: ['<', 'lt', 'less', 'less than', 'below', 'under', 'before'],
  le: ['<=', '=<', '≤', 'le', 'lte', 'at most', 'until'],
  gt: ['>', 'gt', 'greater', 'greater than', 'above', 'over', 'after'],
  ge: ['>=', '=>', '≥', 'ge', 'gte', 'at least', 'since'],
  contains: ['contains', 'contain', 'has', 'includes', 'include', '~'],
  'starts-with': [
    'starts with',
    'starts',
    'start with',
    'start',
    'begins with',
    'begins',
    'prefix',
  ],
  'ends-with': ['ends with', 'ends', 'end with', 'end', 'suffix'],
  exists: ['exists', 'exist', 'present'],
}

type Spelling = {
  operator: FilterOperator
  pattern: RegExp
  words: readonly string[]
  length: number
}

function escaped(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Every spelling as a pattern anchored at the start of the text after the field, longest first
so `<=` is read before `<` and `is not` before `is`. A word spelling must end at a word boundary,
and a symbol may run straight into the value. */
const spellings: readonly Spelling[] = Object.entries(operatorSpellings)
  .flatMap(([operator, written]) =>
    written.map((spelling) => {
      const words = spelling.split(' ')
      const isWord = /^[a-z]/.test(spelling)
      const body = words.map(escaped).join('[\\s_-]+')
      return {
        operator: operator as FilterOperator,
        pattern: new RegExp(isWord ? `^${body}(?![a-z])` : `^${body}`, 'i'),
        words,
        length: spelling.length,
      }
    }),
  )
  .sort((first, second) => second.length - first.length)

/** What starts a field's name being followed by an operator rather than more of the name. */
const operatorStart = /^[\s=!<>≠≤≥~]/

/** The names a definition answers to when typed: its field, label and aliases, lowercased. A data
field answers to its own name without `data.`, but not to its type's name, which would make the
type's name read as each of its fields. */
function namesOf(definition: FilterDefinition): string[] {
  const type = definition.particleType?.toLowerCase()
  return [
    definition.field.toLowerCase(),
    definition.label.toLowerCase(),
    ...definition.aliases.filter((alias) => alias !== type),
  ]
}

/** The operator `rest` opens with, the length of its spelling and whether it is only begun, such
as `sta` on its way to `starts with`. */
function readOperator(
  rest: string,
  allowed: readonly FilterOperator[],
): { operator: FilterOperator; length: number; isPartial: boolean } | null {
  for (const spelling of spellings) {
    if (!allowed.includes(spelling.operator)) {
      continue
    }

    const match = spelling.pattern.exec(rest)
    if (match != null) {
      return { operator: spelling.operator, length: match[0].length, isPartial: false }
    }
  }

  // A word still being typed, as long as only one operator the field allows can begin with it.
  const begun = /^[a-z][a-z\s_-]*$/i
    .exec(rest)?.[0]
    .toLowerCase()
    .replace(/[\s_-]+/g, ' ')
  if (begun == null || begun.length < 2) {
    return null
  }

  const candidates = new Set(
    spellings
      .filter(
        (spelling) =>
          allowed.includes(spelling.operator) &&
          /^[a-z]/.test(spelling.words[0]!) &&
          spelling.words.join(' ').startsWith(begun),
      )
      .map((spelling) => spelling.operator),
  )
  const [only] = candidates
  return candidates.size === 1 && only != null
    ? { operator: only, length: rest.length, isPartial: true }
    : null
}

/** The operator a field's own name implies, such as `after` for a time, where it is also one of
the field's operators. */
function impliedOperator(name: string, definition: FilterDefinition): FilterOperator | null {
  for (const spelling of spellings) {
    if (definition.operators.includes(spelling.operator) && spelling.words.join(' ') === name) {
      return spelling.operator
    }
  }

  return null
}

/** The conditions `text` can be read as, a field named at its head, then an operator and a
value, either of which may be missing. A field the text names without anything after it is left
to the bar's field list.

Leniency is the point: any spelling of an operator reads, case and separators aside, and so does
the unambiguous start of one. The longest field name matched leads the result.
*/
export function readTypedConditions(
  text: string,
  definitions: readonly FilterDefinition[],
): TypedCondition[] {
  const typed = text.trim()
  const lowered = typed.toLowerCase()

  const read: (TypedCondition & { named: number })[] = []
  for (const definition of definitions) {
    const name = namesOf(definition)
      .filter((candidate) => {
        const after = lowered.slice(candidate.length)
        return lowered.startsWith(candidate) && after !== '' && operatorStart.test(after)
      })
      .sort((first, second) => second.length - first.length)[0]
    if (name == null) {
      continue
    }

    const rest = typed.slice(name.length).trimStart()
    const explicit = readOperator(rest, definition.operators)
    const fallback =
      impliedOperator(name, definition) ??
      (definition.operators.includes('eq') ? 'eq' : definition.operators[0])

    // An operator only begun is offered beside the same words read as a value, since `type in`
    // may be heading for `includes` or naming a type.
    if (explicit?.isPartial === true) {
      read.push({
        definition,
        operator: explicit.operator,
        valueText: '',
        isOperatorWritten: true,
        named: name.length,
      })
    }

    const operator = explicit?.isPartial === false ? explicit.operator : fallback
    if (operator == null) {
      continue
    }

    const valueText = explicit?.isPartial === false ? rest.slice(explicit.length).trim() : rest
    // An operator needing no value takes none, and a name alone is the field list's to offer.
    if ((operator === 'exists' && valueText !== '') || (explicit == null && valueText === '')) {
      continue
    }

    read.push({
      definition,
      operator,
      valueText,
      isOperatorWritten: explicit?.isPartial === false,
      named: name.length,
    })
  }

  // The longest name read leads, and of names read alike a record field leads a data field.
  const isData = (condition: TypedCondition) => condition.definition.particleType != null
  return read
    .sort(
      (first, second) =>
        second.named - first.named || Number(isData(first)) - Number(isData(second)),
    )
    .map(({ named: _, ...condition }) => condition)
}

/** `text` as the value a condition on `definition` stores, or `undefined` where it is not one,
such as a word where a number is wanted. Known choices, such as an enum's, are matched by the
caller, which can offer several. */
export function typedValue(definition: FilterDefinition, text: string): unknown {
  switch (definition.input.type) {
    case 'number': {
      const value = Number(text)
      return text.trim() !== '' && Number.isFinite(value) ? value : undefined
    }

    case 'boolean': {
      const lowered = text.toLowerCase()
      if (['true', 'yes', 'on'].includes(lowered)) {
        return true
      }

      return ['false', 'no', 'off'].includes(lowered) ? false : undefined
    }

    case 'date-time':
      return utc(text).isValid() ? text : undefined
    case 'duration':
      try {
        parseDuration(text)
        return text
      } catch {
        return undefined
      }

    case 'enum':
      return definition.input.options.find((option) => option.toLowerCase() === text.toLowerCase())
    case 'text':
    case 'address':
    case 'connection':
      return text
  }
}
