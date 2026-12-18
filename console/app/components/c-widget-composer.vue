<script lang="ts" setup>
import { watch } from 'vue'

import { useAccess } from '@/api/access'
import { Address } from '@/api/address'
import type { ActionInfo } from '@/api/components'
import { useEngine } from '@/api/engine'
import { chartAccepts } from '@/chart-entries'
import type { DataSource } from '@/data-sources'
import { chartWidgetFor, meterWidgetsFor, namedBySource, tableWidgetFor } from '@/data-widgets'
import icons from '@/icons'
import { useNotify } from '@/notify'
import {
  addableWidgetInfos,
  createWidget,
  useWorkspace,
  type Widget,
  type WidgetType,
} from '@/workspace'

type ComposerSource = 'data' | 'type'

const access = useAccess()
const engine = useEngine()
const notify = useNotify()
const workspace = useWorkspace()

const sources = [
  { label: 'Widgets', value: 'type' },
  { label: 'From Data', value: 'data' },
] satisfies { label: string; value: ComposerSource }[]

let source = $ref<ComposerSource>('type')

const arrange = $computed(() => workspace.compositionArrange ?? 'rows')
const kinds = $computed(() => addableWidgetInfos(arrange))

// A workspace on a component starts on that component's data. A global one starts with no component
// chosen, since none of them is the workspace's own.
const scopeAddress = $computed(() => {
  const scope = workspace.scope
  return scope != null && !scope.isEngine ? scope.toString() : null
})

/** The component picked in the composer: `undefined` until one is picked, standing for the
workspace's own, and `null` once the field is cleared to build from records and the engine alone. */
let chosenAddress = $ref<string | null | undefined>(undefined)
const address = $computed(() => (chosenAddress === undefined ? scopeAddress : chosenAddress))

// Each opening starts from the workspace's own component, not the one chosen last time.
watch(
  () => workspace.composition,
  () => {
    chosenAddress = undefined
  },
)
const addresses = $computed(() =>
  engine.components.all.map((component) => component.address.toString()),
)

const component = $computed(() =>
  address == null ? null : (engine.components.get(Address.parse(address)) ?? null),
)
const running = $computed(() =>
  address == null ? false : (engine.statuses.get(Address.parse(address))?.running ?? false),
)
const actions = $computed(
  () =>
    component?.procedures.filter(
      (procedure): procedure is ActionInfo => procedure.type === 'action',
    ) ?? [],
)

// Each list opens on its own here, since the composer is opened to pick one source.
let connectionsExpanded = $ref(true)
let particlesExpanded = $ref(true)
let actionsExpanded = $ref(true)

/** Land `widgets` where the composer was opened and select them. */
function add(widgets: Widget[], configure: boolean) {
  const result = workspace.addComposed(widgets, configure)
  if (result === 'refused') {
    notify.error('This layout holds only widgets sized to their contents, such as buttons.')
    return
  }

  if (result === 'stale') {
    notify.error('The workspace changed, so nothing was added.')
    return
  }

  for (const [index, widget] of widgets.entries()) {
    workspace.selectWidget(widget.id, index === 0 ? 'replace' : 'toggle')
  }
}

function addKind(type: WidgetType) {
  add([createWidget(type)], true)
}

/** The measurements picked to build from, cleared with each new component. */
let measurements = $ref<DataSource[]>([])

watch(
  () => address,
  () => {
    measurements = []
  },
)

/** Why one chart cannot plot the picked measurements, or `null` when it can. */
const chartRefusal = $computed(() => {
  if (measurements.length === 0) {
    return 'Choose the measurements to chart.'
  }

  return chartAccepts([], measurements) ? null : 'A chart plots at most two units, one per axis.'
})

function addMeasurementChart() {
  const widget = chartWidgetFor(measurements.map(namedBySource))
  if (widget != null) {
    add([widget], false)
  }
}

function addMeasurementTable() {
  const widget = tableWidgetFor(measurements.map(namedBySource))
  if (widget != null) {
    add([widget], false)
  }
}
</script>

<template>
  <c-modal
    :open="workspace.composition != null"
    :title="`Add to ${workspace.name ?? 'Workspace'}`"
    :ui="{ content: 'w-[560px] max-w-[95vw]' }"
    @update:open="(open: boolean) => open || workspace.closeComposer()"
  >
    <template #body>
      <div class="flex flex-col gap-3" data-no-drop>
        <c-tabs
          v-model="source"
          color="neutral"
          :content="false"
          :items="sources"
          size="xs"
          :ui="{ list: 'w-full', trigger: 'flex-1 justify-center' }"
          variant="pill"
        />

        <div v-if="source === 'type'" class="grid grid-cols-2 gap-1">
          <c-button
            v-for="kind in kinds"
            :key="kind.type"
            block
            color="neutral"
            :icon="kind.icon"
            :label="kind.name"
            :ui="{ label: 'grow text-left' }"
            variant="ghost"
            @click="addKind(kind.type)"
          />
        </div>

        <template v-else>
          <c-select-menu
            aria-label="Component"
            class="w-full font-mono"
            :clear="{ 'aria-label': 'Clear Component' }"
            :items="addresses"
            :model-value="address ?? undefined"
            placeholder="Choose a Component"
            :search-input="{ placeholder: 'Filter...' }"
            size="sm"
            @clear="chosenAddress = null"
            @update:model-value="(value: string | null) => (chosenAddress = value)"
          />
          <c-text v-if="address == null" variant="description">
            Choose a component to build from its data, or build from stored records and the engine's
            figures below.
          </c-text>
          <c-text v-else-if="component == null" variant="description">
            No component to build from.
          </c-text>
          <!-- The same lists the component's details show, so a source turns into the same
          widgets wherever it is picked. Right click or "Add Selected" builds from a selection. -->
          <template v-else>
            <!-- Scrolled in place, since a component with many actions would otherwise push the
            measurements and the add buttons out of the modal. -->
            <c-list :key="address ?? ''" class="max-h-64 overflow-y-auto">
              <c-component-connections-section
                v-model:expanded="connectionsExpanded"
                :address="component.address"
                :connections="component.connections"
                :running
                @create="(widgets: Widget[]) => add(widgets, false)"
              />
              <c-component-actions-section
                v-model:expanded="actionsExpanded"
                :access="access.levelFor(component.address.toString())"
                :actions
                :address="component.address"
                @create="(widgets: Widget[]) => add(widgets, false)"
              />
            </c-list>
            <c-component-particles-section
              :key="`particles-${address}`"
              v-model:expanded="particlesExpanded"
              :address="component.address"
              @create="(widgets: Widget[]) => add(widgets, false)"
            />
          </template>
          <!-- Stored records and the engine's figures belong to no one component, so they are
          offered whichever is chosen, beside what the chosen component did. -->
          <c-text variant="title3">Measurements</c-text>
          <c-data-picker
            :key="`measurements-${address}`"
            v-model:selection="measurements"
            :address
            collapse-unselected
            :groups="
              component == null ? ['records', 'engine'] : ['records', 'engine', 'components']
            "
            selection-mode="highlight"
          />
          <div class="flex justify-end gap-2">
            <c-tooltip :disabled="chartRefusal == null" :text="chartRefusal ?? ''">
              <c-button
                color="neutral"
                :disabled="chartRefusal != null"
                :icon="icons.chart"
                label="Add Chart"
                size="sm"
                variant="soft"
                @click="addMeasurementChart"
              />
            </c-tooltip>
            <c-button
              color="neutral"
              :disabled="measurements.length === 0"
              :icon="icons.table"
              label="Add Table"
              size="sm"
              variant="soft"
              @click="addMeasurementTable"
            />
            <c-button
              color="neutral"
              :disabled="measurements.length === 0"
              :icon="icons.meter"
              :label="measurements.length > 1 ? 'Add Meters' : 'Add Meter'"
              size="sm"
              variant="soft"
              @click="add(meterWidgetsFor(measurements.map(namedBySource)), false)"
            />
          </div>
        </template>
      </div>
    </template>
  </c-modal>
</template>
