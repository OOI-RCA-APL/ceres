<script lang="ts" setup>
import { watch } from 'vue'

import { setupCodeDigit, setupCodeDigits, setupCodeLength } from '@/setup-code'

/** A setup code typed into eight boxes split by a fixed dash, which nobody has to type.

Every character becomes an uppercase digit or is refused as it arrives, and a paste in any form
fills the boxes from the one it lands in. */
const { autofocus = false } = defineProps<{
  autofocus?: boolean
}>()

/** The code's digits without the dash. */
const model = defineModel<string>({ required: true })

type PinInputHandle = { inputsRef: { $el: HTMLInputElement }[] }
const pinInput = $ref<PinInputHandle | null>(null)

// The boxes keep their positions while one is cleared, where the model's digits close up.
let boxes = $ref<string[]>([...model.value])

watch(
  () => boxes,
  (characters) => {
    const normalized = characters.map(setupCodeDigit)
    if (normalized.some((digit, index) => digit !== characters[index])) {
      boxes = normalized
    }

    model.value = normalized.join('')
  },
)

watch(model, (digits) => {
  if (digits !== boxes.map(setupCodeDigit).join('')) {
    boxes = [...digits]
  }
})

function inputs(): HTMLInputElement[] {
  return pinInput?.inputsRef.map((input) => input.$el) ?? []
}

/** Refuse a typed character no setup code holds before the box takes it and moves on. */
function refuseOthers(event: InputEvent) {
  if (event.data != null && event.data.length === 1 && setupCodeDigit(event.data) === '') {
    event.preventDefault()
  }
}

/** Fill the boxes from the one the paste lands in, a whole code always from the first. */
function paste(event: ClipboardEvent) {
  event.preventDefault()
  event.stopPropagation()

  const digits = setupCodeDigits(event.clipboardData?.getData('text') ?? '')
  const targets = inputs()
  const landed = targets.findIndex((input) => input === event.target)
  const start = digits.length === setupCodeLength || landed < 0 ? 0 : landed
  const filled = [...boxes]
  for (const [offset, digit] of [...digits].entries()) {
    if (start + offset < setupCodeLength) {
      filled[start + offset] = digit
    }
  }

  boxes = filled
  targets[Math.min(start + digits.length, setupCodeLength - 1)]?.focus()
}
</script>

<template>
  <div @beforeinput.capture="refuseOthers" @paste.capture="paste">
    <c-pin-input
      ref="pinInput"
      v-model="boxes"
      aria-label="Setup Code"
      :autofocus="autofocus"
      class="w-full justify-between"
      :length="setupCodeLength"
      :separator="4"
      size="lg"
      :ui="{
        root: 'flex',
        base: 'h-9 w-auto min-w-0 flex-1 font-mono uppercase',
        separator: 'w-2',
      }"
    >
      <template #separator>-</template>
    </c-pin-input>
  </div>
</template>
