import { defineStore } from 'pinia'
import { computed } from 'vue'
import * as z from 'zod'

import { useAuth } from '@/api/auth'
import { useUserVariables } from '@/api/user-variables'
import { usePersisted } from '@/persistence'
import type { Workspace } from '@/workspace'

const IdsModel = z.array(z.string()).catch(() => [])

const personalVariable = 'console/dashboards/personal'
const hiddenVariable = 'console/dashboards/hidden'

/** The dashboards Home switches between: the global ones an administrator set, then the user's
personal ones.

Global dashboards are a workspace field everyone reads. Personal dashboards, and the global ones a
user hid for themselves, are user variables so they follow the user to any browser.
*/
export const useDashboards = defineStore('dashboards', () => {
  const auth = useAuth()
  const variables = useUserVariables()

  let personal = $ref<string[]>([])
  let hidden = $ref<string[]>([])
  let loadedFor: string | null = null

  // The dashboard viewed last stays local, the way a browser reopens on its own last tab.
  const last = usePersisted({
    schema: ({ object, string }) => object({ id: string().nullable().default(null) }),
    methods: [{ type: 'local-storage' as const, key: 'dashboards-last' }],
  })

  /** Read the user's lists, once per user, since impersonating switches whose they are. */
  async function load() {
    const userId = auth.user?.id ?? null
    if (userId == null || loadedFor === userId) {
      return
    }

    loadedFor = userId
    const [personalIds, hiddenIds] = await Promise.all([
      variables.get(personalVariable, IdsModel),
      variables.get(hiddenVariable, IdsModel),
    ])
    personal = personalIds ?? []
    hidden = hiddenIds ?? []
  }

  /** The dashboards among `visible`, global first by name, then personal in the user's order. A
  workspace both global and personal lists once, as global. */
  function listed(visible: Workspace[]): Workspace[] {
    const globals = visible
      .filter((workspace) => workspace.global_dashboard && !hidden.includes(workspace.id))
      .sort((first, second) => first.name.localeCompare(second.name))
    const byId = new Map(visible.map((workspace) => [workspace.id, workspace]))
    const own = personal
      .map((id) => byId.get(id))
      .filter(
        (workspace): workspace is Workspace => workspace != null && !workspace.global_dashboard,
      )
    return [...globals, ...own]
  }

  async function setPersonal(id: string) {
    const add = (ids: string[]) => [...ids.filter((current) => current !== id), id]
    personal = add(personal)
    personal =
      (await variables.update(personalVariable, IdsModel, (ids) => add(ids ?? []))) ?? personal
  }

  async function removePersonal(id: string) {
    const remove = (ids: string[]) => ids.filter((current) => current !== id)
    personal = remove(personal)
    personal =
      (await variables.update(personalVariable, IdsModel, (ids) => remove(ids ?? []))) ?? personal
  }

  /** Hide or show global dashboard `id` for this user alone. */
  async function setHidden(id: string, isHidden: boolean) {
    const change = (ids: string[]) =>
      isHidden
        ? [...ids.filter((current) => current !== id), id]
        : ids.filter((current) => current !== id)
    hidden = change(hidden)
    hidden =
      (await variables.update(hiddenVariable, IdsModel, (ids) => change(ids ?? []))) ?? hidden
  }

  return {
    load,
    listed,
    setPersonal,
    removePersonal,
    setHidden,
    isPersonal: (id: string) => personal.includes(id),
    isHidden: (id: string) => hidden.includes(id),
    last,
    personal: computed(() => personal),
  }
})
