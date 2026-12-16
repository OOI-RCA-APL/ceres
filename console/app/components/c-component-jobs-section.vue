<script lang="ts" setup>
import { computed, watch } from 'vue'

import type { Address } from '@/api/address'
import { useQuery } from '@/api/client'
import type { JobInfo } from '@/api/components'
import { useEngine } from '@/api/engine'
import { utc } from '@/time'

const { address } = defineProps<{ address: Address }>()

let expanded = $(defineModel<boolean>('expanded', { required: true }))

const engine = useEngine()

const jobsQuery = useQuery({
  queryKey: computed(() => ['component-jobs', address.toString()]),
  queryFn: () => engine.components.getJobs(address),
  retry: false,
})

// A component's scheduler stops and starts with it, changing each job's next run, and the
// statuses stream pushes on each lifecycle event.
watch(
  () => engine.statuses.get(address),
  () => {
    void jobsQuery.refetch()
  },
)

const jobs = $computed(() => jobsQuery.data.value ?? [])

/** Describe what a job calls, unless it calls its own component, and its schedule. */
function jobLabel(job: JobInfo): string {
  const target = job.component === address.toString() ? '' : `Calls ${job.component} `
  const schedule = `${target}Schedule "${job.schedule}"`
  if (job.next_run == null) {
    return `${schedule}, not scheduled to run.`
  }

  return `${schedule}, next run at ${utc(job.next_run).format('YYYY-MM-DD HH:mm')} UTC.`
}
</script>

<template>
  <c-detail-section v-model:expanded="expanded" :title="`Jobs (${jobs.length})`">
    <c-text v-if="jobs.length === 0" class="px-3" variant="description">No jobs.</c-text>
    <c-list-item v-for="job in jobs" :key="job.name">
      <div class="grow">
        <c-text variant="body2">{{ job.name }}</c-text>
        <c-text variant="description">{{ jobLabel(job) }}</c-text>
      </div>
    </c-list-item>
  </c-detail-section>
</template>
