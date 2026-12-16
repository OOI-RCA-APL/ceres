<script lang="ts" setup>
import { useClipboard } from '@vueuse/core'

import { useEngine } from '@/api/engine'
import { type IssuedUserInvite, userInviteLink } from '@/api/users'
import { guard } from '@/errors'
import { useForm } from '@/form'
import icons from '@/icons'
import { useNotify } from '@/notify'
import { utc } from '@/time'
import { useValidate } from '@/validate'

/** Invites a new user, then shows the link that lets them set their password, or shows a new
link for `issued` when a caller already replaced an invite. */
const { issued: given = null } = defineProps<{
  /** An invite issued before the dialog opened, shown at once. */
  issued?: IssuedUserInvite | null
}>()

/** Closes with whether a user was invited. */
const emit = defineEmits<{ close: [boolean] }>()

const engine = useEngine()
const notify = useNotify()
const validate = useValidate()
const clipboard = useClipboard({ legacy: true })

let issued = $ref<IssuedUserInvite | null>(given)
const link = $computed(() => (issued == null ? '' : userInviteLink(issued.token)))

const form = useForm({
  data: {
    username: '',
    email: '',
    admin: false,
  },
  validators: {
    username: validate.isUsername(
      'A username is required and can only contain letters, numbers or: ".-_".',
    ),
    email: validate.isEmail('A valid email address is required.'),
  },
  async onSubmit(data) {
    issued = await guard(engine.users.invite(data), {
      'already-exists-error': () => notify.error(`User "${data.username}" already exists.`),
    })
  },
})

async function copy() {
  await clipboard.copy(link)
  notify.success('Invite link copied.')
}
</script>

<template>
  <c-modal
    :dismissible="issued != null || form.data.username === ''"
    :title="issued == null ? 'Invite User' : `Invite ${issued.user.username}`"
    :ui="{ content: 'w-[480px] max-w-[95vw]' }"
    @update:open="(value: boolean) => value || emit('close', issued != null)"
  >
    <template #body>
      <div v-if="issued != null" class="flex flex-col gap-2">
        <c-text variant="description">
          Send this link to {{ issued.user.username }}. It sets their password once and stops
          working {{ utc(issued.expires).format('YYYY-MM-DD HH:mm') }} UTC.
        </c-text>
        <c-input aria-label="Invite Link" class="w-full" :model-value="link" readonly>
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
      </div>
      <form v-else class="flex flex-col gap-2" @submit.prevent="form.submit()">
        <c-input
          v-model="form.data.username"
          autofocus
          class="w-full"
          :icon="icons.user"
          placeholder="Username"
        />
        <c-input
          v-model="form.data.email"
          class="w-full"
          :icon="icons.email"
          placeholder="Email"
          type="email"
        />
        <c-switch
          v-model="form.data.admin"
          class="mt-2"
          description="Manages users and the engine."
          label="Administrator"
        />
      </form>
    </template>
    <template #footer>
      <div class="flex w-full gap-2">
        <c-button
          v-if="issued != null"
          block
          class="flex-1"
          color="primary"
          :icon="icons.copy"
          label="Copy Link"
          @click="copy()"
        />
        <c-button
          v-else
          block
          class="flex-1"
          color="primary"
          :disabled="form.validation !== 'valid'"
          :icon="icons.confirm"
          label="Invite"
          :loading="form.state === 'submitting'"
          @click="form.submit()"
        />
      </div>
    </template>
  </c-modal>
</template>
