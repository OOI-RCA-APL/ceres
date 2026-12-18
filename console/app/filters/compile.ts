import type { RecordKind } from '@/filters/definitions'
import { filterQueryModel, isBlock } from '@/filters/model'
import type { FilterCondition, FilterItem, FilterQuery } from '@/filters/model'

/** A compiled filter: the record APIs' `address` key, which a workspace resolves against its
placement, and the rest of the query as one `where` condition tree in JSON. */
export type CompiledFilter = Record<string, unknown>

/** Resolves an address condition's selector, such as a workspace resolving a relative one. */
export type ConditionAddressResolver = (selector: string) => string

/** Whether a condition value counts as set. Blank text is an unfinished condition, not a
filter for the empty string. */
export function hasValue(value: unknown): boolean {
  if (value == null) {
    return false
  }

  if (typeof value === 'string') {
    return value.trim() !== ''
  }

  return true
}

type ConditionTree = Record<string, unknown>

function conditionTree(
  condition: FilterCondition,
  resolve: ConditionAddressResolver | undefined,
): ConditionTree | null {
  if (!hasValue(condition.value)) {
    return null
  }

  const value =
    condition.field === 'address' && resolve != null && typeof condition.value === 'string'
      ? resolve(condition.value)
      : condition.value

  return { [condition.field]: { [condition.operator]: value } }
}

function itemTree(
  item: FilterItem,
  resolve: ConditionAddressResolver | undefined,
): ConditionTree | null {
  if (!isBlock(item)) {
    return conditionTree(item, resolve)
  }

  const children = item.children
    .map((child) => itemTree(child, resolve))
    .filter((child) => child != null)

  if (children.length === 0) {
    return null
  }

  return children.length === 1 ? children[0]! : { [item.op]: children }
}

/** Compile the bar's query into the filter the record APIs accept.

Root items are implicitly `and`ed. The first root condition of `address` equal to a selector
becomes the `address` key, left for the caller to resolve and to default, and every other item
joins the `where` tree, whose address selectors `resolve` rewrites.
*/
export function compileQuery(
  query: FilterQuery,
  resolve?: ConditionAddressResolver,
): CompiledFilter {
  const lifted = query.find(
    (item): item is FilterCondition =>
      !isBlock(item) && item.field === 'address' && item.operator === 'eq' && hasValue(item.value),
  )

  const trees = query
    .filter((item) => item !== lifted)
    .map((item) => itemTree(item, resolve))
    .filter((tree) => tree != null)

  const result: CompiledFilter = {}
  if (lifted != null) {
    result.address = lifted.value
  }

  if (trees.length > 0) {
    result.where = JSON.stringify(trees.length === 1 ? trees[0] : { and: trees })
  }

  return result
}

/** Seed a query from a widget's stored flat filter, the migration for workspaces saved
before the bar existed. Only fields with a condition counterpart become conditions. */
export function seedQueryFromFilter(
  filter: Record<string, unknown>,
  recordKind: RecordKind,
): FilterQuery {
  const stored = Object.entries(filter)
    .filter(([, value]) => hasValue(value))
    .map(([kind, value]) => ({ kind, value }))

  return filterQueryModel(recordKind).parse(stored)
}
