import type { ParticleTypeInfo } from '@/api/components'
import { LevelModel } from '@/api/shared'
import type { FilterOperator } from '@/filters/model'
import { toTitle } from '@/utilities'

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
  /** The particle type a data field is declared on, which picking the field narrows the view to. */
  particleType?: string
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

/** The value input and operators a data field's JSON schema compares by. Every data field also
asks whether a record carries it at all. */
function dataFieldDomain(
  schema: Record<string, unknown>,
): Pick<FilterDefinition, 'input' | 'operators'> {
  const choices = schema.enum
  if (Array.isArray(choices) && choices.every((choice) => typeof choice === 'string')) {
    return { input: { type: 'enum', options: choices }, operators: ['eq', 'ne', 'exists'] }
  }

  switch (schema.type) {
    case 'number':
    case 'integer':
      return { input: { type: 'number' }, operators: [...orderedOperators, 'exists'] }
    case 'boolean':
      return { input: { type: 'boolean' }, operators: ['eq', 'ne', 'exists'] }
    case 'string':
      return { input: { type: 'text' }, operators: [...textOperators, 'exists'] }
    default:
      return { input: { type: 'text' }, operators: ['exists', 'eq', 'ne'] }
  }
}

/** A definition for each data field the particle `types` declare, grouped under its type, so a
field two types declare is offered once for each. */
export function dataFieldDefinitions(types: readonly ParticleTypeInfo[]): FilterDefinition[] {
  return types.flatMap((type) =>
    type.fields.map((field): FilterDefinition => ({
      field: `data.${field.name}`,
      label: toTitle(field.name),
      group: toTitle(type.type),
      particleType: type.type,
      aliases: [field.name.toLowerCase(), type.type.toLowerCase()],
      kinds: ['particles'],
      ...dataFieldDomain(field.schema),
    })),
  )
}

/** What a definition is listed by, unique where two types declare one field name. */
export function definitionKey(definition: FilterDefinition): string {
  return definition.particleType == null
    ? definition.field
    : `${definition.particleType}/${definition.field}`
}

/** The name a field reads as in the bar, a data field's type leading it. */
export function describeDefinition(definition: FilterDefinition): string {
  return definition.group == null ? definition.label : `${definition.group} › ${definition.label}`
}

/** The definition of `field` among `definitions`, then among the record fields, or `null` for a
field neither knows, such as one a particle type no longer declares. */
export function findDefinition(
  definitions: readonly FilterDefinition[],
  field: string,
): FilterDefinition | null {
  return definitions.find((definition) => definition.field === field) ?? getFilterDefinition(field)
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
then substring matches. An empty search keeps the registry order.

Record fields lead the data fields, unless the search starts on `data`, which brings the data
fields forward. A search starting `data.` names a data field by path, matched by what follows the
dot.
*/
export function matchDefinitions(
  definitions: FilterDefinition[],
  search: string,
): FilterDefinition[] {
  const normalized = search.trim().toLowerCase()
  if (normalized === '') {
    return definitions
  }

  const isDataPath = normalized.startsWith('data.')
  const prefersData = isDataPath || 'data'.startsWith(normalized)
  const wanted = isDataPath ? normalized.slice('data.'.length) : normalized
  const searched = isDataPath
    ? definitions.filter((definition) => definition.particleType != null)
    : definitions

  const terms = (definition: FilterDefinition) => [
    definition.label.toLowerCase(),
    ...(definition.group == null ? [] : [definition.group.toLowerCase()]),
    ...definition.aliases,
  ]

  const prefixed = searched.filter((definition) =>
    terms(definition).some((term) => term.startsWith(wanted)),
  )
  const contained = searched.filter(
    (definition) =>
      !prefixed.includes(definition) && terms(definition).some((term) => term.includes(wanted)),
  )

  const ranked = [...prefixed, ...contained]
  const isData = (definition: FilterDefinition) => definition.particleType != null
  // Record fields the search begins lead. A search on a portion of the word `data` is then on its
  // way to `data.`, so every data field follows them, `d` still opening on "Direction".
  const leading = isDataPath
    ? ranked
    : [
        ...prefixed.filter((item) => !isData(item)),
        ...(prefersData ? definitions.filter(isData) : []),
      ]
  return [...leading, ...ranked.filter((definition) => !leading.includes(definition))]
}
