<script lang="ts" setup>
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import icons from '@/icons'

definePageMeta({ auth: 'admin' })

const engine = useEngine()

const query = useQuery({
  queryKey: ['groups'],
  queryFn: () => engine.groups.getAll(),
})

const groups = $computed(() => query.data.value ?? [])
</script>

<template>
  <c-card-page title="Groups">
    <template #sections>
      <c-panel>
        <template #actions>
          <c-text class="text-muted flex-1" variant="body2">
            {{ groups.length === 1 ? '1 group' : `${groups.length} groups` }}
          </c-text>
          <c-tooltip :content="{ side: 'left' }" text="Create Group">
            <c-button
              aria-label="Create Group"
              color="neutral"
              :icon="icons.add"
              size="xs"
              to="/groups/create"
              variant="ghost"
            />
          </c-tooltip>
        </template>
        <c-list class="border-default border-t" flush>
          <c-list-item v-for="group in groups" :key="group.id" :to="`/groups/${group.id}`">
            <c-text class="min-w-0 flex-1 truncate" variant="body2">{{ group.name }}</c-text>
            <c-text class="text-muted min-w-0 flex-1 truncate" variant="body2">
              {{ group.description }}
            </c-text>
          </c-list-item>
          <c-list-item v-if="groups.length === 0">
            <c-text class="text-muted block" variant="body2">No groups.</c-text>
          </c-list-item>
        </c-list>
      </c-panel>
    </template>
  </c-card-page>
</template>
