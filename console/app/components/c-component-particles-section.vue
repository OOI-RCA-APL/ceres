<script lang="ts" setup>
import type { ContextMenuItem } from '@nuxt/ui'

import type { Address } from '@/api/address'
import { useEngine } from '@/api/engine'
import type { ParticleFieldDetails } from '@/components/c-particle-field-details-dialog.vue'
import {
  chartWidgetFor,
  meterWidgetsFor,
  type NamedDataSource,
  tableWidgetFor,
} from '@/data-widgets'
import { createBlock, createCondition, type FilterItem } from '@/filters/model'
import icons from '@/icons'
import {
  fieldRefKey,
  type ParticleFieldRef,
  particleSource,
  type ParticleTypeRef,
} from '@/particle-series'
import { connectionLabel, useParticleTypes } from '@/particle-types'
import { clearOnOutsidePress } from '@/row-selection'
import { toTitle } from '@/utilities'
import {
  type ChartWidget,
  createWidget,
  type MeterWidget,
  type ParticlesWidget,
  type TableWidget,
  type Widget,
  type WidgetPlacement,
} from '@/workspace'

const {
  address,
  insertDrag = null,
  insertAt = null,
} = defineProps<{
  address: Address

  /** Starts a workspace insertion drag on a pressed field, handed down by a page hosting a
  workspace. Absent, field rows offer no drag. */
  insertDrag?:
    ((widgets: Widget[], drop: (placement: WidgetPlacement | null) => void) => void) | null

  /** Inserts widgets where an insertion drag landed. */
  insertAt?: ((widgets: Widget[], placement: WidgetPlacement) => void) | null
}>()

const emit = defineEmits<{
  /** Widgets built from the selected fields, for the caller to land on the component's strip. */
  create: [widgets: Widget[]]
}>()

let expanded = $(defineModel<boolean>('expanded', { required: true }))

/** Remembered type expansion, persisted by the hosting page. */
let expandedTypes = $(
  defineModel<Record<string, boolean> | null>('expandedTypes', { default: null }),
)

const engine = useEngine()
const types = $(useParticleTypes(() => address.toString()).types)

let selection = $ref<ParticleFieldRef[]>([])

let section = $ref<HTMLElement | null>(null)
let selector = $ref<{ clearTypeSelection: () => void } | null>(null)

clearOnOutsidePress(
  () => section,
  () => {
    selection = []
    selector?.clearTypeSelection()
  },
)

/** The field the open context menu was raised on. */
let contextRef = $ref<ParticleFieldRef | null>(null)

/** The selected type headers the open context menu acts on, which the field items do not
touch. Empty whenever the menu was raised on a field. */
let contextTypes = $ref<ParticleTypeRef[]>([])

/** The field whose details dialog is showing, opened from the context menu. */
let detailsField = $ref<ParticleFieldDetails | null>(null)

const menuItems = $computed<ContextMenuItem[][]>(() => {
  if (contextTypes.length > 0) {
    const chosen = contextTypes
    return [
      [
        {
          label: 'Create Particles View',
          icon: icons.particles,
          onSelect: () => emit('create', particlesViewsFor(chosen, 'combined')),
        },
        ...(chosen.length > 1
          ? [
              {
                label: 'Create Separate Particles Views',
                icon: icons.particles,
                onSelect: () => emit('create', particlesViewsFor(chosen, 'separate')),
              },
            ]
          : []),
      ],
    ]
  }

  return [
    [
      {
        label: 'Show Details',
        icon: icons.details,
        disabled: contextRef == null,
        onSelect: showDetails,
      },
      {
        label: 'Create Chart',
        icon: icons.chart,
        disabled: selection.length === 0,
        onSelect: createChart,
      },
      {
        label: 'Create Meter',
        icon: icons.meter,
        disabled: selection.length === 0,
        onSelect: createMeters,
      },
      {
        label: 'Create Table',
        icon: icons.table,
        disabled: selection.length === 0,
        onSelect: createTable,
      },
    ],
  ]
})

/** What the selected fields can become, offered by "Add Selected". */
const addItems = $computed<ContextMenuItem[][]>(() => [
  [
    { label: 'Create Chart', icon: icons.chart, onSelect: createChart },
    ...(selection.length > 1
      ? [{ label: 'Create Separate Charts', icon: icons.chart, onSelect: createSeparateCharts }]
      : []),
    {
      label: selection.length > 1 ? 'Create Meters' : 'Create Meter',
      icon: icons.meter,
      onSelect: createMeters,
    },
    { label: 'Create Table', icon: icons.table, onSelect: createTable },
  ],
])

// Every item here acts on a field or a type, so a right click landing elsewhere in the tree is
// defaulted and the menu's trigger leaves it alone.
function onTreeContext(event: MouseEvent) {
  const target = event.target as HTMLElement
  if (
    target.closest('[data-particle-field]') == null &&
    target.closest('[data-particle-type]') == null
  ) {
    event.preventDefault()
  }
}

/** The label a widget built from `ref` adds to its name, its connection's where the type has
several to tell apart. */
function connectionSuffix(ref: ParticleTypeRef): string {
  const several = (types.find((type) => type.type === ref.type)?.connections.length ?? 0) > 1
  if (!several || ref.connection == null) {
    return ''
  }

  return ` (${connectionLabel(engine, ref.address, ref.connection)})`
}

/** The condition selecting `ref`'s records, its type on its connection where it names one. */
function typeConditions(ref: ParticleTypeRef): FilterItem[] {
  const type = createCondition('type', ref.type)
  return ref.connection == null ? [type] : [type, createCondition('connection', ref.connection)]
}

/** A view of one component's records, narrowed to the given types on their connections.

A view of one type is named after it, since that name is the whole of what it shows. Several
types keep the default, no one of them standing for the rest.
*/
function particlesWidget(address: string, refs: ParticleTypeRef[]): ParticlesWidget {
  const widget = createWidget('particles') as ParticlesWidget
  const [only] = refs
  if (only != null && refs.length === 1) {
    widget.name = toTitle(only.type) + connectionSuffix(only)
  }

  const conditions = refs.map((ref) => {
    const parts = typeConditions(ref)
    return parts.length === 1 ? parts[0]! : createBlock('and', parts)
  })
  widget.query = [
    createCondition('address', address),
    ...(only != null && refs.length === 1 ? typeConditions(only) : [createBlock('or', conditions)]),
  ]
  return widget
}

/** The views the given types become, one per component that declares any of them, or one per
type where they are wanted apart. */
function particlesViewsFor(refs: ParticleTypeRef[], form: 'combined' | 'separate'): Widget[] {
  if (form === 'separate') {
    return refs.map((ref) => particlesWidget(ref.address, [ref]))
  }

  const byAddress = new Map<string, ParticleTypeRef[]>()
  for (const ref of refs) {
    byAddress.set(ref.address, [...(byAddress.get(ref.address) ?? []), ref])
  }

  return [...byAddress].map(([address, grouped]) => particlesWidget(address, grouped))
}

function showDetails() {
  if (contextRef == null) {
    return
  }

  const field = types
    .find((type) => type.type === contextRef?.type)
    ?.fields.find((current) => current.name === contextRef?.field)
  if (field == null) {
    return
  }

  detailsField = { address: contextRef.address, type: contextRef.type, field }
}

/** A field as a builder source, named after the field and the connection it reads from. */
function namedField(ref: ParticleFieldRef): NamedDataSource {
  return { source: particleSource(ref), name: toTitle(ref.field) + connectionSuffix(ref) }
}

function fieldsChart(refs: ParticleFieldRef[]): ChartWidget | null {
  return chartWidgetFor(refs.map(namedField))
}

function fieldsMeters(refs: ParticleFieldRef[]): MeterWidget[] {
  return meterWidgetsFor(refs.map(namedField))
}

function fieldsTable(refs: ParticleFieldRef[]): TableWidget | null {
  return tableWidgetFor(refs.map(namedField))
}

function createTable() {
  const widget = fieldsTable(selection)
  if (widget != null) {
    emit('create', [widget])
  }
}

function createChart() {
  const widget = fieldsChart(selection)
  if (widget != null) {
    emit('create', [widget])
  }
}

function createMeters() {
  if (selection.length > 0) {
    emit('create', fieldsMeters(selection))
  }
}

/** One chart per selected field, each named after the field it plots. */
function createSeparateCharts() {
  emit(
    'create',
    selection.flatMap((ref) => fieldsChart([ref]) ?? []),
  )
}

/** A drop waiting on the prompt asking what to build, with the fields that were dragged. */
let pendingDrop = $ref<{ placement: WidgetPlacement; refs: ParticleFieldRef[] } | null>(null)

// The drag carries the pressed field, or the whole selection when the press landed inside it,
// the same rule the context menu applies. A chart widget stands in for the preview since the
// choice of what to create is only asked on release.
function onItemPress(event: PointerEvent, ref: ParticleFieldRef) {
  if (insertDrag == null || insertAt == null) {
    return
  }

  const key = fieldRefKey(ref)
  const refs = selection.some((current) => fieldRefKey(current) === key) ? [...selection] : [ref]
  const widget = fieldsChart(refs)
  if (widget == null) {
    return
  }

  insertDrag([widget], (placement) => {
    if (placement != null) {
      pendingDrop = { placement, refs }
    }
  })
}

function dropChart() {
  if (pendingDrop == null) {
    return
  }

  const widget = fieldsChart(pendingDrop.refs)
  if (widget != null) {
    insertAt?.([widget], pendingDrop.placement)
  }

  pendingDrop = null
}

/** One chart per dragged field, each named after the field it plots. */
function dropSeparateCharts() {
  if (pendingDrop == null) {
    return
  }

  const widgets = pendingDrop.refs.flatMap((ref) => fieldsChart([ref]) ?? [])
  insertAt?.(widgets, pendingDrop.placement)
  pendingDrop = null
}

function dropMeters() {
  if (pendingDrop == null) {
    return
  }

  insertAt?.(fieldsMeters(pendingDrop.refs), pendingDrop.placement)
  pendingDrop = null
}

function dropTable() {
  if (pendingDrop == null) {
    return
  }

  const widget = fieldsTable(pendingDrop.refs)
  if (widget != null) {
    insertAt?.([widget], pendingDrop.placement)
  }

  pendingDrop = null
}

// One type reads only one way, so its drop lands without asking. Several can be one view of
// them all or a view each, which is the same question the dragged fields answer.
function onTypePress(refs: ParticleTypeRef[]) {
  if (insertDrag == null || insertAt == null || refs.length === 0) {
    return
  }

  insertDrag(particlesViewsFor(refs, 'combined'), (placement) => {
    if (placement == null) {
      return
    }

    if (refs.length === 1) {
      insertAt?.(particlesViewsFor(refs, 'combined'), placement)
      return
    }

    pendingTypeDrop = { placement, refs }
  })
}

/** A drop waiting on the one-view-or-several prompt, with the types that were dragged. */
let pendingTypeDrop = $ref<{ placement: WidgetPlacement; refs: ParticleTypeRef[] } | null>(null)

function dropTypeViews(form: 'combined' | 'separate') {
  if (pendingTypeDrop == null) {
    return
  }

  insertAt?.(particlesViewsFor(pendingTypeDrop.refs, form), pendingTypeDrop.placement)
  pendingTypeDrop = null
}
</script>

<template>
  <div v-if="types.length > 0" ref="section" class="border-default rounded-md border">
    <c-detail-section v-model:expanded="expanded" :title="`Particles (${types.length})`">
      <c-context-menu :items="menuItems">
        <c-particle-data-picker
          ref="selector"
          v-model:expanded-types="expandedTypes"
          v-model:selected="selection"
          :address="address.toString()"
          frameless
          item-actions
          selection-mode="highlight"
          @contextmenu="onTreeContext"
          @item-context="
            (event, ref) => {
              contextRef = ref
              contextTypes = []
            }
          "
          @item-press="onItemPress"
          @type-context="
            (event, refs) => {
              contextRef = null
              contextTypes = refs
            }
          "
          @type-press="(event, refs) => onTypePress(refs)"
        />
      </c-context-menu>
      <!-- The visible way to build from the selected fields, beside the context menu and the
      drag. -->
      <div v-if="selection.length > 0" class="flex justify-end px-2 py-1">
        <c-dropdown-menu :items="addItems">
          <c-button
            :icon="icons.add"
            label="Add Selected"
            size="xs"
            :trailing-icon="icons.chevronDown"
            variant="soft"
          />
        </c-dropdown-menu>
      </div>
    </c-detail-section>
    <c-particle-field-details-dialog v-model="detailsField" />
    <!-- What a dragged field becomes is only asked once it lands, since the same drag can build
    a plot of the fields, a readout of each or a table of them all. -->
    <c-modal
      :open="pendingDrop != null"
      title="Add Widgets"
      @update:open="(value: boolean) => !value && (pendingDrop = null)"
    >
      <template #body>
        <div v-if="pendingDrop != null" class="flex min-w-56 flex-col gap-1">
          <c-button
            block
            color="neutral"
            :icon="icons.chart"
            label="Create Chart"
            :ui="{ label: 'grow text-left' }"
            variant="ghost"
            @click="dropChart"
          />
          <c-button
            v-if="pendingDrop.refs.length > 1"
            block
            color="neutral"
            :icon="icons.chart"
            label="Create Separate Charts"
            :ui="{ label: 'grow text-left' }"
            variant="ghost"
            @click="dropSeparateCharts"
          />
          <c-button
            block
            color="neutral"
            :icon="icons.meter"
            :label="`Create ${pendingDrop.refs.length > 1 ? 'Meters' : 'Meter'}`"
            :ui="{ label: 'grow text-left' }"
            variant="ghost"
            @click="dropMeters"
          />
          <c-button
            block
            color="neutral"
            :icon="icons.table"
            label="Create Table"
            :ui="{ label: 'grow text-left' }"
            variant="ghost"
            @click="dropTable"
          />
        </div>
      </template>
    </c-modal>
    <!-- Several dragged types are one view of them all or a view each. -->
    <c-modal
      :open="pendingTypeDrop != null"
      title="Add Widgets"
      @update:open="(value: boolean) => !value && (pendingTypeDrop = null)"
    >
      <template #body>
        <div class="flex min-w-56 flex-col gap-1">
          <c-button
            block
            color="neutral"
            :icon="icons.particles"
            label="Create Particles View"
            :ui="{ label: 'grow text-left' }"
            variant="ghost"
            @click="dropTypeViews('combined')"
          />
          <c-button
            block
            color="neutral"
            :icon="icons.particles"
            label="Create Separate Particles Views"
            :ui="{ label: 'grow text-left' }"
            variant="ghost"
            @click="dropTypeViews('separate')"
          />
        </div>
      </template>
    </c-modal>
  </div>
</template>
