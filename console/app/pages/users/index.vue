<script lang="ts" setup>
import { orderBy, uniqBy } from 'lodash-es'

import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import icons from '@/icons'
import { debouncedComputed } from '@/utilities'

definePageMeta({ auth: 'admin' })

const engine = useEngine()

let search = $ref('')

// Two queries because the engine matches one field per filter, and a search box that only found
// usernames would miss a user looked up by their address.
const query = useQuery({
  queryKey: debouncedComputed(() => ['users', search], 100),
  queryFn: async () => {
    const [usernameMatches, emailMatches] = await Promise.all([
      engine.users.getAll({ username_contains: search }),
      engine.users.getAll({ email_contains: search }),
    ])

    return orderBy(uniqBy([...usernameMatches, ...emailMatches], 'id'), 'username')
  },
  placeholderData: (previous) => previous,
})

const users = $computed(() => query.data.value ?? [])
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
          </c-list-item>
          <c-list-item v-if="users.length === 0">
            <c-text class="text-muted block" variant="body2">No users.</c-text>
          </c-list-item>
        </c-list>
      </c-panel>
    </template>
  </c-card-page>
</template>
