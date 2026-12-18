<script lang="ts" setup>
import { onMounted } from 'vue'

import type { Identity } from '@/api/auth'
import { useEngine } from '@/api/engine'
import { guard } from '@/errors'
import { useForm } from '@/form'
import icons from '@/icons'
import { useNotify } from '@/notify'
import { useValidate } from '@/validate'

/** The form an invite or password reset link opens, which sets the user's password and signs
in. */
const { kind, token } = defineProps<{
  /** Which link opened the form. */
  kind: 'invite' | 'reset'
  /** The token the link carried. */
  token: string
}>()

const emit = defineEmits<{ accepted: [] }>()

const engine = useEngine()
const validate = useValidate()
const notify = useNotify()

const unusable =
  kind === 'invite'
    ? 'This invite link is used or expired. Ask an administrator for a new one.'
    : 'This reset link is used or expired. Ask for a new one from the login page.'

// `undefined` while the check runs, `null` once the token proves unusable.
let username = $ref<string | null | undefined>(undefined)
let isShowingPassword = $ref(false)

onMounted(async () => {
  const user =
    kind === 'invite' ? await engine.auth.checkInvite(token) : await engine.auth.checkReset(token)
  username = user?.username ?? null
})

const form = useForm({
  data: {
    password: '',
    confirmation: '',
  },
  validators: (data) => ({
    password: validate.isNotEmpty('A password is required.'),
    confirmation: (confirmation: string) =>
      confirmation === data.password || 'The passwords do not match.',
  }),
  async onSubmit({ password }) {
    const refuse = () => {
      notify.error(unusable)
      username = null
    }
    const identity: Identity =
      kind === 'invite'
        ? await guard(engine.auth.acceptInvite(token, password), {
            'invite-invalid-error': refuse,
          })
        : await guard(engine.auth.acceptReset(token, password), { 'reset-invalid-error': refuse })

    notify.success(`Logged in as "${identity.user.username}".`, { icon: icons.user })
    emit('accepted')
  },
})
</script>

<template>
  <div v-if="username === undefined" class="flex justify-center p-6">
    <c-icon class="text-muted animate-spin" :name="icons.loading" size="20" />
  </div>
  <div v-else-if="username === null" class="flex flex-col gap-3 p-4">
    <c-text variant="body2">{{ unusable }}</c-text>
    <c-button block color="neutral" label="Go To Login" to="/login" variant="outline" />
  </div>
  <form v-else class="flex flex-col gap-2 p-4" @submit.prevent="form.submit()">
    <c-text class="mb-2" variant="description">
      {{
        kind === 'invite'
          ? 'Choose a password to finish setting up your account.'
          : 'Choose a new password. Every other session of this account signs out.'
      }}
    </c-text>
    <c-input
      class="w-full"
      disabled
      :icon="icons.user"
      :model-value="username"
      placeholder="Username"
    />
    <c-input
      v-model="form.data.password"
      autofocus
      class="w-full"
      :icon="icons.password"
      placeholder="Password"
      :type="isShowingPassword ? 'text' : 'password'"
    >
      <template #trailing>
        <c-button
          :aria-label="isShowingPassword ? 'Hide Password' : 'Show Password'"
          color="neutral"
          :icon="isShowingPassword ? icons.view : icons.locked"
          size="xs"
          variant="link"
          @click="isShowingPassword = !isShowingPassword"
        />
      </template>
    </c-input>
    <c-input
      v-model="form.data.confirmation"
      class="w-full"
      :icon="icons.password"
      placeholder="Confirm Password"
      :type="isShowingPassword ? 'text' : 'password'"
    />
    <c-button
      block
      class="mt-2"
      color="primary"
      :disabled="form.validation !== 'valid'"
      :label="kind === 'invite' ? 'Create Account' : 'Set Password'"
      :loading="form.state === 'submitting'"
      type="submit"
    />
  </form>
</template>
