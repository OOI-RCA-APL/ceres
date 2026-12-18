<script lang="ts" setup>
import { useAuth } from '@/api/auth'
import { useDashboards } from '@/dashboards'
import icons from '@/icons'
import { inStandardOrder, type Workspace } from '@/workspace'
import { useWorkspaceShortcuts } from '@/workspace-shortcuts'

const { workspaces } = defineProps<{
  /** Every workspace the user can see. */
  workspaces: Workspace[]
}>()

const auth = useAuth()
const dashboards = useDashboards()
const shortcuts = useWorkspaceShortcuts()

let search = $ref('')

type ListingGroup = { title: string; workspaces: Workspace[] }

const matching = $computed(() => {
  const needle = search.trim().toLocaleLowerCase()
  if (needle === '') {
    return workspaces
  }

  return workspaces.filter(
    (workspace) =>
      workspace.name.toLocaleLowerCase().includes(needle) ||
      workspace.scope.toString().toLocaleLowerCase().includes(needle),
  )
})

const byId = $computed(() => new Map(matching.map((workspace) => [workspace.id, workspace])))

function resolve(ids: readonly string[]): Workspace[] {
  return ids
    .map((id) => byId.get(id))
    .filter((workspace): workspace is Workspace => workspace != null)
}

// Pinned and recent repeat a workspace that also sits in its placement's group, the way a
// browser's bookmarks repeat pages found elsewhere.
const groups = $computed((): ListingGroup[] => {
  const isPrivate = (workspace: Workspace) => workspace.owner_id != null
  const shared = matching.filter((workspace) => !isPrivate(workspace))
  const components = Map.groupBy(
    shared.filter((workspace) => !workspace.scope.isEngine),
    (workspace) => workspace.scope.toString(),
  )

  return [
    { title: 'Pinned', workspaces: resolve(shortcuts.pinned) },
    {
      title: 'Recent',
      workspaces: resolve(shortcuts.recent).filter(
        (workspace) => !shortcuts.isPinned(workspace.id),
      ),
    },
    {
      title: 'Global',
      workspaces: inStandardOrder(shared.filter((workspace) => workspace.scope.isEngine)),
    },
    ...[...components.entries()]
      .sort(([first], [second]) => first.localeCompare(second))
      .map(([address, placed]) => ({ title: address, workspaces: inStandardOrder(placed) })),
    {
      title: 'Private',
      workspaces: inStandardOrder(
        matching.filter((workspace) => workspace.owner_id === auth.user?.id),
      ),
    },
  ].filter((group) => group.workspaces.length > 0)
})

function isDashboard(workspace: Workspace): boolean {
  return workspace.global_dashboard || dashboards.isPersonal(workspace.id)
}

function togglePin(workspace: Workspace) {
  void (shortcuts.isPinned(workspace.id)
    ? shortcuts.unpin(workspace.id)
    : shortcuts.pin(workspace.id))
}

void dashboards.load()
</script>

<template>
  <div class="flex flex-col gap-4">
    <c-input
      v-model="search"
      aria-label="Search Workspaces"
      :icon="icons.search"
      placeholder="Search Workspaces"
      size="sm"
    />
    <c-panel v-for="group in groups" :key="group.title" :title="group.title">
      <c-list flush>
        <c-list-item
          v-for="workspace in group.workspaces"
          :key="workspace.id"
          :data-listed-workspace="workspace.id"
          :to="shortcuts.link(workspace)"
        >
          <c-text class="min-w-0 grow truncate" variant="body2">{{ workspace.name }}</c-text>
          <c-badge v-if="isDashboard(workspace)" color="neutral" size="sm" variant="subtle">
            Dashboard
          </c-badge>
          <c-badge v-if="workspace.owner_id != null" color="neutral" size="sm" variant="subtle">
            Private
          </c-badge>
          <c-text class="text-muted" variant="mono-sm">{{ workspace.scope.toString() }}</c-text>
          <c-button
            :aria-label="shortcuts.isPinned(workspace.id) ? 'Unpin From Drawer' : 'Pin To Drawer'"
            color="neutral"
            :icon="shortcuts.isPinned(workspace.id) ? icons.unpin : icons.pin"
            size="xs"
            variant="ghost"
            @click.prevent.stop="togglePin(workspace)"
          />
        </c-list-item>
      </c-list>
    </c-panel>
    <c-text v-if="groups.length === 0" class="text-muted text-center" variant="body2">
      No workspaces match.
    </c-text>
  </div>
</template>
