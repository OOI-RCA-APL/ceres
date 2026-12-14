import { defineStore } from 'pinia'

import { useDialogs } from '@/dialogs'
import { useNavigation } from '@/navigation'
import { workspaceQueryKey } from '@/tabs'
import type { Widget } from '@/workspace/models'

/** Widgets built outside any workspace, such as on the Engine page, on their way into one.

Adding them takes that workspace's live edit session, which only exists once the workspace is open,
so they wait here by workspace ID until it mounts and takes them.
*/
export const useWidgetDeliveries = defineStore('widget-deliveries', () => {
  const pending = new Map<string, Widget[]>()

  /** Hold `widgets` for the workspace `id`, after any already waiting for it. */
  function send(id: string, widgets: Widget[]) {
    pending.set(id, [...(pending.get(id) ?? []), ...widgets])
  }

  /** The widgets waiting for the workspace `id`, handed over once. */
  function take(id: string): Widget[] {
    const widgets = pending.get(id) ?? []
    pending.delete(id)
    return widgets
  }

  /** Ask which workspace takes `widgets`, then open it on its page, where they land at the end. */
  function addToWorkspace(widgets: Widget[]) {
    if (widgets.length === 0) {
      return
    }

    const dialogs = useDialogs()
    const navigation = useNavigation()
    dialogs.addToWorkspace(widgets).onOk(async (workspace) => {
      send(workspace.id, widgets)
      const path = workspace.scope.isEngine ? '/' : `/components/${workspace.scope.toString()}`
      await navigation.push({ path, query: { [workspaceQueryKey]: [workspace.id] } })
    })
  }

  return { send, take, addToWorkspace }
})
