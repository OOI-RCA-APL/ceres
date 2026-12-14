<script lang="ts" setup>
import type { Address } from '@/api/address'

const { address } = defineProps<{ address: Address }>()

let expanded = $(defineModel<boolean>('expanded', { required: true }))
</script>

<template>
  <c-detail-section v-model:expanded="expanded" title="Metrics">
    <div class="flex flex-col gap-2 px-3">
      <div class="flex justify-end">
        <c-statistics-span-select />
      </div>
      <c-component-metrics-tables :address :enabled="expanded" />
    </div>
  </c-detail-section>
</template>
