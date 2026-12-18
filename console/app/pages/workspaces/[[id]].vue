<script lang="ts" setup>
import { watch } from 'vue'
import { useRoute } from 'vue-router'

import { useAccess } from '@/api/access'
import { Address, engineRoot } from '@/api/address'
import { useAuth } from '@/api/auth'
import CWorkspaceHost from '@/components/c-workspace-host.vue'
import { useDialogs } from '@/dialogs'
import icons from '@/icons'
import { useNavigation } from '@/navigation'
import { resolveTabs, useTabs, workspacePage, workspacesPage } from '@/tabs'
import { inStandardOrder, useWorkspaces, type Workspace } from '@/workspace'

// One key for every address so switching tabs keeps the host, and the open workspace's state,
// mounted.
definePageMeta({ key: 'workspaces' })

const access = useAccess()
const auth = useAuth()
const dialogs = useDialogs()
const navigation = useNavigation()
const route = useRoute()
const tabs = useTabs()
const workspaces = useWorkspaces()

// The address names the showing workspace, so back and forward move between tabs and a tab's
// address is its share link.
const active = $computed({
  get: () => (typeof route.params.id === 'string' ? route.params.id : null),
  set: (id) => {
    void navigation.push(id == null ? workspacesPage : workspacePage(id))
  },
})

const placement = engineRoot
const placementAddress = Address.parse(engineRoot)

const canManage = $computed(() => access.canManage(placement))

// Adding a workspace here needs only view because a user without manage gets a private one, which
// nobody else sees.
const canCreate = $computed(() => access.canView(placement))

// Every workspace placed on the engine root that the caller can see. These are the deployment's
// own workspaces rather than any one component's.
let placedWorkspaces = $ref<Workspace[]>([])

// What a new user's tabs start from. Only the workspaces flagged `show_when_logged_out`.
const defaults = $computed(() =>
  placedWorkspaces.filter((workspace) => workspace.show_when_logged_out),
)

async function refreshPlaced() {
  placedWorkspaces = inStandardOrder(await workspaces.listScoped(placementAddress))
}

// The tabs here may hold a workspace placed on any component, so they resolve against everything
// the user can see rather than against the engine root's own list.
const tabWorkspaces = $computed(() =>
  resolveTabs(
    defaults,
    tabs.setFor(placement),
    (workspace) => workspace.id,
    workspaces.all as Workspace[],
  ),
)

// Tabs holding workspaces from more than one placement need each tab to say where it came from.
const showPlacement = $computed(() => tabWorkspaces.some((workspace) => !workspace.scope.isEngine))

// Anything the user can see that is not already on the tabs, which the add button offers. This
// page is not limited to one placement, so this spans every workspace they have access to.
const openableWorkspaces = $computed(() => {
  const shown = new Set(tabWorkspaces.map((workspace) => workspace.id))
  return (workspaces.all as Workspace[]).filter((workspace) => !shown.has(workspace.id))
})

let hostRef = $ref<InstanceType<typeof CWorkspaceHost> | null>(null)
let managing = $ref(false)

function share(ids: string[]) {
  void workspaces.copyLink(placement, ids)
}

function create() {
  dialogs.createWorkspace(placement).onOk(async (created) => {
    await tabs.open(placement, created.id)
    await refreshPlaced()
    hostRef?.showWorkspace(created.id)
  })
}

async function importFiles(files: File[]) {
  const imported = await workspaces.importWorkspaces(files, {
    scope: placementAddress,
    owner_id: canManage ? null : auth.user?.id,
  })

  await Promise.all(imported.map((workspace) => tabs.open(placement, workspace.id)))
  await refreshPlaced()
  if (imported.length > 0) {
    hostRef?.showWorkspace((imported[0] as Workspace).id)
  }
}

// Logged out, there is nothing to fetch and nothing to seed. The template shows a sign-in state
// instead.
if (auth.user != null) {
  await tabs.load()
  await refreshPlaced()

  // A first login seeds the tabs from the workspaces flagged `show_when_logged_out`. Seeding stops
  // once the user has arranged them, so it never overwrites their own choices.
  if (!tabs.isTouched(placement)) {
    await tabs.seed(
      placement,
      defaults.map((workspace) => workspace.id),
    )
  }
}

watch(
  () => workspaces.all,
  () => {
    void refreshPlaced()
  },
)
</script>

<template>
  <c-full-page fill root>
    <div
      v-if="auth.user == null"
      class="flex flex-1 flex-col items-center justify-center gap-4 text-muted"
    >
      <c-icon :name="icons.locked" size="32" />
      <c-button color="primary" label="Log In" to="/login" />
    </div>
    <c-workspace-host
      v-else
      ref="hostRef"
      v-model:active="active"
      addressed
      :adoptable="workspaces.all as Workspace[]"
      :can-create="canCreate"
      :can-manage="canManage"
      managed
      :openable="openableWorkspaces"
      :placement="placement"
      :show-placement="showPlacement"
      :workspaces="tabWorkspaces"
      @create="create"
      @import="importFiles"
      @manage="managing = true"
      @share="share"
    >
      <!-- With no tab open the page lists the deployment's workspaces to open one from. -->
      <template #empty>
        <div class="mx-auto w-full max-w-2xl p-4">
          <c-panel title="Workspaces">
            <c-component-workspaces-section
              :can-manage="canManage"
              :framed="false"
              :open-ids="tabWorkspaces.map((workspace) => workspace.id)"
              :placement="placement"
              :workspaces="placedWorkspaces"
              @close="(id: string) => hostRef?.close(id)"
              @open="(id: string) => hostRef?.showWorkspace(id)"
              @open-beside="(afterId: string, id: string) => hostRef?.openBeside(afterId, id)"
              @share="share"
            />
          </c-panel>
        </div>
      </template>
    </c-workspace-host>

    <c-modal v-model:open="managing" title="Manage Workspaces" :ui="{ content: 'w-[560px]' }">
      <template #body>
        <c-component-workspaces-section
          :can-manage="canManage"
          :open-ids="tabWorkspaces.map((workspace) => workspace.id)"
          :placement="placement"
          title="Workspaces"
          :workspaces="placedWorkspaces"
          @close="(id: string) => hostRef?.close(id)"
          @open="(id: string) => ((managing = false), hostRef?.showWorkspace(id))"
          @open-beside="(afterId: string, id: string) => hostRef?.openBeside(afterId, id)"
          @share="share"
        />
      </template>
    </c-modal>
  </c-full-page>
</template>
