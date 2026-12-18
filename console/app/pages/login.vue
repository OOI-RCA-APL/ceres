<script lang="ts" setup>
import { onMounted } from 'vue'

import { useEngine } from '@/api/engine'
import { guard } from '@/errors'
import { useForm } from '@/form'
import icons from '@/icons'
import { useNavigation } from '@/navigation'
import { useNotify } from '@/notify'
import { useValidate } from '@/validate'

const engine = useEngine()
const navigation = useNavigation()
const validate = useValidate()
const notify = useNotify()

// The features answer before login, and say whether there is an authority to offer.
onMounted(() => engine.auth.loadFeatures())

// Where to land after signing in, carried in the query by the guard that sent the user here.
const redirect = $computed(() => {
  const value = navigation.route.query.redirect
  return typeof value === 'string' && value !== '' ? value : null
})

// The setup link the engine prints carries its setup code.
const setupCode = $computed(() => {
  const value = navigation.route.query.setup
  return typeof value === 'string' ? value : null
})

// An invite link carries the token that lets its user choose a password.
const inviteToken = $computed(() => {
  const value = navigation.route.query.invite
  return typeof value === 'string' && value !== '' ? value : null
})

// A password reset link carries the token that lets its user choose a new password.
const resetToken = $computed(() => {
  const value = navigation.route.query.reset
  return typeof value === 'string' && value !== '' ? value : null
})

let isRequestingReset = $ref(false)

async function enter() {
  await navigation.go(redirect ?? '/')
}

let isShowingPassword = $ref(false)

const form = useForm({
  data: {
    username: '',
    password: '',
  },
  validators: {
    username: validate.isNotBlank(),
    password: validate.isNotBlank(),
  },
  async onSubmit({ username, password }) {
    const identity = await guard(engine.auth.login(username, password), {
      'bad-credentials-error': () => {
        notify.error('Failed to log in. Incorrect username or password.')
      },
      'not-permitted-error': () => {
        notify.error('Failed to log in. This account is disabled.')
      },
    })

    notify.success(`Logged in as "${identity.user.username}".`, {
      icon: icons.user,
    })

    await enter()
  },
})
</script>

<template>
  <c-sign-in-page v-if="inviteToken != null" title="Create Account">
    <c-choose-password-form kind="invite" :token="inviteToken" @accepted="enter()" />
    <template #after>
      <c-trust-link :authority="engine.auth.authority" class="mt-3" />
    </template>
  </c-sign-in-page>
  <c-sign-in-page v-else-if="resetToken != null" title="Reset Password">
    <c-choose-password-form kind="reset" :token="resetToken" @accepted="enter()" />
    <template #after>
      <c-trust-link :authority="engine.auth.authority" class="mt-3" />
    </template>
  </c-sign-in-page>
  <c-sign-in-page v-else-if="engine.auth.setup != null" title="Create Account">
    <c-setup-form :code="setupCode" :setup="engine.auth.setup" @created="enter()" />
    <template #after>
      <c-trust-link :authority="engine.auth.authority" class="mt-3" />
    </template>
  </c-sign-in-page>
  <c-sign-in-page v-else-if="isRequestingReset" title="Reset Password">
    <c-reset-request-form @back="isRequestingReset = false" />
    <template #after>
      <c-trust-link :authority="engine.auth.authority" class="mt-3" />
    </template>
  </c-sign-in-page>
  <c-sign-in-page v-else title="Login">
    <form class="flex flex-col gap-2 p-4" @submit.prevent="form.submit()">
      <c-input
        v-model="form.data.username"
        autofocus
        class="w-full"
        :icon="icons.user"
        placeholder="Username"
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
            color="neutral"
            :icon="isShowingPassword ? icons.view : icons.locked"
            size="xs"
            variant="link"
            @click="isShowingPassword = !isShowingPassword"
          />
        </template>
      </c-input>
      <c-button
        block
        class="mt-2"
        color="primary"
        :disabled="form.validation !== 'valid'"
        label="Submit"
        :loading="form.state === 'submitting'"
        type="submit"
      />
      <c-button
        v-if="engine.auth.canResetPassword"
        block
        color="neutral"
        label="Forgot Password?"
        variant="link"
        @click="isRequestingReset = true"
      />
    </form>
    <template #after>
      <c-trust-link :authority="engine.auth.authority" class="mt-3" />
    </template>
  </c-sign-in-page>
</template>
