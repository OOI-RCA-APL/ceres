<script lang="ts" setup>
import { isEqual } from 'lodash-es'

import type { SchemaForm, SchemaObject, SchemaPath } from '@/schema-form'
import type { Plain } from '@/utilities'

let modelValue: unknown = $(defineModel<unknown>({ required: true }))

const { form, schema, path } = defineProps<{
  form: SchemaForm
  schema: SchemaObject & { enum: Plain[] }
  path: SchemaPath
}>()

const title = $computed(() => form.getLabel(path))
const isRequired = $computed(() => form.getRequired(path))
const description = $computed(() => form.getDescription(path))

function resolve(value: unknown) {
  if (value == null) {
    return value
  }

  for (const option of schema.enum) {
    if (isEqual(option, value)) {
      return value as Plain
    }
  }

  return undefined
}

function format(value: unknown) {
  try {
    const result = JSON.stringify(value)
    if (result.startsWith('[') || result.startsWith('{')) {
      return result
    }
  } catch {
    // Fall through to the plain string form.
  }

  return String(value)
}

type Item = { label: string; value: Plain }

const items = $computed<Item[]>(() =>
  schema.enum.map((option, index) => ({
    label: schema.enumLabels?.[index] ?? format(option),
    value: option,
  })),
)

// Raw values read as code, labels as words.
const font = $computed(() => (schema.enumLabels == null ? 'font-mono' : ''))

const selected = $computed<Item | undefined>(() => {
  const resolved = resolve(modelValue)
  return items.find((item) => isEqual(item.value, resolved))
})

function onClear() {
  modelValue = undefined
}
</script>

<template>
  <div :class="form.embedded && 'contents'">
    <c-schema-form-node-label
      v-if="!form.embedded"
      :align="form.align"
      :label="title"
      schema-type="enum"
      :show-type="form.showTypes"
    />
    <!-- Embedded puts the clear beside the field rather than in the trailing slot, which is drawn
    over the field and would sit on the value it clears. -->
    <div :class="form.embedded ? 'flex min-w-0 items-center gap-0.5' : 'contents'">
      <c-select-menu
        :class="[form.embedded ? 'w-auto' : 'w-full', font]"
        :items="items"
        :model-value="selected"
        :placeholder="form.placeholder"
        :search-input="{ placeholder: 'Filter...' }"
        :size="form.embedded ? 'xs' : 'sm'"
        :ui="{
          base: [form.embedded ? 'text-3xs md:text-3xs px-0 py-0' : 'text-xs', font].join(' '),
          // The popup is sized from its anchor, and an embedded trigger is only as wide as its
          // value, which would cut the options it is offering short.
          content: form.embedded ? 'w-auto min-w-fit' : undefined,
        }"
        :variant="form.embedded ? 'none' : undefined"
        @update:model-value="(item: Item | undefined) => (modelValue = resolve(item?.value))"
      >
        <template v-if="!form.embedded" #trailing>
          <c-schema-form-node-clear-button
            v-if="!isRequired && modelValue !== undefined"
            :embedded="form.embedded"
            @click="onClear"
          />
        </template>
      </c-select-menu>
      <c-schema-form-node-clear-button
        v-if="form.embedded && !isRequired && modelValue !== undefined"
        embedded
        @click="onClear"
      />
    </div>
    <c-description
      v-if="description && !form.embedded"
      class="mt-1 ml-3 pb-1 text-2xs text-muted"
      :text="description"
    />
  </div>
</template>
