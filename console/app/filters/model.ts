import { v7 } from 'uuid'
import * as z from 'zod'

import { defaultTextField } from '@/filters/definitions'
import type { RecordKind } from '@/filters/definitions'

/** How a condition compares its field with its value, the operators of a `where` tree. */
export type FilterOperator = z.infer<typeof FilterOperatorModel>
export const FilterOperatorModel = z.enum([
  'eq',
  'ne',
  'lt',
  'le',
  'gt',
  'ge',
  'contains',
  'starts-with',
  'ends-with',
  'exists',
])

/** One filter condition: a field, such as `type`, `timestamp` or `data.depth`, an operator and
a value. */
export type FilterCondition = z.infer<typeof FilterConditionModel>
export const FilterConditionModel = z.object({
  id: z.string().default(() => v7()),
  field: z.string(),
  operator: FilterOperatorModel,
  value: z.unknown(),
})

/** A logical-operator block holding conditions and nested blocks. */
export type FilterBlock = {
  id: string
  op: 'and' | 'or'
  children: FilterItem[]
}

export type FilterItem = FilterCondition | FilterBlock

export const FilterBlockModel: z.ZodType<FilterBlock> = z.object({
  id: z.string().default(() => v7()),
  op: z.enum(['and', 'or']),
  get children() {
    return z.array(FilterItemModel)
  },
}) as z.ZodType<FilterBlock>

export const FilterItemModel: z.ZodType<FilterItem> = z.union([
  FilterBlockModel,
  FilterConditionModel,
]) as z.ZodType<FilterItem>

/** The bar's whole query, a root list whose items are implicitly `and`ed. */
export type FilterQuery = FilterItem[]
export const FilterQueryModel = z.array(FilterItemModel)

/** The stored query of a `recordKind` view or source, which reads a query of the earlier
kind-and-value conditions by rewriting each one, and an unreadable query as none. */
export function filterQueryModel(recordKind: RecordKind) {
  return z
    .preprocess((stored) => convertedItems(stored, recordKind), FilterQueryModel)
    .catch(() => [])
}

type LegacyCondition = Pick<FilterCondition, 'field' | 'operator'>

/** The field and operator an earlier condition `kind` meant for `recordKind`, or `null` for
one with no counterpart, such as `data_contains` on JSON data or `after_hour`. */
function legacyCondition(kind: string, recordKind: RecordKind): LegacyCondition | null {
  const text = defaultTextField(recordKind)
  switch (kind) {
    case 'contains':
      return text == null ? null : { field: text, operator: 'contains' }
    case 'prefix':
      return text == null ? null : { field: text, operator: 'starts-with' }
    case 'suffix':
      return text == null ? null : { field: text, operator: 'ends-with' }
    case 'type':
    case 'address':
    case 'connection':
    case 'direction':
    case 'level':
      return { field: kind, operator: 'eq' }
    case 'type_contains':
      return { field: 'type', operator: 'contains' }
    case 'type_prefix':
      return { field: 'type', operator: 'starts-with' }
    case 'type_suffix':
      return { field: 'type', operator: 'ends-with' }
    case 'connection_contains':
      return { field: 'connection', operator: 'contains' }
    case 'min_level':
      return { field: 'level', operator: 'ge' }
    case 'max_level':
      return { field: 'level', operator: 'le' }
    case 'after':
      return { field: 'timestamp', operator: 'ge' }
    case 'before':
      return { field: 'timestamp', operator: 'lt' }
    case 'timespan':
      return { field: 'age', operator: 'le' }
    default:
      return null
  }
}

function convertedItems(stored: unknown, recordKind: RecordKind): unknown {
  if (!Array.isArray(stored)) {
    return stored
  }

  return stored.flatMap((item: unknown): unknown[] => {
    if (typeof item !== 'object' || item == null) {
      return [item]
    }

    if ('children' in item) {
      return [{ ...item, children: convertedItems(item.children, recordKind) }]
    }

    if (!('kind' in item) || typeof item.kind !== 'string') {
      return [item]
    }

    const converted = legacyCondition(item.kind, recordKind)
    if (converted == null) {
      return []
    }

    const { kind: _, ...rest } = item
    return [{ ...rest, ...converted }]
  })
}

export function isBlock(item: FilterItem): item is FilterBlock {
  return 'op' in item
}

export function createCondition(
  field: string,
  operator: FilterOperator = 'eq',
  value: unknown = null,
): FilterCondition {
  return { id: v7(), field, operator, value }
}

export function createBlock(op: 'and' | 'or', children: FilterItem[] = []): FilterBlock {
  return { id: v7(), op, children }
}

/** A query narrowed to one address and to `values` of `field`.

Several values join as alternatives to each other, so one view covers them all. No value leaves
the address on its own.
*/
export function scopedQuery(
  address: string,
  field: string,
  values: readonly string[],
): FilterQuery {
  const conditions = values.map((value) => createCondition(field, 'eq', value))
  return [
    createCondition('address', 'eq', address),
    ...(conditions.length > 1 ? [createBlock('or', conditions)] : conditions),
  ]
}

/** Every item in the query in render order, blocks before their children. */
export function flattenQuery(query: FilterQuery): FilterItem[] {
  return query.flatMap((item) => (isBlock(item) ? [item, ...flattenQuery(item.children)] : [item]))
}

/** The item carrying `id`, wherever it nests. */
export function findItem(query: FilterQuery, id: string): FilterItem | null {
  for (const item of flattenQuery(query)) {
    if (item.id === id) {
      return item
    }
  }

  return null
}

/** The query without the items in `ids`, dropping any block emptied by the removal. */
export function withoutItems(query: FilterQuery, ids: ReadonlySet<string>): FilterQuery {
  return query.flatMap((item): FilterItem[] => {
    if (ids.has(item.id)) {
      return []
    }

    if (isBlock(item)) {
      const children = withoutItems(item.children, ids)
      return children.length === 0 ? [] : [{ ...item, children }]
    }

    return [item]
  })
}

/** A deep copy of `items` under fresh IDs, the clipboard's paste form. */
export function withFreshIds(items: FilterItem[]): FilterItem[] {
  return items.map((item) =>
    isBlock(item)
      ? { ...item, id: v7(), children: withFreshIds(item.children) }
      : { ...item, id: v7() },
  )
}

/** Insert `items` at `index` of the root list, clamped to its bounds. */
export function withInserted(query: FilterQuery, items: FilterItem[], index: number): FilterQuery {
  const at = Math.max(0, Math.min(index, query.length))
  return [...query.slice(0, at), ...items, ...query.slice(at)]
}

/** Move the root-level items in `ids` to sit before the root index `index`, keeping their
relative order. Items nested inside blocks stay where they are. */
export function withMoved(
  query: FilterQuery,
  ids: ReadonlySet<string>,
  index: number,
): FilterQuery {
  const moving = query.filter((item) => ids.has(item.id))
  if (moving.length === 0) {
    return query
  }

  const kept = query.filter((item) => !ids.has(item.id))

  // The target index was counted on the full list, so the items before it that are moving
  // no longer occupy slots.
  const movedBefore = query.slice(0, index).filter((item) => ids.has(item.id)).length
  return withInserted(kept, moving, index - movedBefore)
}

/** The root-level items in `ids` grouped into one block of `op` standing where the first of
them stood. Nested items are left in place. */
export function withGrouped(
  query: FilterQuery,
  ids: ReadonlySet<string>,
  op: 'and' | 'or',
): FilterQuery {
  const first = query.findIndex((item) => ids.has(item.id))
  if (first === -1) {
    return query
  }

  const grouped = createBlock(
    op,
    query.filter((item) => ids.has(item.id)),
  )
  const result: FilterQuery = []
  for (const [index, item] of query.entries()) {
    if (index === first) {
      result.push(grouped)
    } else if (!ids.has(item.id)) {
      result.push(item)
    }
  }

  return result
}

/** The item `id` taken out of the block it nests in and put at root `index`, dropping any block
the removal empties. */
export function withMovedToRoot(query: FilterQuery, id: string, index: number): FilterQuery {
  const item = findItem(query, id)
  if (item == null) {
    return query
  }

  const without = withoutItems(query, new Set([id]))

  // The landing was counted against the list as drawn, so a group that emptied on the way out
  // leaves one slot fewer to count against.
  const survived = new Set(without.map((root) => root.id))
  const lost = query.slice(0, index).filter((root) => !survived.has(root.id)).length
  return withInserted(without, [item], index - lost)
}

/** The query with condition `id` carrying `changes`, wherever it nests. */
export function withCondition(
  query: FilterQuery,
  id: string,
  changes: Partial<Pick<FilterCondition, 'operator' | 'value'>>,
): FilterQuery {
  return query.map((item): FilterItem => {
    if (isBlock(item)) {
      return { ...item, children: withCondition(item.children, id, changes) }
    }

    return item.id === id ? { ...item, ...changes } : item
  })
}

/** The query with `item` added to the end of block `id`, wherever it nests. */
export function withAppendedTo(query: FilterQuery, id: string, item: FilterItem): FilterQuery {
  return query.map((current): FilterItem => {
    if (!isBlock(current)) {
      return current
    }

    if (current.id === id) {
      return { ...current, children: [...current.children, item] }
    }

    return { ...current, children: withAppendedTo(current.children, id, item) }
  })
}

/** The query with block `id` joining its children by `op`, wherever it nests. */
export function withBlockOp(query: FilterQuery, id: string, op: 'and' | 'or'): FilterQuery {
  return query.map((item): FilterItem => {
    if (!isBlock(item)) {
      return item
    }

    const children = withBlockOp(item.children, id, op)
    return item.id === id ? { ...item, op, children } : { ...item, children }
  })
}

/** The block `id` dissolved, its children standing where it stood. */
export function withUngrouped(query: FilterQuery, id: string): FilterQuery {
  return query.flatMap((item): FilterItem[] => {
    if (isBlock(item)) {
      if (item.id === id) {
        return item.children
      }

      return [{ ...item, children: withUngrouped(item.children, id) }]
    }

    return [item]
  })
}
