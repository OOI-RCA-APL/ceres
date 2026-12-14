<script lang="ts" setup>
import { upperFirst } from 'lodash-es'
import { computed, watch } from 'vue'
import { stringify } from 'yaml'

import { useAccess } from '@/api/access'
import { Address } from '@/api/address'
import { useAuth } from '@/api/auth'
import { useQuery } from '@/api/client'
import type {
  ActionInfo,
  ConnectionInfo,
  ConnectionStateInfo,
  JobInfo,
  ProcedureInfo,
} from '@/api/components'
import { canInvokeProcedure, describeProcedurePermissions } from '@/api/components'
import { useEngine } from '@/api/engine'
import type { ComponentAccessLevel } from '@/api/permissions'
import { componentRecordsWidgets } from '@/component-widgets'
import CWorkspaceHost from '@/components/c-workspace-host.vue'
import { useDialogs } from '@/dialogs'
import icons from '@/icons'
import { usePageParameter } from '@/navigation'
import { useNotify } from '@/notify'
import { usePersisted } from '@/persistence'
import { resolveTabs, useTabs } from '@/tabs'
import { utc } from '@/time'
import { highlight } from '@/utilities'
import {
  inStandardOrder,
  openedRowFor,
  type Widget,
  type Workspace,
  useWorkspaces,
} from '@/workspace'

definePageMeta({ auth: true })

const engine = useEngine()
const access = useAccess()
const auth = useAuth()
const dialogs = useDialogs()
const notify = useNotify()
const tabs = useTabs()
const workspaces = useWorkspaces()

const address = Address.parse(usePageParameter('address'))

// Every component above this one links back up, the way the drawer's tree nests them.
const ancestors = address.names.slice(0, -1).map((name, index, names) => ({
  label: index === 0 ? `@${name}` : name,
  to: `/components/@${names.slice(0, index + 1).join('.')}`,
}))
const trail = [{ label: 'Components', to: '/components' }, ...ancestors]
const selfCrumb = address.depth === 1 ? address.toString() : (address.name ?? address.toString())

const component = $computed(() => engine.components.get(address))

const effectiveAccess = $computed<ComponentAccessLevel | null>(() =>
  access.levelFor(address.toString()),
)

const canManage = $computed(() => access.canManage(address.toString()))

// Adding a workspace here needs only view because a user without manage gets a private one,
// which nobody else sees.
const canCreate = $computed(() => access.canView(address.toString()))

// Persist the details' open state, width and each section's expansion per component address.
// The page remounts on navigation between components so this re-reads for the new address.
const persisted = usePersisted({
  schema: ({ object, boolean, number, record, string }) =>
    object({
      details: boolean().default(false),
      detailsSize: number().default(380),
      configuration: boolean().default(false),
      connections: boolean().default(true),
      jobs: boolean().default(false),
      metrics: boolean().default(false),
      files: boolean().default(true),
      exporters: boolean().default(false),
      records: boolean().default(false),
      particles: boolean().default(false),
      particleTypes: record(string(), boolean()).default({}),
      queries: boolean().default(false),
      actions: boolean().default(false),
    }),
  methods: computed(() => [
    { type: 'local-storage' as const, key: ['component-details', address] },
  ]),
})

// The shared default set for this component, in standard order.
let placedWorkspaces = $ref<Workspace[]>([])

// What this user's tabs actually show. The defaults are what someone who has never touched these
// tabs sees, and their own set takes over from there.
const scopedWorkspaces = $computed(() =>
  resolveTabs(placedWorkspaces, tabs.setFor(address.toString()), (workspace) => workspace.id),
)

// Placed here but not on the tabs, which the add button offers before creating one.
const openableWorkspaces = $computed(() => {
  const shown = new Set(scopedWorkspaces.map((workspace) => workspace.id))
  return placedWorkspaces.filter((workspace) => !shown.has(workspace.id))
})

let hostRef = $ref<InstanceType<typeof CWorkspaceHost> | null>(null)

let managing = $ref(false)

function shareScoped(ids: string[]) {
  void workspaces.copyLink(address.toString(), ids)
}

async function refreshScoped() {
  placedWorkspaces = inStandardOrder(await workspaces.listScoped(address))
}

// Scoped workspaces are fetched separately from the store's own list so the tabs are refetched
// whenever that list changes. The store refreshes it after every create, update, and delete,
// which covers a workspace being renamed or deleted from the open tab.
watch(
  () => workspaces.all,
  () => {
    void refreshScoped()
  },
)

/** Show a workspace that just joined this component. The details were the whole page while
nothing was open, so they stay open beside it rather than vanishing under the new canvas. */
function showCreated(id: string) {
  if (hostRef?.activeWorkspaceId == null) {
    persisted.details = true
  }

  hostRef?.showWorkspace(id)
}

function createScoped() {
  dialogs.createWorkspace(address.toString()).onOk(async (created: Workspace) => {
    await refreshScoped()
    showCreated(created.id)
  })
}

/** Land widgets a details section built on the open workspace, through its live editing session
so they show immediately as uncommitted changes. With none open, a private workspace is created
and opened to carry them. */
async function createWidgetsScoped(widgets: Widget[]) {
  const [first, ...rest] = widgets
  if (first == null) {
    return
  }

  // A missing workspace ref with one open means it failed to mount, and falling through would
  // quietly create a second workspace for widgets meant for the open one.
  if (hostRef?.activeWorkspaceId != null) {
    const open = hostRef.workspace
    if (open == null) {
      notify.error('Failed to add the widgets to the open workspace.')
      return
    }

    // The first insert opens a fresh top row and the rest join it beside each other.
    open.insertWidget(first, -1)
    for (const [index, widget] of rest.entries()) {
      open.insertWidget(widget, 0, index + 1)
    }

    await open.revealWidgets(widgets.map((widget) => widget.id))
    return
  }

  try {
    const created = await workspaces.create({
      scope: address.toString(),
      owner_id: auth.user?.id,
      data: {
        layout: [openedRowFor(widgets)],
        meta: {},
      },
    })
    await refreshScoped()
    showCreated(created.id)
  } catch {
    notify.error('Failed to add the widgets.')
  }
}

// A file dropped on this component's tabs belongs to this component, and is shared or private on
// the same terms as one created here.
async function importScoped(files: File[]) {
  const imported = await workspaces.importWorkspaces(files, {
    scope: address,
    owner_id: canManage ? null : auth.user?.id,
  })
  await refreshScoped()
  if (imported.length > 0) {
    showCreated((imported[0] as Workspace).id)
  }
}

await tabs.load()
await refreshScoped()

const queries = $computed(
  () => component?.procedures.filter((procedure) => procedure.type === 'query') ?? [],
)

const actions = $computed(
  () =>
    component?.procedures.filter(
      (procedure): procedure is ActionInfo => procedure.type === 'action',
    ) ?? [],
)

function canInvoke(procedure: ProcedureInfo): boolean {
  return canInvokeProcedure(procedure, effectiveAccess)
}

const accessIcon = $computed(() => {
  const level: ComponentAccessLevel | null = effectiveAccess
  return level == null ? icons.locked : icons[level]
})

// The endpoint rejects callers with no access to the component, in which case the failure is
// expected and simply hides the section. Fetched only once the section is opened, since the YAML
// is reference rather than status.
const configQuery = useQuery({
  queryKey: computed(() => ['component-config', address.toString()]),
  queryFn: () => engine.components.getConfig(address),
  enabled: computed(() => persisted.configuration),
  retry: false,
})

const jobsQuery = useQuery({
  queryKey: computed(() => ['component-jobs', address.toString()]),
  queryFn: () => engine.components.getJobs(address),
  retry: false,
})

const connectionsQuery = useQuery({
  queryKey: computed(() => ['component-connections', address.toString()]),
  queryFn: () => engine.components.getConnections(address),
  retry: false,
})

// The statuses stream pushes on lifecycle and connectivity events so a refetch on each push keeps
// connection states and job schedules current without polling. Jobs are included because a
// component's scheduler stops and starts with it, changing each job's next run time.
watch(
  () => engine.statuses.get(address),
  () => {
    void connectionsQuery.refetch()
    void jobsQuery.refetch()
  },
)

const connections = $computed<(ConnectionInfo | ConnectionStateInfo)[]>(
  () => connectionsQuery.data.value ?? component?.connections ?? [],
)

const running = $computed(() => engine.statuses.get(address)?.running ?? false)

const jobs = $computed(() => jobsQuery.data.value ?? [])

/** Describe a job's schedule and expected next run for display beneath its name. */
function jobLabel(job: JobInfo): string {
  const schedule = `Schedule "${job.schedule}"`
  if (job.next_run == null) {
    return `${schedule}, not scheduled to run.`
  }

  return `${schedule}, next run at ${utc(job.next_run).format('YYYY-MM-DD HH:mm')} UTC.`
}

// Shown as YAML to match how the configuration is written in `ceres.yaml`.
const configHighlighted = $computed(() => {
  const config = configQuery.data.value
  return config == null ? null : highlight(stringify(config), 'yaml')
})

const insertAt = $computed(() => hostRef?.workspace?.insertWidgetsAt)
const insertDrag = $computed(() => hostRef?.workspace?.startInsertDrag)
</script>

<template>
  <c-full-page fill :title="selfCrumb" :trail>
    <template v-if="component" #status>
      <c-status-badge :address :scale="0.65" />
    </template>
    <template v-if="effectiveAccess != null" #header-append>
      <c-tooltip :text="`You have permissions to ${effectiveAccess} this component.`">
        <c-badge color="primary" :icon="accessIcon" size="sm">
          {{ upperFirst(effectiveAccess) }}
        </c-badge>
      </c-tooltip>
    </template>

    <div v-if="component == null" class="p-12 text-center text-muted">Component not found.</div>
    <c-workspace-host
      v-else
      ref="hostRef"
      v-model:inspector-open="persisted.details"
      v-model:inspector-size="persisted.detailsSize"
      :adoptable="placedWorkspaces"
      bound
      :can-create="canCreate"
      :can-manage="canManage"
      managed
      :openable="openableWorkspaces"
      :placement="address.toString()"
      :refresh="refreshScoped"
      :workspaces="scopedWorkspaces"
      @create="createScoped"
      @import="importScoped"
      @manage="managing = true"
      @share="shareScoped"
    >
      <!-- Grouped by what the details are opened for, status first since it is what changes. -->
      <template #inspector>
        <div class="flex flex-col gap-3 p-3">
          <section>
            <c-text class="mb-1" variant="th">Status</c-text>
            <c-list>
              <c-component-connections-section
                v-model:expanded="persisted.connections"
                :address
                :connections
                :insert-at
                :insert-drag
                :running
                @create="createWidgetsScoped"
              />
              <c-detail-section v-model:expanded="persisted.jobs" :title="`Jobs (${jobs.length})`">
                <c-text v-if="jobs.length === 0" class="px-3" variant="description">
                  No jobs.
                </c-text>
                <c-list-item v-for="job in jobs" :key="job.name">
                  <div class="grow">
                    <c-text variant="body3">{{ job.name }}</c-text>
                    <c-text variant="description">{{ jobLabel(job) }}</c-text>
                  </div>
                </c-list-item>
              </c-detail-section>
              <c-component-metrics-section
                v-model:expanded="persisted.metrics"
                :address
                @create="createWidgetsScoped"
              />
            </c-list>
          </section>

          <section>
            <c-text class="mb-1" variant="th">Data</c-text>
            <c-component-particles-section
              v-model:expanded="persisted.particles"
              v-model:expanded-types="persisted.particleTypes"
              :address
              :insert-at
              :insert-drag
              @create="createWidgetsScoped"
            />
            <c-list class="mt-2">
              <c-detail-section v-model:expanded="persisted.records" title="Records">
                <div class="flex items-center justify-end gap-1 px-3">
                  <c-statistics-span-select />
                  <c-tooltip text="Add To Workspace">
                    <c-button
                      aria-label="Add To Workspace"
                      color="neutral"
                      :icon="icons.add"
                      size="xs"
                      variant="ghost"
                      @click="createWidgetsScoped(componentRecordsWidgets(address.toString()))"
                    />
                  </c-tooltip>
                </div>
                <c-record-counts-chart v-if="persisted.records" :address />
              </c-detail-section>
            </c-list>
          </section>

          <section>
            <c-text class="mb-1" variant="th">Controls</c-text>
            <c-list>
              <c-component-actions-section
                v-model:expanded="persisted.actions"
                :access="effectiveAccess"
                :actions
                :address
                :insert-at
                :insert-drag
                @create="createWidgetsScoped"
              />
              <c-detail-section
                v-model:expanded="persisted.queries"
                :title="`Queries (${queries.length})`"
              >
                <c-text v-if="queries.length === 0" class="px-3" variant="description">
                  No queries.
                </c-text>
                <c-list-item v-for="query in queries" :key="query.name">
                  <div class="grow">
                    <c-text variant="body3">{{ query.name }}</c-text>
                    <c-text variant="description">
                      {{ describeProcedurePermissions(query) }}
                    </c-text>
                  </div>
                  <c-badge v-if="query.live" color="success" size="sm" variant="subtle">
                    live
                  </c-badge>
                  <c-tooltip v-if="!canInvoke(query)" text="Not available with your access.">
                    <c-icon class="size-4 text-muted" :name="icons.locked" />
                  </c-tooltip>
                </c-list-item>
              </c-detail-section>
            </c-list>
          </section>

          <section>
            <c-text class="mb-1" variant="th">Storage</c-text>
            <c-list>
              <c-detail-section
                v-if="component.mounts.length > 0"
                v-model:expanded="persisted.files"
                :title="`Files (${component.mounts.length})`"
              >
                <c-file-mount v-for="mount in component.mounts" :key="mount.id" :mount />
              </c-detail-section>
              <c-component-exporters-section v-model:expanded="persisted.exporters" :address />
            </c-list>
          </section>

          <section>
            <c-text class="mb-1" variant="th">Setup</c-text>
            <c-list>
              <c-detail-section v-model:expanded="persisted.configuration" title="Configuration">
                <c-text v-if="configHighlighted == null" class="px-3" variant="description">
                  Not available with your access.
                </c-text>
                <!-- eslint-disable vue/no-v-html -->
                <!-- prettier-ignore -->
                <pre
                  v-else
                  class="m-0 overflow-x-auto px-3 pb-3 text-xs leading-normal"
                ><code v-html="configHighlighted" /></pre>
                <!-- eslint-enable vue/no-v-html -->
              </c-detail-section>
            </c-list>
            <div v-if="component.tags.length > 0" class="mt-2 flex flex-wrap gap-1">
              <c-badge
                v-for="tag in component.tags"
                :key="tag"
                color="neutral"
                size="sm"
                variant="outline"
              >
                {{ tag }}
              </c-badge>
            </div>
          </section>

          <section v-if="component.components.length > 0">
            <c-text class="mb-1" variant="th">Subcomponents</c-text>
            <c-list>
              <c-list-item
                v-for="child in component.components"
                :key="child.name"
                :to="`/components/${child.address}`"
              >
                <c-text class="grow" variant="body3">{{ child.name }}</c-text>
                <c-status-badge :address="child.address" />
              </c-list-item>
            </c-list>
          </section>
        </div>
      </template>
    </c-workspace-host>

    <c-modal v-model:open="managing" title="Manage Workspaces" :ui="{ content: 'w-[560px]' }">
      <template #body>
        <c-component-workspaces-section
          :can-manage="canManage"
          :open-ids="scopedWorkspaces.map((workspace) => workspace.id)"
          :placement="address.toString()"
          title="Workspaces"
          :workspaces="placedWorkspaces"
          @close="(id: string) => hostRef?.close(id)"
          @open="(id: string) => ((managing = false), hostRef?.showWorkspace(id))"
          @open-beside="(afterId: string, id: string) => hostRef?.openBeside(afterId, id)"
          @share="shareScoped"
        />
      </template>
    </c-modal>
  </c-full-page>
</template>
