<script lang="ts" setup>
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import { useDialogs } from '@/dialogs'
import icons from '@/icons'
import { useTime, utc } from '@/time'
import { debouncedComputed } from '@/utilities'

definePageMeta({ auth: 'admin' })

const engine = useEngine()
const dialogs = useDialogs()
const time = useTime()

let search = $ref('')

const query = useQuery({
  queryKey: debouncedComputed(() => ['users', search], 100),
  queryFn: () => engine.users.getAll({ order: 'username' }, search),
  placeholderData: (previous) => previous,
})

const invitesQuery = useQuery({
  queryKey: ['user-invites'],
  queryFn: () => engine.users.getInvites(),
})

const users = $computed(() => query.data.value ?? [])

// Keyed by user so each row looks its invite up in constant time.
const invites = $computed(
  () => new Map((invitesQuery.data.value ?? []).map((invite) => [invite.user_id, invite])),
)

/** Where a user's invite stands, `null` for a user holding none. */
function inviteState(userId: string): 'invited' | 'expired' | null {
  const invite = invites.get(userId)
  if (invite == null) {
    return null
  }

  return utc(invite.expires).isBefore(time.now) ? 'expired' : 'invited'
}

function invite() {
  dialogs.inviteUser().onOk(() => {
    void query.refetch()
    void invitesQuery.refetch()
  })
}
</script>

<template>
  <c-card-page title="Users">
    <template #sections>
      <c-panel>
        <template #actions>
          <c-input
            v-model="search"
            aria-label="Search Users"
            autofocus
            class="flex-1"
            :icon="icons.search"
            :loading="query.isLoading.value"
            placeholder="Search"
            size="xs"
            :spellcheck="false"
          />
          <c-tooltip :content="{ side: 'left' }" text="Invite User">
            <c-button
              aria-label="Invite User"
              color="neutral"
              :icon="icons.invite"
              size="xs"
              variant="ghost"
              @click="invite()"
            />
          </c-tooltip>
          <c-tooltip :content="{ side: 'left' }" text="Create User">
            <c-button
              aria-label="Create User"
              color="neutral"
              :icon="icons.add"
              size="xs"
              to="/users/create"
              variant="ghost"
            />
          </c-tooltip>
        </template>
        <c-list class="border-default max-h-[480px] overflow-y-auto border-t" flush>
          <c-list-item v-for="user in users" :key="user.id" :to="`/users/${user.id}`">
            <c-icon class="shrink-0" :name="user.admin ? icons.admin : icons.user" size="16" />
            <c-text class="min-w-0 flex-1 truncate" variant="body2">{{ user.username }}</c-text>
            <c-text class="text-muted min-w-0 flex-1 truncate" variant="body2">
              {{ user.email }}
            </c-text>
            <c-badge
              v-if="inviteState(user.id) != null"
              :color="inviteState(user.id) === 'expired' ? 'warning' : 'neutral'"
              size="sm"
              variant="subtle"
            >
              {{ inviteState(user.id) === 'expired' ? 'Invite Expired' : 'Invited' }}
            </c-badge>
          </c-list-item>
          <c-list-item v-if="users.length === 0">
            <c-text class="text-muted block" variant="body2">No users.</c-text>
          </c-list-item>
        </c-list>
      </c-panel>
    </template>
  </c-card-page>
</template>
