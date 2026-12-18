<script lang="ts" setup>
import { useClipboard } from '@vueuse/core'

import icons from '@/icons'
import { useNotify } from '@/notify'

/** A read-only link with a button that copies it. */
const { label, link } = defineProps<{
  /** What the link is, read by assistive technology and the copy notice. */
  label: string
  /** The link itself. */
  link: string
}>()

const notify = useNotify()
const clipboard = useClipboard({ legacy: true })

async function copy() {
  await clipboard.copy(link)
  notify.success(`${label} copied.`)
}

defineExpose({ copy })
</script>

<template>
  <c-input :aria-label="label" class="w-full" :model-value="link" readonly>
    <template #trailing>
      <c-button
        aria-label="Copy Link"
        color="neutral"
        :icon="icons.copy"
        size="xs"
        variant="link"
        @click="copy()"
      />
    </template>
  </c-input>
</template>
