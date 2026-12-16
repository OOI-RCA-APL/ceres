<script lang="ts" setup>
import type { AuthSetup } from '@/api/auth'
import { useEngine } from '@/api/engine'
import { guard } from '@/errors'
import { useForm } from '@/form'
import icons from '@/icons'
import { useNotify } from '@/notify'
import { setupCodeDigits, setupCodeLength } from '@/setup-code'
import { useValidate } from '@/validate'

/** The form creating the first account, asking for the setup code on another machine. */
const { code = null, setup } = defineProps<{
  /** A setup code the link carried, filling the code boxes. */
  code?: string | null
  setup: AuthSetup
}>()

const emit = defineEmits<{ created: [] }>()

const engine = useEngine()
const validate = useValidate()
const notify = useNotify()

let isShowingPassword = $ref(false)

const form = useForm({
  data: {
    code: setupCodeDigits(code ?? ''),
    username: setup.username ?? '',
    email: '',
    password: '',
    admin: true,
  },
  validators: {
    code: (digits: string) =>
      !setup.code || digits.length === setupCodeLength || 'Enter the setup code.',
    username: validate.isUsername(
      'A username is required and can only contain letters, numbers or: ".-_".',
    ),
    email: validate.isEmail('A valid email address is required.'),
    password: validate.isNotEmpty('A password is required.'),
  },
  async onSubmit({ code, ...account }) {
    const identity = await guard(
      engine.auth.createFirstAccount({ ...account, code: setup.code ? code : null }),
      {
        'bad-credentials-error': () => {
          notify.error('Failed to create the account. The setup code is incorrect.')
        },
        'setup-closed-error': () => {
          notify.error('An account already exists. Log in instead.')
          void engine.auth.loadFeatures()
        },
      },
    )

    notify.success(`Created account "${identity.user.username}".`, { icon: icons.user })
    emit('created')
  },
})
</script>

<template>
  <form class="flex flex-col gap-2 p-4" @submit.prevent="form.submit()">
    <c-text class="mb-2" variant="description">
      No user exists yet. Create the first account to sign in to this engine.
    </c-text>
    <template v-if="setup.code">
      <c-text element="label" variant="label">Setup Code</c-text>
      <c-setup-code-input v-model="form.data.code" :autofocus="form.data.code === ''" />
      <c-text class="mb-2" variant="description">
        Shown by <code>ceres console url</code> on the engine's machine.
      </c-text>
    </template>
    <c-input
      v-model="form.data.username"
      :autofocus="!setup.code && form.data.username === ''"
      class="w-full"
      :icon="icons.user"
      placeholder="Username"
    />
    <c-input
      v-model="form.data.email"
      :autofocus="!setup.code && form.data.username !== ''"
      class="w-full"
      :icon="icons.email"
      placeholder="Email"
      type="email"
    />
    <c-input
      v-model="form.data.password"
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
    <c-switch
      v-model="form.data.admin"
      class="mt-1"
      description="Manages users and the engine."
      label="Administrator"
      size="sm"
    />
    <c-button
      block
      class="mt-2"
      color="primary"
      :disabled="form.validation !== 'valid'"
      label="Create Account"
      :loading="form.state === 'submitting'"
      type="submit"
    />
  </form>
</template>
