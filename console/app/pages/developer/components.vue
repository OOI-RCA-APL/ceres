<script lang="ts" setup>
import type { TableColumn } from '@nuxt/ui'

import { type TextVariant, variantClasses } from '@/components/base/c-text.vue'
import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import icons from '@/icons'

const semanticColors = ['primary', 'success', 'warning', 'error', 'info', 'neutral'] as const
const buttonVariants = ['solid', 'outline', 'soft', 'subtle', 'ghost', 'link'] as const
const sizes = ['xs', 'sm', 'md'] as const
const textVariants = Object.keys(variantClasses) as TextVariant[]

type ExampleRow = { name: string; value: number; share: string }

const tableColumns: TableColumn<ExampleRow>[] = [
  { accessorKey: 'name', header: 'Name' },
  {
    accessorKey: 'value',
    header: 'Value',
    meta: { class: { th: 'text-right', td: 'text-right' } },
  },
  {
    accessorKey: 'share',
    header: 'Share',
    meta: { class: { th: 'text-right', td: 'text-right' } },
  },
]

const tableRows: ExampleRow[] = [
  { name: 'Alpha', value: 128, share: '12.5%' },
  { name: 'Beta', value: 2048, share: '50.0%' },
  { name: 'Gamma', value: 512, share: '37.5%' },
]

let inputValue = $ref('')
let selectValue = $ref('alpha')
let checked = $ref(true)
let switched = $ref(false)
let view = $ref<TableChartView>('table')
let isExpanded = $ref(true)
let isClosed = $ref(false)

const selectItems = ['alpha', 'beta', 'gamma']
</script>

<template>
  <c-full-page title="Base Components" :trail="[{ label: 'Developer' }]">
    <div class="grid grid-cols-1 items-start gap-3 p-4 xl:grid-cols-2">
      <c-panel divided title="Text">
        <div class="flex flex-col gap-2 p-3">
          <div v-for="variant in textVariants" :key="variant" class="flex items-baseline gap-4">
            <c-text class="w-24 shrink-0" variant="description">{{ variant }}</c-text>
            <c-text inline :variant="variant">The five boxing wizards jump quickly. 0123</c-text>
          </div>
        </div>
      </c-panel>

      <c-panel divided title="Buttons">
        <div class="flex flex-col gap-3 p-3">
          <div
            v-for="variant in buttonVariants"
            :key="variant"
            class="flex flex-wrap items-center gap-2"
          >
            <c-text class="w-16 shrink-0" variant="description">{{ variant }}</c-text>
            <c-button
              v-for="color in semanticColors"
              :key="color"
              :color="color"
              :label="color"
              size="sm"
              :variant="variant"
            />
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <c-text class="w-16 shrink-0" variant="description">sizes</c-text>
            <c-button v-for="size in sizes" :key="size" :icon="icons.add" :label="size" :size />
            <c-button
              aria-label="Icon Only"
              color="neutral"
              :icon="icons.add"
              size="xs"
              variant="ghost"
            />
            <c-button disabled label="disabled" size="sm" />
            <c-button label="loading" loading size="sm" />
          </div>
          <!-- The action row every form ends with: destructive left, one solid primary last. -->
          <div class="border-default flex items-center gap-2 border-t pt-3">
            <c-button color="error" :icon="icons.delete" label="Delete" size="sm" variant="soft" />
            <div class="flex-1" />
            <c-button
              color="neutral"
              :icon="icons.cancel"
              label="Cancel"
              size="sm"
              variant="outline"
            />
            <c-button :icon="icons.submit" label="Update" size="sm" />
          </div>
        </div>
      </c-panel>

      <c-panel divided title="Badges">
        <div class="flex flex-col gap-3 p-3">
          <div
            v-for="variant in ['solid', 'soft', 'subtle', 'outline'] as const"
            :key="variant"
            class="flex flex-wrap items-center gap-2"
          >
            <c-text class="w-16 shrink-0" variant="description">{{ variant }}</c-text>
            <c-badge
              v-for="color in semanticColors"
              :key="color"
              :color="color"
              size="sm"
              :variant="variant"
            >
              {{ color }}
            </c-badge>
          </div>
        </div>
      </c-panel>

      <c-panel divided title="Inputs">
        <div class="flex flex-col gap-3 p-3">
          <c-form-field description="What the field holds, in one sentence." label="Field Label">
            <c-input
              v-model="inputValue"
              class="w-full"
              :icon="icons.search"
              placeholder="Search"
            />
          </c-form-field>
          <div class="flex items-center gap-3">
            <c-input v-model="inputValue" placeholder="xs" size="xs" />
            <c-input v-model="inputValue" placeholder="sm" size="sm" />
            <c-input v-model="inputValue" placeholder="md" />
          </div>
          <div class="flex items-center gap-6">
            <c-select v-model="selectValue" class="w-32" :items="selectItems" />
            <c-checkbox v-model="checked" label="Checkbox" />
            <c-switch v-model="switched" label="Switch" />
          </div>
        </div>
      </c-panel>

      <c-panel divided title="Panel With Actions">
        <template #actions>
          <c-statistics-span-select />
          <c-tooltip :content="{ side: 'left' }" text="Add">
            <c-button
              aria-label="Add"
              color="neutral"
              :icon="icons.add"
              size="xs"
              variant="ghost"
            />
          </c-tooltip>
          <c-table-chart-toggle v-model="view" />
        </template>
        <c-preference-row
          description="A preference's explanation, muted under its label."
          label="Preference"
        >
          <c-switch v-model="switched" aria-label="Preference" />
        </c-preference-row>
        <c-preference-row
          description="Each row pads itself, so rows stack without gaps."
          label="Another"
        >
          <c-select v-model="selectValue" class="w-32" :items="selectItems" />
        </c-preference-row>
      </c-panel>

      <c-panel title="Table">
        <c-table :columns="tableColumns" :data="tableRows" />
      </c-panel>

      <c-panel divided title="Flush List">
        <c-list flush>
          <c-list-item v-for="row in tableRows" :key="row.name" to="/developer/components">
            <span class="min-w-0 grow">
              <c-text class="block truncate" variant="body2">{{ row.name }}</c-text>
              <c-text class="block truncate" variant="description">A secondary line.</c-text>
            </span>
            <c-badge color="neutral" size="sm" variant="subtle">{{ row.share }}</c-badge>
          </c-list-item>
          <c-list-item>
            <c-text class="text-muted block" variant="body2"
              >An empty list says so in a row.</c-text
            >
          </c-list-item>
        </c-list>
      </c-panel>

      <c-panel divided title="Detail Sections">
        <c-list flush>
          <c-detail-section v-model:expanded="isExpanded" title="Expanded (2)">
            <c-list-item v-for="row in tableRows.slice(0, 2)" :key="row.name">
              <c-text class="grow" variant="body2">{{ row.name }}</c-text>
            </c-list-item>
          </c-detail-section>
          <c-detail-section v-model:expanded="isClosed" title="Closed">
            <c-text class="px-3" variant="description">Hidden until opened.</c-text>
          </c-detail-section>
        </c-list>
      </c-panel>

      <c-panel divided title="Framed List">
        <div class="p-3">
          <c-list>
            <c-list-item v-for="row in tableRows" :key="row.name">
              <c-text class="grow" variant="body2">{{ row.name }}</c-text>
            </c-list-item>
          </c-list>
        </div>
      </c-panel>

      <c-panel>
        <div class="flex items-center gap-3 p-3">
          <c-text class="grow" variant="body2"
            >An untitled panel holds a form or a note alone.</c-text
          >
          <c-tooltip text="A tooltip">
            <c-button color="neutral" label="Hover" size="sm" variant="outline" />
          </c-tooltip>
        </div>
      </c-panel>
    </div>
  </c-full-page>
</template>
