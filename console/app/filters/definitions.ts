import { LevelModel } from '@/api/shared'
import type { FilterOperator } from '@/filters/model'

/** The record kinds whose views carry a filter bar. */
export type RecordKind = 'messages' | 'particles' | 'alerts' | 'logs'

/** How a condition's value is entered and validated. */
export type FilterValueInput =
  | { type: 'text' }
  | { type: 'date-time' }
  | { type: 'duration' }
  | { type: 'number' }
  | { type: 'boolean' }
  | { type: 'enum'; options: readonly string[] }
  | { type: 'address' }
  /** Chosen from the connections the hosting view's scope declares, which only it knows. */
  | { type: 'connection' }

export type FilterDefinition = {
  /** The field a condition names, a record field or a path into particle data. */
  field: string
  label: string
  /** The type a data field belongs to, shown ahead of its label. Record fields have none. */
  group?: string
  /** Search terms the bar's autocompletion matches, the label included implicitly. */
  aliases: readonly string[]
  input: FilterValueInput
  /** The operators the field's domain compares by, the first being what a new condition takes. */
  operators: readonly FilterOperator[]
  /** The record kinds whose bars offer this field. */
  kinds: readonly RecordKind[]
  /** The column whose header quick filter offers it, per record kind it applies to. */
  columns?: Partial<Record<RecordKind, string>>
}

const allKinds = ['messages', 'particles', 'alerts', 'logs'] as const

const timestampColumns = {
  messages: 'timestamp',
  particles: 'timestamp',
  alerts: 'timestamp',
  logs: 'timestamp',
} as const

/** Text compares whole or by part. */
export const textOperators = ['eq', 'ne', 'contains', 'starts-with', 'ends-with'] as const

/** Ordered values compare by order as well as whole. */
export const orderedOperators = ['eq', 'ne', 'lt', 'le', 'gt', 'ge'] as const

/** What each operator reads as on a chip, written out where a symbol would be cryptic. */
export const operatorLabels: Record<FilterOperator, string> = {
  eq: '=',
  ne: '≠',
  lt: '<',
  le: '≤',
  gt: '>',
  ge: '≥',
  contains: 'contains',
  'starts-with': 'starts with',
  'ends-with': 'ends with',
  exists: 'exists',
}

const levels = LevelModel.options

/** Every record field the bar knows, in the order autocompletion offers them.

Compilation, autocompletion, chip rendering, and header quick filters all read this list, so a
new field is one entry here and no bar code.
*/
export const filterDefinitions: readonly FilterDefinition[] = [
  {
    field: 'data',
    label: 'Data',
    aliases: ['data', 'payload', 'contains', 'text', 'search'],
    input: { type: 'text' },
    operators: ['contains', 'starts-with', 'ends-with', 'eq', 'ne'],
    kinds: ['messages'],
    columns: { messages: 'data' },
  },
  {
    field: 'content',
    label: 'Content',
    aliases: ['content', 'message', 'contains', 'text', 'search'],
    input: { type: 'text' },
    operators: ['contains', 'starts-with', 'ends-with', 'eq', 'ne'],
    kinds: ['logs'],
    columns: { logs: 'content' },
  },
  {
    field: 'type',
    label: 'Type',
    aliases: ['type', 'is', 'kind'],
    input: { type: 'text' },
    operators: textOperators,
    kinds: ['particles', 'alerts'],
    columns: { particles: 'type', alerts: 'type' },
  },
  {
    field: 'address',
    label: 'Address',
    aliases: ['address', 'component', 'at'],
    input: { type: 'address' },
    operators: ['eq', 'ne'],
    kinds: allKinds,
    columns: { messages: 'address', particles: 'address', alerts: 'address', logs: 'address' },
  },
  {
    field: 'connection',
    label: 'Connection',
    aliases: ['connection', 'port', 'via'],
    input: { type: 'connection' },
    operators: textOperators,
    kinds: ['messages', 'particles'],
    columns: { messages: 'connection', particles: 'connection' },
  },
  {
    field: 'direction',
    label: 'Direction',
    aliases: ['direction', 'send', 'receive'],
    input: { type: 'enum', options: ['send', 'receive'] },
    operators: ['eq', 'ne'],
    kinds: ['messages'],
    columns: { messages: 'direction' },
  },
  {
    field: 'level',
    label: 'Level',
    aliases: ['level', 'severity', 'min', 'max'],
    input: { type: 'enum', options: levels },
    operators: ['ge', 'eq', 'ne', 'le', 'gt', 'lt'],
    kinds: ['alerts', 'logs'],
    columns: { alerts: 'level', logs: 'level' },
  },
  {
    field: 'timestamp',
    label: 'Time',
    aliases: ['time', 'timestamp', 'after', 'before', 'since', 'until'],
    input: { type: 'date-time' },
    operators: ['ge', 'lt', 'gt', 'le'],
    kinds: allKinds,
    columns: timestampColumns,
  },
  {
    field: 'age',
    label: 'Age',
    aliases: ['age', 'last', 'within', 'past', 'older', 'newer'],
    input: { type: 'duration' },
    operators: ['le', 'gt', 'lt', 'ge'],
    kinds: allKinds,
    columns: timestampColumns,
  },
]

const definitionsByField = new Map(
  filterDefinitions.map((definition) => [definition.field, definition]),
)

/** The definition of a record field a stored condition names, or null for a data field or one
this console no longer knows. */
export function getFilterDefinition(field: string): FilterDefinition | null {
  return definitionsByField.get(field) ?? null
}

/** The definitions a record kind's bar offers, in autocompletion order. */
export function definitionsFor(recordKind: RecordKind): FilterDefinition[] {
  return filterDefinitions.filter((definition) => definition.kinds.includes(recordKind))
}

/** The definitions a column's header quick filter offers for a record kind. */
export function definitionsForColumn(recordKind: RecordKind, column: string): FilterDefinition[] {
  return definitionsFor(recordKind).filter(
    (definition) => definition.columns?.[recordKind] === column,
  )
}

/** The field free text searches when no definition is picked, the record kind's own text, or
`null` where its records hold none to search. */
export function defaultTextField(recordKind: RecordKind): string | null {
  return { messages: 'data', logs: 'content', particles: null, alerts: null }[recordKind]
}

/** Rank `definitions` against a typed search, prefix matches on the label or an alias first,
then substring matches. An empty search keeps the registry order. */
export function matchDefinitions(
  definitions: FilterDefinition[],
  search: string,
): FilterDefinition[] {
  const normalized = search.trim().toLowerCase()
  if (normalized === '') {
    return definitions
  }

  const terms = (definition: FilterDefinition) => [
    definition.label.toLowerCase(),
    ...(definition.group == null ? [] : [definition.group.toLowerCase()]),
    ...definition.aliases,
  ]

  const prefixed = definitions.filter((definition) =>
    terms(definition).some((term) => term.startsWith(normalized)),
  )
  const contained = definitions.filter(
    (definition) =>
      !prefixed.includes(definition) && terms(definition).some((term) => term.includes(normalized)),
  )

  return [...prefixed, ...contained]
}
