<script lang="ts" setup>
import { isEqual } from 'lodash-es'

import { schemaChoices } from '@/schema-form'
import type { SchemaChoice, SchemaForm, SchemaObject, SchemaPath } from '@/schema-form'

let modelValue: unknown = $(defineModel<unknown>({ required: true }))

const { form, schema, path } = defineProps<{
  form: SchemaForm
  schema: SchemaObject
  path: SchemaPath
}>()

const title = $computed(() => form.getLabel(path))
const isRequired = $computed(() => form.getRequired(path))
const description = $computed(() => form.getDescription(path))

const choices = $computed<SchemaChoice[]>(() => schemaChoices(schema) ?? [])

const selected = $computed(() => choices.find((choice) => isEqual(choice.value, modelValue)))

// A list or an object choice reads as code, every other one as words.
const font = $computed(() =>
  choices.some((choice) => typeof choice.value === 'object' && choice.value != null)
    ? 'font-mono'
    : '',
)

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
        :items="choices"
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
        @update:model-value="(choice: SchemaChoice | undefined) => (modelValue = choice?.value)"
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
