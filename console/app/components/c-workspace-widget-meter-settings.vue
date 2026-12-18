<script lang="ts" setup>
import { useEngine } from '@/api/engine'
import { dataCapabilities, type DataSource } from '@/data-sources'
import { particleSource } from '@/particle-series'
import { fieldUnit } from '@/particle-types'
import { TextWeightModel, useMixedFields, useWorkspace } from '@/workspace'
import type { MeterWidget } from '@/workspace'

const { widget } = defineProps<{
  widget: MeterWidget
}>()

// Fields several edited widgets disagree on show as mixed.
const isMixed = useMixedFields()

const engine = useEngine()
const workspace = useWorkspace()

const shownParticle = $computed(() => (widget.source?.kind === 'particle' ? widget.source : null))

const resolvedParticleAddress = $computed(() =>
  shownParticle == null
    ? null
    : (workspace.resolveAddress(shownParticle.address)?.toString() ?? null),
)

// Offered as the unit input's placeholder so a blank setting says what the meter will show.
const declaredUnit = $computed(() => {
  const types =
    resolvedParticleAddress == null
      ? []
      : (engine.components.get(resolvedParticleAddress)?.particles ?? [])
  return fieldUnit(types, shownParticle?.type, shownParticle?.field)
})

/** Whether the meter reads a total or a ratio over a window rather than a gauge's latest value. */
const readsWindow = $computed(
  () => widget.source != null && dataCapabilities(widget.source).semantics !== 'gauge',
)

const thresholds = [
  { key: 'warningBelow', title: 'Warning Below' },
  { key: 'warningAbove', title: 'Warning Above' },
  { key: 'errorBelow', title: 'Error Below' },
  { key: 'errorAbove', title: 'Error Above' },
] as const

// The widget's own source is the selection, so the tree highlights what is stored and a pick
// writes straight back, single-select since a meter shows one value.
const selection = $computed<DataSource[]>({
  get: () => (widget.source == null ? [] : [widget.source]),
  set: (sources) => {
    const [source] = sources
    if (source != null) {
      widget.source = source
    }
  },
})

const shownRecords = $computed(() => (widget.source?.kind === 'records' ? widget.source : null))
</script>

<template>
  <c-workspace-widget-settings :widget>
    <!-- A fixed height, since a meter with no field reads out the whole record and the payload
    resizes with every one that arrives, moving the fields below it out from under the pointer. -->
    <div class="border-default mb-4 h-24 overflow-hidden rounded-md border p-2">
      <c-workspace-widget-meter :widget="widget" />
    </div>
    <div>
      <c-text class="mb-2" variant="title2">Data</c-text>
      <c-data-picker
        v-model:selection="selection"
        class="mb-2"
        collapse-unselected
        :focus-search="widget.source == null"
        selection-mode="highlight"
        single
      />
      <!-- Records count by the family's standard filter, a payload prefix included. -->
      <c-filter-bar
        v-if="shownRecords != null"
        v-model="shownRecords.query"
        class="mb-2"
        :record-kind="shownRecords.family"
      />
      <c-particle-manual-entry
        choose-label="Use"
        class="mb-4"
        @choose="(entry) => (widget.source = particleSource(entry))"
      />
      <c-text class="mb-2" variant="title2">Display</c-text>
      <div class="mb-4 grid grid-cols-2 gap-2">
        <c-schema-form-value
          v-if="readsWindow"
          v-model="widget.over"
          class="col-span-2"
          :mixed="isMixed('over')"
          :schema="{
            type: 'string',
            format: 'duration',
            title: 'Over',
            description: 'The trailing window the value totals, such as 1h or 30d.',
            default: '1h',
          }"
        />
        <c-schema-form-value
          v-model="widget.unit"
          :mixed="isMixed('unit')"
          :schema="{
            type: 'string',
            title: 'Unit',
            optional: true,
            default: declaredUnit,
          }"
        />
        <c-schema-form-value
          v-model="widget.decimals"
          :mixed="isMixed('decimals')"
          :schema="{
            type: 'integer',
            title: 'Decimals',
            minimum: 0,
            maximum: 10,
            default: 2,
          }"
        />
        <c-schema-form-value
          v-model="widget.prefix"
          :mixed="isMixed('prefix')"
          :schema="{
            type: 'string',
            title: 'Prefix',
            optional: true,
          }"
        />
        <c-schema-form-value
          v-model="widget.suffix"
          :mixed="isMixed('suffix')"
          :schema="{
            type: 'string',
            title: 'Suffix',
            optional: true,
          }"
        />
        <c-schema-form-value
          v-model="widget.fitText"
          :mixed="isMixed('fitText')"
          :schema="{
            type: 'boolean',
            title: 'Fit To Meter',
            description: 'Shrinks the value to fit the meter.',
          }"
        />
        <c-schema-form-value
          v-model="widget.fontSize"
          :mixed="isMixed('fontSize')"
          :schema="{
            type: 'integer',
            title: widget.fitText ? 'Maximum Font Size (px)' : 'Font Size (px)',
            description: 'Blank draws the value at 24 px.',
            optional: true,
            minimum: 1,
            maximum: 60,
          }"
        />
        <c-schema-form-value
          v-model="widget.fontWeight"
          :mixed="isMixed('fontWeight')"
          :schema="{
            type: 'string',
            title: 'Font Weight',
            enum: TextWeightModel.options,
          }"
        />
      </div>
      <c-text class="mb-2" variant="title2">Thresholds</c-text>
      <div class="mb-4 grid grid-cols-2 gap-2">
        <c-schema-form-value
          v-for="threshold in thresholds"
          :key="threshold.key"
          v-model="widget[threshold.key]"
          :schema="{ type: 'number', title: threshold.title, optional: true }"
        />
        <c-schema-form-value
          v-if="!readsWindow"
          v-model="widget.staleAfter"
          :mixed="isMixed('staleAfter')"
          :schema="{
            type: 'string',
            format: 'duration',
            title: 'Stale After',
            description: 'Dims the value once the newest record is older.',
            optional: true,
          }"
        />
      </div>
    </div>
  </c-workspace-widget-settings>
</template>
