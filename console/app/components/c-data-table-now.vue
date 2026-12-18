<script lang="ts" setup>
import { useEngine } from '@/api/engine'
import { formatDataValue } from '@/data-format'
import { dataCapabilities, dataUnitGroup } from '@/data-sources'
import type { DataTableRow } from '@/data-table'
import { useLatestParticle } from '@/particle-data'
import { fieldUnit } from '@/particle-types'
import { particleFieldValue, thresholdLevel, type ValueThresholds } from '@/particle-values'
import { displayDuration, useTime, utc } from '@/time'
import { useWorkspace } from '@/workspace'

const { decimals, over, row, thresholds } = defineProps<{
  row: DataTableRow
  decimals: number
  /** The trailing window a total's or a ratio's "Now" covers, in milliseconds. */
  over: number
  thresholds: ValueThresholds | undefined
}>()

const engine = useEngine()
const time = useTime()
const workspace = useWorkspace()

const particleSource = $computed(() => (row.source.kind === 'particle' ? row.source : null))

const address = $computed(() =>
  particleSource == null
    ? null
    : (workspace.resolveAddress(particleSource.address)?.toString() ?? null),
)

const latest = useLatestParticle(() =>
  particleSource == null
    ? null
    : {
        address,
        type: particleSource.type ?? null,
        connection:
          particleSource.connection.kind === 'named' ? particleSource.connection.name : null,
        unattributed: particleSource.connection.kind === 'unattributed',
      },
)
const particle = $(latest.particle)

const value = $computed((): unknown => {
  if (particleSource != null) {
    return particle == null ? undefined : particleFieldValue(particle, particleSource.field)
  }

  return row.now?.value
})

const observedAt = $computed(() => {
  if (particleSource != null) {
    return particle == null ? null : utc(particle.timestamp).valueOf()
  }

  return row.now?.observedAt ?? null
})

const unit = $computed(() => {
  if (particleSource == null) {
    return ''
  }

  const types = address == null ? [] : (engine.components.get(address)?.particles ?? [])
  return fieldUnit(types, particleSource.type, particleSource.field) ?? ''
})

const display = $computed(() => {
  if (value === undefined) {
    return ''
  }

  const group = dataUnitGroup(row.source)
  return formatDataValue(value, group, decimals, group === 'unknown' ? unit : '')
})

const level = $computed(() => (thresholds == null ? null : thresholdLevel(value, thresholds)))

const isGauge = $computed(() => dataCapabilities(row.source).semantics === 'gauge')

/** When a gauge was measured, or the window a total covers. */
const note = $computed(() => {
  if (!isGauge) {
    return `Over the last ${displayDuration(over / 1000, { decimals: 0, hideOne: true })}`
  }

  if (observedAt == null) {
    return 'Nothing measured yet'
  }

  const age = time.nowFast.valueOf() - observedAt
  return age < 1500
    ? 'Measured now'
    : `Measured ${displayDuration(age / 1000, { decimals: 0 })} ago`
})

const unavailable = $computed(() => row.now != null && !row.now.available)
</script>

<template>
  <c-tooltip v-if="unavailable" text="Nothing measures this here.">
    <c-text class="text-muted" element="span" variant="body3">Not Available</c-text>
  </c-tooltip>
  <c-tooltip v-else :text="note">
    <span
      class="tabular-nums"
      :class="[level === 'error' && 'text-error', level === 'warning' && 'text-warning']"
      data-table-now
    >
      {{ display }}
    </span>
  </c-tooltip>
</template>
