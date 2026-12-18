import { defineStore } from 'pinia'
import { computed } from 'vue'
import * as z from 'zod'

import { useUserVariables } from '@/api/user-variables'
import { useNavigation } from '@/navigation'
import { placementPage, workspacePage, workspaceQueryKey } from '@/tabs'
import type { Workspace } from '@/workspace'

/** How many workspaces the drawer remembers as recently shown, beside the pinned ones. */
export const recentWorkspaceLimit = 5

const IdsModel = z.array(z.string()).catch(() => [])

/** The workspaces the drawer lists for the user: the ones they pinned, then the ones they showed
last.

Each list is a user variable of its own, so pinning in one window and browsing in another never
overwrite each other, and both follow the user to any browser.
*/
export const useWorkspaceShortcuts = defineStore('workspace-shortcuts', () => {
  const variables = useUserVariables()
  const navigation = useNavigation()

  let pinned = $ref<string[]>([])
  let recent = $ref<string[]>([])
  /** The workspace a page shows now, which the drawer marks as current. */
  let shown = $ref<string | null>(null)
  let loadedFor: string | null = null

  /** Read `userId`'s lists, once per user, since impersonating switches who the drawer is for. */
  async function load(userId: string) {
    if (loadedFor === userId) {
      return
    }

    loadedFor = userId
    const [pins, recents] = await Promise.all([
      variables.get('console/workspaces/pinned', IdsModel),
      variables.get('console/workspaces/recent', IdsModel),
    ])
    pinned = pins ?? []
    recent = recents ?? []
  }

  async function pin(id: string) {
    pinned = [...pinned.filter((current) => current !== id), id]
    pinned =
      (await variables.update('console/workspaces/pinned', IdsModel, (current) => [
        ...(current ?? []).filter((existing) => existing !== id),
        id,
      ])) ?? pinned
  }

  async function unpin(id: string) {
    pinned = pinned.filter((current) => current !== id)
    pinned =
      (await variables.update('console/workspaces/pinned', IdsModel, (current) =>
        (current ?? []).filter((existing) => existing !== id),
      )) ?? pinned
  }

  /** Put `ids` in the order a drag in the drawer left them. */
  async function reorderPinned(ids: string[]) {
    pinned = ids
    pinned =
      (await variables.update('console/workspaces/pinned', IdsModel, (current) => {
        const kept = new Set(current ?? [])
        // A pin another window added since keeps its place at the end, one it removed stays gone.
        return [
          ...ids.filter((id) => kept.has(id)),
          ...(current ?? []).filter((id) => !ids.includes(id)),
        ]
      })) ?? pinned
  }

  /** Record that a page shows `id`, the most recent first. */
  async function touch(id: string) {
    shown = id
    if (recent[0] === id) {
      return
    }

    const remember = (ids: string[]) =>
      [id, ...ids.filter((current) => current !== id)].slice(0, recentWorkspaceLimit)
    recent = remember(recent)
    recent =
      (await variables.update('console/workspaces/recent', IdsModel, (current) =>
        remember(current ?? []),
      )) ?? recent
  }

  /** Where `workspace` shows: its own address in the browser, or its component's page asking for
  it. */
  function link(workspace: Workspace): string {
    if (workspace.scope.isEngine) {
      return workspacePage(workspace.id)
    }

    const query = new URLSearchParams({ [workspaceQueryKey]: workspace.id })
    return `${placementPage(workspace.scope.toString())}?${query}`
  }

  /** Show `workspace` on the page of its placement, the strip there opening it. */
  async function show(workspace: Workspace) {
    await navigation.push(link(workspace))
  }

  return {
    load,
    pin,
    unpin,
    reorderPinned,
    touch,
    link,
    show,
    isPinned: (id: string) => pinned.includes(id),
    pinned: computed(() => pinned),
    recent: computed(() => recent),
    shown: computed(() => shown),
  }
})
