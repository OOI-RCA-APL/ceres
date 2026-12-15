<script lang="ts" setup>
import { computed } from 'vue'

import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import type { User } from '@/api/users'
import { useDialogs } from '@/dialogs'
import { guard } from '@/errors'
import icons from '@/icons'
import { usePageParameter, useNavigation } from '@/navigation'
import { useNotify } from '@/notify'

definePageMeta({ auth: 'admin' })

const engine = useEngine()
const navigation = useNavigation()
const dialogs = useDialogs()
const notify = useNotify()

const id = usePageParameter('id')

const membersQuery = useQuery({
  queryKey: computed(() => ['group-members', id]),
  queryFn: () => engine.groups.getMembers(id),
})

const members = $computed(() => membersQuery.data.value ?? [])

const allUsersQuery = useQuery({
  queryKey: ['all-users'],
  queryFn: () => engine.users.getAll(),
})

const memberUserIds = $computed(() => new Set(members.map((membership) => membership.user_id)))

const memberUsers = $computed(
  () => allUsersQuery.data.value?.filter((user) => memberUserIds.has(user.id)) ?? [],
)

let isAddingMember = $ref(false)

async function addMember(user: User) {
  isAddingMember = false
  await guard(engine.groups.addMember(id, user.id), () => {
    notify.error('Failed to add member.')
  })
  notify.success(`Added "${user.username}".`)
  await membersQuery.refetch()
  await allUsersQuery.refetch()
}

function promptRemoveMember(user: User) {
  dialogs
    .show({
      title: 'Remove Member',
      message: `Remove "${user.username}" from this group?`,
      okLabel: 'Remove',
      okColor: 'error',
    })
    .onOk(async () => {
      await guard(engine.groups.removeMember(id, user.id), () => {
        notify.error('Failed to remove member.')
      })
      notify.success(`Removed "${user.username}".`)
      await membersQuery.refetch()
    })
}

function promptDelete() {
  dialogs
    .delete({ title: 'Delete Group', message: 'Permanently delete this group?' })
    .onOk(async () => {
      await engine.groups.delete(id)
      notify.success('Group deleted.')
      await navigation.go('/groups')
    })
}
</script>

<template>
  <c-group-page :id>
    <c-panel divided :title="`Members (${memberUsers.length})`">
      <template #actions>
        <c-popover
          v-model:open="isAddingMember"
          :content="{ side: 'bottom', align: 'end' }"
          :ui="{ content: 'w-[220px]' }"
        >
          <c-tooltip :content="{ side: 'left' }" text="Add Member">
            <c-button
              aria-label="Add Member"
              color="neutral"
              :icon="icons.add"
              size="xs"
              variant="ghost"
            />
          </c-tooltip>
          <template #content>
            <c-user-chooser
              :omit="(user: User) => memberUserIds.has(user.id)"
              @select="addMember"
            />
          </template>
        </c-popover>
      </template>
      <c-list flush>
        <c-list-item v-for="user in memberUsers" :key="user.id" :to="`/users/${user.id}`">
          <span class="min-w-0 grow">
            <c-text class="block truncate" variant="body2">{{ user.username }}</c-text>
            <c-text class="block truncate" variant="description">{{ user.email }}</c-text>
          </span>
          <c-button
            aria-label="Remove Member"
            color="error"
            :icon="icons.delete"
            size="xs"
            variant="ghost"
            @click.prevent="promptRemoveMember(user)"
          />
        </c-list-item>
        <c-list-item v-if="memberUsers.length === 0">
          <c-text class="text-muted block" variant="body2">No members.</c-text>
        </c-list-item>
      </c-list>
    </c-panel>

    <c-permissions-section :subject-id="id" subject-type="group" />

    <c-panel divided title="Danger Zone">
      <div class="flex items-center gap-6 p-3">
        <c-text class="grow" variant="description">
          Deleting the group removes its members' access through it.
        </c-text>
        <c-button
          color="error"
          :icon="icons.delete"
          label="Delete Group"
          variant="soft"
          @click="promptDelete"
        />
      </div>
    </c-panel>
  </c-group-page>
</template>
