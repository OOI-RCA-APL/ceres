<script lang="ts" setup>
import { computed, watch } from 'vue'

import { engineRoot } from '@/api/address'
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import icons from '@/icons'
import { usePersisted } from '@/persistence'
import { useLastWorkspace, workspacePage, workspacesPage } from '@/tabs'
import type { Workspace } from '@/workspace'
import { useWorkspaceShortcuts } from '@/workspace-shortcuts'

const { rowClass } = defineProps<{
  /** The drawer's row look, shared with its other rows. */
  rowClass: string
}>()

const engine = useEngine()
const shortcuts = useWorkspaceShortcuts()

// Returning to the workspace browser lands on the tab last shown, the way reopening a web browser
// does. Its bare address is the new-tab listing.
const lastWorkspace = useLastWorkspace(engineRoot)
const browserLink = $computed(() =>
  lastWorkspace.id == null ? workspacesPage : workspacePage(lastWorkspace.id),
)

const group = usePersisted({
  schema: ({ object, boolean }) => object({ expanded: boolean().default(true) }),
  methods: [{ type: 'local-storage' as const, key: ['drawer-workspaces'] }],
})

watch(
  () => engine.auth.user?.id,
  (userId) => {
    if (userId != null) {
      void shortcuts.load(userId)
    }
  },
  { immediate: true },
)

const byId = $computed(
  () => new Map(engine.workspaces.all.map((workspace) => [workspace.id, workspace])),
)

/** Pinned first in the user's order, then the recent ones not already pinned. A workspace the user
can no longer see drops out, and returns if access does. */
const listed = $computed(() => {
  const pinned = shortcuts.pinned.flatMap((id) => byId.get(id) ?? [])
  const recent = shortcuts.recent
    .filter((id) => !shortcuts.isPinned(id))
    .flatMap((id) => byId.get(id) ?? [])
  return [
    ...pinned.map((workspace) => ({ workspace, isPinned: true })),
    ...recent.map((workspace) => ({ workspace, isPinned: false })),
  ]
})

// Which listed workspaces hold this user's uncommitted changes, marked so nothing waits unseen.
const drafts = useQuery({
  queryKey: computed(() => [
    'drawer-workspace-drafts',
    listed.map(({ workspace }) => workspace.id),
  ]),
  queryFn: () => engine.workspaces.getEdits(listed.map(({ workspace }) => workspace.id)),
})
const drafted = $computed(() => new Set((drafts.data.value ?? []).map((edit) => edit.workspace_id)))

function placeOf(workspace: Workspace) {
  return workspace.scope.isEngine ? 'Global' : workspace.scope.toString()
}

let isChoosing = $ref(false)

async function choose(workspace: Workspace) {
  isChoosing = false
  await shortcuts.show(workspace)
}
</script>

<template>
  <div>
    <!-- A workspace row dropped here is made global, the same as one dropped on a component
    below is associated with it. -->
    <nuxt-link
      active-class="bg-selected text-primary"
      :class="rowClass"
      data-workspace-drop-placement="@"
      :to="browserLink"
    >
      <c-icon class="size-5" :name="icons.workspace" />
      <span class="grow">Workspaces</span>
      <c-button
        :aria-label="group.expanded ? 'Collapse Workspaces' : 'Expand Workspaces'"
        color="neutral"
        :icon="group.expanded ? icons.menuDown : icons.menuLeft"
        size="xs"
        variant="ghost"
        @click.stop.prevent="group.expanded = !group.expanded"
      />
    </nuxt-link>
    <template v-if="group.expanded">
      <button
        v-for="{ workspace, isPinned } in listed"
        :key="workspace.id"
        :class="[rowClass, 'pl-11', shortcuts.shown === workspace.id && 'text-primary']"
        :data-drawer-workspace="workspace.id"
        type="button"
        @click="shortcuts.show(workspace)"
      >
        <span class="min-w-0 grow truncate text-left">{{ workspace.name }}</span>
        <c-tooltip v-if="drafted.has(workspace.id)" text="Uncommitted changes">
          <span aria-label="Uncommitted Changes" class="bg-warning size-1.5 rounded-full" />
        </c-tooltip>
        <c-icon
          v-if="workspace.owner_id != null"
          aria-label="Private"
          class="text-muted size-3.5 shrink-0"
          :name="icons.locked"
        />
        <c-icon
          v-if="isPinned"
          aria-label="Pinned"
          class="text-muted size-3.5 shrink-0"
          :name="icons.pin"
        />
        <c-text class="text-muted max-w-24 shrink-0 truncate" variant="mono-xs">
          {{ placeOf(workspace) }}
        </c-text>
      </button>
      <button :class="[rowClass, 'text-muted pl-11']" type="button" @click="isChoosing = true">
        All Workspaces
      </button>
    </template>

    <c-modal
      v-model:open="isChoosing"
      title="All Workspaces"
      :ui="{ content: 'w-[520px] max-w-[95vw]' }"
    >
      <template #body>
        <c-workspace-chooser
          class="border-default rounded-md border"
          empty="There are no workspaces you can see."
          @select="choose"
        />
      </template>
    </c-modal>
  </div>
</template>
