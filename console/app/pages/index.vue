<script lang="ts" setup>
import { computed, watch } from 'vue'

import { useAccess } from '@/api/access'
import { engineRoot } from '@/api/address'
import { useAuth } from '@/api/auth'
import { useDashboards } from '@/dashboards'
import icons from '@/icons'
import { workspacesPage } from '@/tabs'
import { useWorkspaces, type Workspace } from '@/workspace'
import { useWorkspaceShortcuts } from '@/workspace-shortcuts'

const access = useAccess()
const auth = useAuth()
const dashboards = useDashboards()
const shortcuts = useWorkspaceShortcuts()
const workspaces = useWorkspaces()

// Signed out the store holds nothing, so the workspaces shown to everyone are asked for once here.
let signedOutVisible = $ref<Workspace[]>([])

const visible = $computed(() =>
  auth.user == null ? signedOutVisible : (workspaces.all as Workspace[]),
)

const listed = $computed(() =>
  auth.user == null
    ? dashboards
        .listed(signedOutVisible)
        .filter((workspace) => workspace.global_dashboard && workspace.show_when_logged_out)
        .slice(0, 1)
    : dashboards.listed(visible),
)

// Reopens on the dashboard viewed last, and on the first when that one is gone.
const shownId = $computed({
  get: () =>
    listed.find((workspace) => workspace.id === dashboards.last.id)?.id ?? listed[0]?.id ?? null,
  set: (id) => {
    dashboards.last.id = id
  },
})

const switcherItems = computed(() =>
  listed.map((workspace) => ({ label: workspace.name, value: workspace.id })),
)

const byId = $computed(() => new Map(visible.map((workspace) => [workspace.id, workspace])))

function resolve(ids: readonly string[]): Workspace[] {
  return ids
    .map((id) => byId.get(id))
    .filter((workspace): workspace is Workspace => workspace != null)
}

const pinned = $computed(() => resolve(shortcuts.pinned))
const recent = $computed(() =>
  resolve(shortcuts.recent).filter((workspace) => !shortcuts.isPinned(workspace.id)),
)

// What an administrator may make the first global dashboard, the deployment's own workspaces.
const choosable = $computed(() =>
  visible
    .filter((workspace) => workspace.scope.isEngine && workspace.owner_id == null)
    .map((workspace) => ({ label: workspace.name, value: workspace.id })),
)

const canChoose = $computed(() => access.canManage(engineRoot))

async function choose(id: string) {
  await workspaces.update(id, { global_dashboard: true })
  await workspaces.refresh()
  dashboards.last.id = id
}

if (auth.user == null) {
  signedOutVisible = await workspaces.getAll().catch(() => [])
} else {
  await Promise.all([workspaces.load(), dashboards.load(), shortcuts.load(auth.user.id)])
}

// A shown dashboard counts as shown in the drawer's recent workspaces, as it does in the browser.
watch(
  () => shownId,
  (id) => {
    if (id != null && auth.user != null) {
      void shortcuts.touch(id)
    }
  },
  { immediate: true },
)
</script>

<template>
  <c-full-page fill root>
    <div v-if="shownId != null" class="flex min-h-0 flex-1 flex-col">
      <!-- One dashboard needs no switcher, so the row only appears once there is a choice. -->
      <nav
        v-if="listed.length > 1"
        aria-label="Dashboards"
        class="flex shrink-0 items-center border-b border-default px-3 py-1"
      >
        <c-tabs
          v-model="shownId"
          color="neutral"
          :content="false"
          :items="switcherItems"
          size="xs"
          variant="pill"
        />
      </nav>
      <div class="min-h-0 flex-1 overflow-auto">
        <c-workspace :id="shownId" :key="shownId" />
      </div>
    </div>

    <div
      v-else-if="auth.user == null"
      class="flex flex-1 flex-col items-center justify-center gap-4 text-muted"
    >
      <c-icon :name="icons.locked" size="32" />
      <c-button color="primary" label="Log In" to="/login" />
    </div>

    <!-- With no dashboard Home offers the user's own ways into their workspaces. -->
    <div v-else class="mx-auto flex w-full max-w-2xl flex-col gap-4 p-4">
      <c-panel v-if="pinned.length > 0" title="Pinned">
        <c-list flush>
          <c-list-item
            v-for="workspace in pinned"
            :key="workspace.id"
            :to="shortcuts.link(workspace)"
          >
            <c-text class="truncate" variant="body2">{{ workspace.name }}</c-text>
          </c-list-item>
        </c-list>
      </c-panel>
      <c-panel v-if="recent.length > 0" title="Recent">
        <c-list flush>
          <c-list-item
            v-for="workspace in recent"
            :key="workspace.id"
            :to="shortcuts.link(workspace)"
          >
            <c-text class="truncate" variant="body2">{{ workspace.name }}</c-text>
          </c-list-item>
        </c-list>
      </c-panel>
      <div class="flex items-center justify-end gap-2">
        <c-select-menu
          v-if="canChoose && choosable.length > 0"
          aria-label="Choose Dashboard"
          :items="choosable"
          placeholder="Choose Dashboard"
          size="sm"
          value-key="value"
          @update:model-value="(id: string) => choose(id)"
        />
        <c-button color="primary" label="Open Workspaces" size="sm" :to="workspacesPage" />
      </div>
    </div>
  </c-full-page>
</template>
