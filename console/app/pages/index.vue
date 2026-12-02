<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'
import { computed, watch } from 'vue'

import { useAccess } from '@/api/access'
import { Address, engineRoot } from '@/api/address'
import { useAuth } from '@/api/auth'
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import CWorkspaceHost from '@/components/c-workspace-host.vue'
import { useDialogs } from '@/dialogs'
import icons from '@/icons'
import { resolveTabs, useTabs } from '@/tabs'
import { duration } from '@/time'
import { inStandardOrder, useWorkspaces, type Workspace } from '@/workspace'

const access = useAccess()
const auth = useAuth()
const dialogs = useDialogs()
const engine = useEngine()
const tabs = useTabs()
const workspaces = useWorkspaces()

const placement = engineRoot
const placementAddress = Address.parse(engineRoot)

const canManage = $computed(() => access.canManage(placement))

// Adding a workspace here needs only view because a user without manage gets a private one, which
// nobody else sees.
const canCreate = $computed(() => access.canView(placement))

// Every workspace placed on the engine root that the caller can see, which the overview lists.
// These are the deployment's own workspaces rather than any one component's.
let placedWorkspaces = $ref<Workspace[]>([])

// What a new user's tabs start from. Only the workspaces flagged `show_when_logged_out`.
const defaults = $computed(() =>
  placedWorkspaces.filter((workspace) => workspace.show_when_logged_out),
)

async function refreshPlaced() {
  placedWorkspaces = inStandardOrder(await workspaces.listScoped(placementAddress))
}

// The Overview may hold a workspace placed on any component so its tabs resolve against
// everything the user can see rather than against the engine root's own list.
const overviewWorkspaces = $computed(() =>
  resolveTabs(
    defaults,
    tabs.setFor(placement),
    (workspace) => workspace.id,
    workspaces.all as Workspace[],
  ),
)

// Tabs holding workspaces from more than one placement need each tab to say where it came from.
const showPlacement = $computed(() =>
  overviewWorkspaces.some((workspace) => !workspace.scope.isEngine),
)

// Anything the user can see that is not already on the tabs, which the add button offers. Home
// is not limited to one placement so this spans every workspace they have access to.
const openableWorkspaces = $computed(() => {
  const shown = new Set(overviewWorkspaces.map((workspace) => workspace.id))
  return (workspaces.all as Workspace[]).filter((workspace) => !shown.has(workspace.id))
})

let hostRef = $ref<InstanceType<typeof CWorkspaceHost> | null>(null)

function shareOverview(ids: string[]) {
  void workspaces.copyLink(placement, ids)
}

function createOverview() {
  dialogs.createWorkspace(placement).onOk(async (created) => {
    await tabs.open(placement, created.id)
    await refreshPlaced()
    hostRef?.showWorkspace(created.id)
  })
}

async function importOverview(files: File[]) {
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

// Logged out, there is nothing to fetch and nothing to seed. The template shows a sign-in
// state instead.
if (auth.user != null) {
  await tabs.load()
  await refreshPlaced()

  // A first login seeds the tabs from the workspaces flagged `show_when_logged_out`. Seeding
  // stops once the user has arranged them, so it never overwrites their own choices.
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

let componentFilter = $ref('')

// The top level until a search is typed, then every permitted component whose address matches,
// since a search is for one component wherever it sits.
const listedComponents = $computed(() => {
  const text = componentFilter.trim().toLowerCase()
  if (text === '') {
    return engine.components.topLevel
  }

  return engine.components.all.filter((component) =>
    component.address.toString().toLowerCase().includes(text),
  )
})

type OverviewComponent = (typeof engine.components.all)[number]

const componentColumns: TableColumn<OverviewComponent>[] = [
  { id: 'address', header: 'Component' },
  { id: 'status', header: 'Status', meta: { class: { th: 'text-right', td: 'w-0' } } },
]

const isAdmin = $computed(() => engine.auth.isAdmin)

const snapshotQuery = useQuery({
  queryKey: ['engine'],
  queryFn: () => engine.snapshot(),
  enabled: computed(() => isAdmin),
  refetchInterval: duration(5, 's').asMilliseconds(),
})

const snapshot = $computed(() => snapshotQuery.data.value ?? null)
</script>

<template>
  <c-full-page fill title="Overview">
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
      :adoptable="workspaces.all as Workspace[]"
      :can-create="canCreate"
      :can-manage="canManage"
      :openable="openableWorkspaces"
      :placement="placement"
      :show-placement="showPlacement"
      status
      :workspaces="overviewWorkspaces"
      @create="createOverview"
      @import="importOverview"
      @share="shareOverview"
    >
      <template #status>
        <div class="grid grid-cols-12 items-start gap-4 p-4">
          <!-- The engine root's own workspaces, which are the deployment's rather than any one
          component's. A workspace placed on a component is reached from that component, and
          appears here once it has been opened as a tab. -->
          <c-section-card class="col-span-12 lg:col-span-7" title="Workspaces">
            <div class="px-2 pb-2">
              <c-component-workspaces-section
                :can-manage="canManage"
                :open-ids="overviewWorkspaces.map((workspace) => workspace.id)"
                :placement="placement"
                :workspaces="placedWorkspaces"
                @close="(id: string) => hostRef?.close(id)"
                @open="(id: string) => hostRef?.showWorkspace(id)"
                @open-beside="(afterId: string, id: string) => hostRef?.openBeside(afterId, id)"
                @share="shareOverview"
              />
            </div>
          </c-section-card>

          <div class="col-span-12 flex flex-col gap-4 lg:col-span-5">
            <c-section-card title="Components">
              <template #actions>
                <c-input
                  v-model="componentFilter"
                  aria-label="Search Components"
                  :icon="icons.search"
                  placeholder="Search"
                  size="xs"
                />
              </template>
              <c-table
                :columns="componentColumns"
                :data="listedComponents"
                empty="No components match."
              >
                <template #address-cell="{ row }">
                  <nuxt-link class="hover:text-primary" :to="`/components/${row.original.address}`">
                    <c-text variant="mono-md">{{ row.original.address }}</c-text>
                  </nuxt-link>
                </template>
                <template #status-cell="{ row }">
                  <c-status-badge :address="row.original.address" />
                </template>
              </c-table>
            </c-section-card>

            <c-section-card v-if="isAdmin" title="Engine">
              <template #actions>
                <c-button
                  :icon="icons.engine"
                  label="Open"
                  size="xs"
                  to="/engine"
                  variant="ghost"
                />
              </template>
              <c-engine-facts-table :snapshot />
            </c-section-card>
          </div>
        </div>
      </template>
    </c-workspace-host>
  </c-full-page>
</template>
