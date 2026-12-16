<script lang="ts" setup>
import { useEngine } from '@/api/engine'
import { guard } from '@/errors'
import { useForm } from '@/form'
import icons from '@/icons'
import { useNotify } from '@/notify'
import { useValidate } from '@/validate'

/** Asks for a password reset by mail. The engine answers the same whether or not the account
exists, so the form does too. */
const emit = defineEmits<{ back: [] }>()

const engine = useEngine()
const validate = useValidate()
const notify = useNotify()

let isSent = $ref(false)

const form = useForm({
  data: {
    login: '',
  },
  validators: {
    login: validate.isNotBlank(),
  },
  async onSubmit({ login }) {
    await guard(engine.auth.requestReset(login.trim()), () => {
      notify.error('Failed to ask for a reset link.')
    })
    isSent = true
  },
})
</script>

<template>
  <div v-if="isSent" class="flex flex-col gap-3 p-4">
    <c-text variant="body2">
      If an account matches, a reset link is on its way to its email address. The link works once,
      for an hour.
    </c-text>
    <c-button block color="neutral" label="Back To Login" variant="outline" @click="emit('back')" />
  </div>
  <form v-else class="flex flex-col gap-2 p-4" @submit.prevent="form.submit()">
    <c-text class="mb-2" variant="description">
      Enter your username or email address to get a link that sets a new password.
    </c-text>
    <c-input
      v-model="form.data.login"
      aria-label="Username Or Email"
      autofocus
      class="w-full"
      :icon="icons.user"
      placeholder="Username Or Email"
    />
    <c-button
      block
      class="mt-2"
      color="primary"
      :disabled="form.validation !== 'valid'"
      label="Send Reset Link"
      :loading="form.state === 'submitting'"
      type="submit"
    />
    <c-button block color="neutral" label="Back To Login" variant="link" @click="emit('back')" />
  </form>
</template>
