<script lang="ts" setup>
import { type IssuedUserPasswordReset, accountLink } from '@/api/users'
import CLinkField from '@/components/c-link-field.vue'
import icons from '@/icons'
import { utc } from '@/time'

/** Shows a password reset an administrator just issued, with the link that sets the user's
password. */
const { issued } = defineProps<{
  /** The reset just issued. */
  issued: IssuedUserPasswordReset
}>()

const emit = defineEmits<{ close: [boolean] }>()

const link = $computed(() => accountLink('reset', issued.token))
const linkField = $ref<InstanceType<typeof CLinkField> | null>(null)
</script>

<template>
  <c-modal
    :title="`Reset Password Of ${issued.user.username}`"
    :ui="{ content: 'w-[480px] max-w-[95vw]' }"
    @update:open="(value: boolean) => value || emit('close', true)"
  >
    <template #body>
      <div class="flex flex-col gap-2">
        <c-text variant="description">
          {{
            issued.mailed
              ? `The link went to ${issued.user.email}, and you can send it yourself too.`
              : `Send this link to ${issued.user.username}.`
          }}
          It sets a new password once and stops working
          {{ utc(issued.expires).format('YYYY-MM-DD HH:mm') }} UTC. Their current password works
          until then.
        </c-text>
        <c-link-field ref="linkField" label="Reset Link" :link />
      </div>
    </template>
    <template #footer>
      <c-button
        block
        color="primary"
        :icon="icons.copy"
        label="Copy Link"
        @click="linkField?.copy()"
      />
    </template>
  </c-modal>
</template>
