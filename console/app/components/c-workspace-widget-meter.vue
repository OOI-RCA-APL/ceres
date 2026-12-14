<script lang="ts" setup>
import { useElementSize } from '@vueuse/core'
import type { ComponentPublicInstance } from 'vue'

import { useEngine } from '@/api/engine'
import { formatChartValue } from '@/chart-entries'
import { useDataReading } from '@/data-loading'
import { dataCapabilities, dataUnitGroup } from '@/data-sources'
import icons from '@/icons'
import { useLatestParticle } from '@/particle-data'
import { connectionName } from '@/particle-series'
import { connectionLabel, fieldUnit } from '@/particle-types'
import { formatParticleValue, particleFieldValue, thresholdLevel } from '@/particle-values'
import { displayDuration, parseDuration, useTime, utc } from '@/time'
import { useWorkspace } from '@/workspace'
import type { MeterWidget } from '@/workspace'

const { widget } = defineProps<{
  widget: MeterWidget
}>()

const emit = defineEmits<{
  /** The empty meter's "Choose Data" asks for the settings that choose it. */
  settingsRequested: []
}>()

const engine = useEngine()
const time = useTime()
const workspace = useWorkspace()

const particleSource = $computed(() => (widget.source?.kind === 'particle' ? widget.source : null))

const address = $computed(() =>
  particleSource == null
    ? null
    : (workspace.resolveAddress(particleSource.address)?.toString() ?? null),
)

/** A connection chosen from the prompt by someone who cannot edit the workspace, which holds for
this view alone. */
let chosen = $ref<string | null>(null)

const connection = $computed(() =>
  particleSource == null ? null : (connectionName(particleSource.connection) ?? chosen),
)

/** The connections the type is known to carry, from its declaration. The records the meter reads
add the rest, since an unnarrowed meter learns of a second one only when it arrives. */
const declared = $computed(() => {
  if (address == null || particleSource?.type == null) {
    return []
  }

  return (
    engine.components.get(address)?.particles.find((type) => type.type === particleSource.type)
      ?.connections ?? []
  )
})

const latest = useLatestParticle(() =>
  particleSource == null
    ? null
    : {
        address,
        type: particleSource.type ?? null,
        connection,
        unattributed: particleSource.connection.kind === 'unattributed',
      },
)
const particle = $(latest.particle)
const seen = $(latest.connections)

/** The named connections to choose between, set only while the meter would blend several sources,
records naming no connection counting as one. Those cannot be chosen, since no filter reads them
alone. */
const choices = $computed(() => {
  if (particleSource?.connection.kind !== 'all' || connection != null) {
    return []
  }

  const names = [...new Set([...declared, ...seen.filter((name) => name != null)])]
  const sources = names.length + (seen.includes(null) ? 1 : 0)
  return sources > 1 ? names : []
})

function choose(name: string) {
  if (workspace.canEdit && particleSource != null) {
    widget.source = { ...particleSource, connection: { kind: 'named', name } }
  } else {
    chosen = name
  }
}

/** The trailing window totals and ratios are read over, an hour where the setting is unreadable. */
const over = $computed(() => {
  try {
    return parseDuration(widget.over).asMilliseconds()
  } catch {
    return parseDuration('1h').asMilliseconds()
  }
})

const reading = $(
  useDataReading({
    source: () => widget.source ?? null,
    over: () => over,
    resolveFilter: workspace.resolveFilterAddress,
    resolveComponent: workspace.resolveComponentAddress,
  }).reading,
)

const textWeight = $computed(() => {
  switch (widget.fontWeight) {
    case 'slim':
      return 200
    case 'normal':
      return 300
    case 'bold':
      return 'bold'
    default:
      return 400
  }
})

const value = $computed((): unknown => {
  if (particleSource != null) {
    return particle == null ? undefined : particleFieldValue(particle, particleSource.field)
  }

  return reading?.value
})

/** When the shown value was measured, `null` before anything is read. */
const observedAt = $computed(() => {
  if (particleSource != null) {
    return particle == null ? null : utc(particle.timestamp).valueOf()
  }

  return reading?.observedAt ?? null
})

const hasValue = $computed(() => value !== undefined)

const declaredUnit = $computed(() => {
  const types = address == null ? [] : (engine.components.get(address)?.particles ?? [])
  return fieldUnit(types, particleSource?.type, particleSource?.field)
})

/** The unit after the value: the setting, or the unit the field declares. A known unit is part of
the formatted value instead, scaled with it. */
const unit = $computed(() => widget.unit?.trim() || declaredUnit || '')

const display = $computed(() => {
  if (!hasValue) {
    return ''
  }

  const source = widget.source
  const group = source == null ? 'unknown' : dataUnitGroup(source)
  const read =
    group === 'unknown' || typeof value !== 'number'
      ? formatParticleValue(value, widget.decimals)
      : formatChartValue(group, value, widget.decimals)
  const suffix = group === 'unknown' || widget.unit?.trim() ? unit : ''
  return `${widget.prefix ?? ''}${read}${suffix === '' ? '' : ` ${suffix}`}${widget.suffix ?? ''}`
})

const level = $computed(() => thresholdLevel(value, widget))

const age = $computed(() => (observedAt == null ? null : time.nowFast.valueOf() - observedAt))

/** How old the value may grow before it dims. A total or a ratio is read over a window, so it
holds no single measurement to age. */
const staleAfter = $computed(() => {
  if (widget.source != null && dataCapabilities(widget.source).semantics !== 'gauge') {
    return null
  }

  try {
    return widget.staleAfter == null ? null : parseDuration(widget.staleAfter).asMilliseconds()
  } catch {
    return null
  }
})

const isStale = $computed(() => age != null && staleAfter != null && age > staleAfter)

/** What the line under the value says: when a gauge was measured, or the window a total covers. */
const updatedAt = $computed(() => {
  if (widget.source != null && dataCapabilities(widget.source).semantics !== 'gauge') {
    return `Over ${displayDuration(over / 1000, { decimals: 0, short: true })}`
  }

  if (age == null) {
    return ''
  }

  return age < 1500 ? 'Now' : `${displayDuration(age / 1000, { decimals: 0, short: true })} ago`
})

let box = $ref<HTMLElement | null>(null)
let sample = $ref<ComponentPublicInstance | null>(null)

const { width: boxWidth, height: boxHeight } = useElementSize(() => box)
const { width: sampleWidth, height: sampleHeight } = useElementSize(() => sample)

/** The size the text is drawn at: "Font Size" or else 24 px, and with "Fit To Meter" the largest
that fits the box up to that, read from the text drawn once at `sampleSize` out of sight. */
const sampleSize = 100
const defaultFontSize = 24
const fontSize = $computed(() => {
  const size = widget.fontSize ?? defaultFontSize
  if (!widget.fitText || sampleWidth.value === 0 || sampleHeight.value === 0) {
    return size
  }

  // The age line takes the bottom of the box, so the value keeps clear of it.
  const scale = Math.min(
    (boxWidth.value * 0.9) / sampleWidth.value,
    (boxHeight.value * 0.75) / sampleHeight.value,
  )
  return Math.min(size, Math.max(8, Math.floor(sampleSize * scale)))
})
</script>

<template>
  <div v-if="widget.source == null" class="flex min-h-full flex-1 items-center justify-center">
    <c-tooltip text="Choose Data">
      <c-button
        aria-label="Choose Data"
        class="rounded-full"
        color="primary"
        :icon="icons.add"
        @click="emit('settingsRequested')"
      />
    </c-tooltip>
  </div>
  <!-- A value blended from several sources would mislead, so the meter asks which to show. -->
  <div
    v-else-if="choices.length > 0"
    class="flex min-h-full flex-1 flex-col items-center justify-center gap-2 p-2"
  >
    <c-text variant="description">Choose Connection</c-text>
    <div class="flex flex-wrap justify-center gap-1">
      <c-button
        v-for="name in choices"
        :key="name"
        color="neutral"
        :label="address == null ? name : connectionLabel(engine, address, name)"
        size="xs"
        variant="outline"
        @click="choose(name)"
      />
    </div>
  </div>
  <div
    v-else
    ref="box"
    class="relative flex h-full min-h-full flex-1 items-center justify-center overflow-hidden"
  >
    <!-- The text at a known size, out of sight, which the fitted size scales from. Size, weight and
    a line height of one are inline, since the variant's fixed line height would not scale with the
    size and the fit would then measure width alone. -->
    <c-text
      ref="sample"
      aria-hidden="true"
      class="invisible absolute whitespace-pre"
      element="span"
      :style="{ fontSize: `${sampleSize}px`, fontWeight: textWeight, lineHeight: 1 }"
      variant="value"
    >
      {{ display || ' ' }}
    </c-text>
    <c-text
      class="text-center whitespace-pre transition-opacity"
      :class="[
        level === 'error' && 'text-error',
        level === 'warning' && 'text-warning',
        isStale && 'opacity-40',
      ]"
      data-meter-value
      :style="{ fontSize: `${fontSize}px`, fontWeight: textWeight, lineHeight: 1 }"
      variant="value"
    >
      {{ display || ' ' }}
    </c-text>
    <c-text
      class="absolute right-1 bottom-0.5"
      :class="isStale ? 'text-warning!' : 'opacity-50'"
      data-meter-age
      variant="description"
    >
      {{ updatedAt }}
    </c-text>
  </div>
</template>
