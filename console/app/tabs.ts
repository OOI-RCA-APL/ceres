import { defineStore } from 'pinia'
import { computed, type MaybeRefOrGetter, reactive, toRefs, toValue } from 'vue'
import type { Router } from 'vue-router'
import * as z from 'zod'

import { engineRoot } from '@/api/address'
import { useUserVariables } from '@/api/user-variables'
import { usePersisted } from '@/persistence'

export type TabSet = z.infer<typeof TabSetModel>
export const TabSetModel = z.object({
  open: z.array(z.string()).catch(() => []),
  closed: z.array(z.string()).catch(() => []),
})

export const TabSetsModel = z.record(z.string(), TabSetModel).catch(() => ({}))

/** The user variable holding every strip's tab set, keyed by placement, so every strip reads in one
request. */
const tabsVariableName = 'console/workspaces/open'

const emptySet: TabSet = { open: [], closed: [] }

const RequestedWorkspacesModel = z.object({ workspace: z.array(z.string()).default([]) })

/** Name a strip's address carries when it is asking for workspaces to be shown.

Tied to the field above so the writers below and the readers of the query cannot drift apart.
*/
export const workspaceQueryKey = 'workspace' satisfies keyof z.infer<
  typeof RequestedWorkspacesModel
>

/** Workspaces the address is asking a page to show, which may name more than one.

The address asks rather than records. A page reads this on arrival, opens what it names, and
empties `workspace` here, which takes the name back out of the bar so a stale address never
contradicts later changes to the strip. Links are made deliberately, by the share actions.
*/
export function useRequestedWorkspaces(router: Router) {
  return usePersisted({
    schema: RequestedWorkspacesModel,
    methods: [{ type: 'url' as const, router }],
  })
}

/** The workspace browser, which hosts the tabs of the workspaces placed on the engine. */
export const workspacesPage = '/workspaces'

/** The address of the workspace browser showing workspace `id`. */
export function workspacePage(id: string): string {
  return `${workspacesPage}/${id}`
}

/** The page whose tabs hold the workspaces placed on `placement`. */
export function placementPage(placement: string): string {
  return placement === engineRoot ? workspacesPage : `/components/${placement}`
}

/** Resolve a strip's effective tabs from its defaults and the user's set.

The result is `(defaults - closed) + open`, ordered by `open` first and then by whatever defaults
remain, in the order they were given. Identifiers resolve against `pool` and are never repaired, so
a workspace the user has lost access to drops off the strip and returns if access is restored, and
a deleted one is ignored.

`identify` reads an item's identifier, keeping this independent of the tab type.

`pool` is what identifiers resolve against, defaulting to the defaults themselves. The Workspaces
page's strip passes every workspace the user can see because a workspace placed on a component may
be opened there while never belonging to the engine root's defaults.
*/
export function resolveTabs<T>(
  defaults: T[],
  set: TabSet,
  identify: (item: T) => string,
  pool: T[] = defaults,
): T[] {
  const byId = new Map(pool.map((item) => [identify(item), item]))
  const closed = new Set(set.closed)

  const opened = set.open.map((id) => byId.get(id)).filter((item): item is T => item !== undefined)

  const openedIds = new Set(opened.map(identify))
  const remaining = defaults.filter(
    (item) => !openedIds.has(identify(item)) && !closed.has(identify(item)),
  )

  return [...opened, ...remaining]
}

// `toRefs` keeps the store writing through to the persisted object, which Pinia would otherwise
// copy into state of its own that never reaches storage.
const useLastWorkspaces = defineStore('last-workspaces', () =>
  toRefs(
    usePersisted({
      schema: ({ object, record, string }) =>
        object({ ids: record(string(), string()).default({}) }),
      methods: [{ type: 'local-storage' as const, key: 'workspace-tabs-last' }],
    }),
  ),
)

/** The workspace last shown on `placement`'s tabs, which its page reopens on.

Held per device rather than in the tab set because which tab you were last on is a browsing
position rather than a preference, so it belongs with the rest of the local view state. One store
holds every placement's, so a link elsewhere, such as the drawer's, follows each change.

An identifier is remembered rather than a position so a workspace that moves in the strip is
still the one that reopens, and one that is closed or lost falls back to the first tab.
*/
export function useLastWorkspace(placement: MaybeRefOrGetter<string>) {
  const last = useLastWorkspaces()
  return reactive({
    id: computed({
      get: (): string | null => last.ids[toValue(placement)] ?? null,
      set: (id: string | null) => {
        const { [toValue(placement)]: _replaced, ...others } = last.ids
        last.ids = id == null ? others : { ...others, [toValue(placement)]: id }
      },
    }),
  })
}

export const useTabs = defineStore('tabs', () => {
  const variables = useUserVariables()
  let sets = $ref<Record<string, TabSet>>({})
  let loaded = $ref(false)

  /** Read every strip's set once. A user who has never arranged a strip has no variable at all,
  which is the starting state and not a failure.
  */
  async function load() {
    if (loaded) {
      return
    }

    try {
      sets = (await variables.get(tabsVariableName, TabSetsModel)) ?? {}
    } catch {
      sets = {}
    }

    loaded = true
  }

  function setFor(placement: string): TabSet {
    return sets[placement] ?? emptySet
  }

  function isTouched(placement: string): boolean {
    return sets[placement] !== undefined
  }

  /** Apply `change` to one strip's set, here at once and on the engine against whatever other
  windows wrote there since, so a change made elsewhere to this or another strip is kept. */
  async function change(placement: string, apply: (set: TabSet) => TabSet | null) {
    const local = apply(setFor(placement))
    if (local == null) {
      return
    }

    sets = { ...sets, [placement]: local }
    const written = await variables.update(tabsVariableName, TabSetsModel, (current) => {
      const stored = current ?? {}
      const next = apply(stored[placement] ?? emptySet)
      return next == null ? stored : { ...stored, [placement]: next }
    })
    if (written != null) {
      sets = written
    }
  }

  // Opening clears any record of the workspace having been closed so the two lists never
  // disagree about one workspace.
  async function open(placement: string, id: string) {
    await openMany(placement, [id])
  }

  // Closing records the identifier rather than only dropping it from `open` because a workspace
  // that is one of the defaults would otherwise reappear the moment anything else changed.
  async function close(placement: string, id: string) {
    await closeMany(placement, [id])
  }

  async function openMany(placement: string, ids: string[]) {
    await change(placement, (set) => {
      const added = ids.filter((id) => !set.open.includes(id))
      if (added.length === 0) {
        return null
      }

      return {
        open: [...set.open, ...added],
        closed: set.closed.filter((current) => !ids.includes(current)),
      }
    })
  }

  async function closeMany(placement: string, ids: string[]) {
    const closing = new Set(ids)
    await change(placement, (set) => ({
      open: set.open.filter((current) => !closing.has(current)),
      closed: [...new Set([...set.closed, ...ids])],
    }))
  }

  /** Put a workspace on the strip at a given position.

  The resolved order is passed in because it depends on the strip's defaults, which the set itself
  does not hold. Positioning between two tabs means naming every position, exactly as dragging one
  does so this writes the whole order rather than appending.
  */
  async function openAt(placement: string, id: string, resolved: string[], index: number) {
    const ids = resolved.filter((current) => current !== id)
    ids.splice(Math.max(0, Math.min(index, ids.length)), 0, id)
    await reorder(placement, ids)
  }

  /** Put a workspace on the strip directly after another one.

  Falling back to opening at the end covers the workspace it was to sit beside not being on the
  strip at all, in which case there is no beside to speak of.
  */
  async function openBeside(placement: string, id: string, afterId: string, resolved: string[]) {
    const others = resolved.filter((current) => current !== id)
    const index = others.indexOf(afterId)
    if (index < 0) {
      await open(placement, id)
      return
    }

    await openAt(placement, id, others, index + 1)
  }

  // Dragging a tab positions every tab in the strip so the whole resolved order becomes explicit.
  async function reorder(placement: string, ids: string[]) {
    await change(placement, (set) => ({
      open: ids,
      closed: set.closed.filter((current) => !ids.includes(current)),
    }))
  }

  // A first login inherits a starting set. A strip the user has already arranged is theirs, so
  // seeding never overwrites one, here or written by another window first.
  async function seed(placement: string, ids: string[]) {
    if (isTouched(placement)) {
      return
    }

    await variables.update(tabsVariableName, TabSetsModel, (current) => {
      const stored = current ?? {}
      return stored[placement] != null
        ? stored
        : { ...stored, [placement]: { open: ids, closed: [] } }
    })
    sets = { ...sets, [placement]: sets[placement] ?? { open: ids, closed: [] } }
  }

  return {
    load,
    setFor,
    isTouched,
    open,
    openAt,
    openBeside,
    openMany,
    close,
    closeMany,
    reorder,
    seed,
  }
})
