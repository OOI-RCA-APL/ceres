<script lang="ts" setup>
import { upperFirst } from 'lodash-es'
import { computed } from 'vue'

import type { Address } from '@/api/address'
import { useQuery } from '@/api/client'
import { sumComponentMetrics } from '@/api/component-metrics'
import { useEngine } from '@/api/engine'
import { displayDuration, duration, useTime, utc } from '@/time'
import { formatByteSize, formatNumber } from '@/utilities'

const { address } = defineProps<{ address: Address }>()

let expanded = $(defineModel<boolean>('expanded', { required: true }))

const engine = useEngine()
const time = useTime()

type Span = { label: string; hours: number }
const spans: Span[] = [
  { label: 'Last Hour', hours: 1 },
  { label: 'Last Day', hours: 24 },
]

let spanLabel = $ref('Last Hour')
const span = $computed(() => spans.find((candidate) => candidate.label === spanLabel) ?? spans[0]!)

// The engine measures every few seconds, so a minute's polling keeps the totals current without
// refetching a day of stored periods each measurement.
const query = useQuery({
  queryKey: computed(() => ['component-metrics', address.toString(), span.hours]),
  queryFn: () =>
    engine.components.getMetrics(address, utc().subtract(duration(span.hours, 'h')).format()),
  enabled: computed(() => expanded),
  refetchInterval: duration(1, 'm').asMilliseconds(),
  placeholderData: (previous) => previous,
  retry: false,
})

const sums = $computed(() =>
  query.data.value == null ? null : sumComponentMetrics(query.data.value),
)

function seconds(value: number): string {
  return value < 1 ? `${formatNumber(value * 1000, 0)} ms` : `${formatNumber(value, 2)} s`
}

function since(timestamp: string | null): string {
  if (timestamp == null) {
    return 'Never'
  }

  const elapsed = Math.max(time.now.diff(utc(timestamp), 'second'), 0)
  return `${displayDuration(elapsed, { short: true, decimals: 0 })} ago`
}
</script>

<template>
  <c-detail-section v-model:expanded="expanded" title="Metrics">
    <div class="flex flex-col gap-2 px-3">
      <div class="flex justify-end">
        <c-select-menu
          v-model="spanLabel"
          :items="spans.map((candidate) => candidate.label)"
          :search-input="false"
          size="xs"
          variant="ghost"
        />
      </div>
      <c-text v-if="query.isError.value" variant="description">
        The metrics could not be loaded.
      </c-text>
      <c-text
        v-else-if="sums != null && sums.connections.length === 0 && sums.runs.length === 0"
        variant="description"
      >
        Nothing received or run in this span.
      </c-text>
      <template v-else-if="sums != null">
        <table v-if="sums.connections.length > 0" class="w-full">
          <thead>
            <tr class="text-muted">
              <th class="text-left"><c-text variant="body3">Connection</c-text></th>
              <th class="text-right"><c-text variant="body3">Received</c-text></th>
              <th class="text-right"><c-text variant="body3">Messages</c-text></th>
              <th class="text-right"><c-text variant="body3">Reconnects</c-text></th>
              <th class="text-right"><c-text variant="body3">Last Message</c-text></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="connection in sums.connections" :key="connection.name">
              <td>
                <c-text variant="mono-md">{{ connection.name }}</c-text>
              </td>
              <td class="text-right">
                <c-text variant="body2">{{ formatByteSize(connection.bytes) }}</c-text>
              </td>
              <td class="text-right">
                <c-text variant="body2">{{ formatNumber(connection.messages, 0) }}</c-text>
              </td>
              <td class="text-right" :class="connection.reconnects > 0 && 'text-warning'">
                <c-text variant="body2">{{ connection.reconnects }}</c-text>
              </td>
              <td class="text-right">
                <c-text variant="body2">{{ since(connection.last_received) }}</c-text>
              </td>
            </tr>
          </tbody>
        </table>
        <table v-if="sums.runs.length > 0" class="w-full">
          <thead>
            <tr class="text-muted">
              <th class="text-left"><c-text variant="body3">Run</c-text></th>
              <th class="text-right"><c-text variant="body3">Runs</c-text></th>
              <th class="text-right"><c-text variant="body3">Failures</c-text></th>
              <th class="text-right"><c-text variant="body3">Average</c-text></th>
              <th class="text-right"><c-text variant="body3">Longest</c-text></th>
            </tr>
          </thead>
          <tbody>
            <tr v-for="run in sums.runs" :key="`${run.kind}:${run.name}`">
              <td>
                <c-text variant="mono-md">{{ run.name }}</c-text>
                <c-text class="text-muted ml-1" element="span" variant="description">
                  {{ upperFirst(run.kind) }}
                </c-text>
              </td>
              <td class="text-right">
                <c-text variant="body2">{{ formatNumber(run.count, 0) }}</c-text>
              </td>
              <td class="text-right" :class="run.failures > 0 && 'text-error'">
                <c-text variant="body2">{{ formatNumber(run.failures, 0) }}</c-text>
              </td>
              <td class="text-right">
                <c-text variant="body2">{{ seconds(run.seconds / run.count) }}</c-text>
              </td>
              <td class="text-right">
                <c-text variant="body2">{{ seconds(run.longest) }}</c-text>
              </td>
            </tr>
          </tbody>
        </table>
      </template>
    </div>
  </c-detail-section>
</template>
