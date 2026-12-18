<script lang="ts" setup>
import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import {
  type FileMount,
  childComponentFolders,
  fileComponentFolderName,
  filesPlacePath,
  filePlace,
  isFileMountUnder,
} from '@/api/files'
import icons from '@/icons'

const { root = null, linked = true } = defineProps<{
  /** The component whose folder this lists, its own mounts then its subcomponents' folders, the
  top of the list with the project's own mounts when null. */
  root?: string | null
  /** Whether each row links to its page, rather than emitting `open` or `openFolder`. */
  linked?: boolean
}>()

const emit = defineEmits<{
  open: [mount: FileMount]
  openFolder: [component: string]
}>()

defineSlots<{
  /** What shows when nothing is listed. */
  empty?: () => unknown
}>()

const engine = useEngine()

// The same filter bar a folder's listing has, so moving between the two shifts nothing.
let filter = $ref('')

/** Whether `name` answers the filter, the way a listing's entries do. */
function matches(name: string): boolean {
  return name.toLowerCase().includes(filter.trim().toLowerCase())
}

const mountsQuery = useQuery({
  queryKey: ['files', 'mounts'],
  queryFn: () => engine.files.getMounts(),
})

const allFolders = $computed(() => childComponentFolders(mountsQuery.data.value ?? [], root))

const allMounts = $computed(() =>
  (mountsQuery.data.value ?? [])
    .filter((current) => current.component === root)
    .sort((left, right) => left.label.localeCompare(right.label)),
)

const folders = $computed(() =>
  allFolders.filter((folder) => matches(fileComponentFolderName(folder))),
)

const mounts = $computed(() => allMounts.filter((current) => matches(current.label)))

/** The folders holding no mount the caller may change. */
const readOnlyFolders = $computed(
  () =>
    new Set(
      folders.filter((folder) =>
        (mountsQuery.data.value ?? []).every(
          (mount) => !isFileMountUnder(mount, folder) || mount.access !== 'edit',
        ),
      ),
    ),
)
</script>

<template>
  <!-- Present even with nothing listed, so the bar holds its place moving into a folder. -->
  <div class="flex shrink-0 items-center gap-2">
    <c-file-filter
      v-model="filter"
      :count="folders.length + mounts.length"
      :loading="mountsQuery.isFetching.value"
    />
  </div>
  <slot
    v-if="mountsQuery.isSuccess.value && allFolders.length === 0 && allMounts.length === 0"
    name="empty"
  >
    <c-text class="text-muted" variant="body3">
      {{
        engine.auth.user?.admin
          ? 'No file mounts are set up.'
          : 'No file mounts are shared with you.'
      }}
    </c-text>
  </slot>
  <div v-else-if="folders.length > 0 || mounts.length > 0" class="flex flex-col gap-3">
    <section v-if="mounts.length > 0" class="flex flex-col gap-1">
      <c-text class="text-muted px-1" variant="th">
        {{ root ?? 'Project' }}
      </c-text>
      <c-list>
        <c-file-mount
          v-for="current in mounts"
          :key="current.id"
          :linked
          :mount="current"
          @click="emit('open', current)"
        />
      </c-list>
    </section>
    <section v-if="folders.length > 0" class="flex flex-col gap-1">
      <c-text class="text-muted px-1" variant="th">Components</c-text>
      <c-list>
        <c-list-item
          v-for="folder in folders"
          :key="folder"
          :to="linked ? filesPlacePath(filePlace(null, [], folder)) : null"
          @click="emit('openFolder', folder)"
        >
          <c-icon class="shrink-0" :name="icons.components" size="16" />
          <div class="flex min-w-0 flex-1 items-center gap-1.5">
            <c-text class="min-w-0 truncate" variant="body3">
              {{ fileComponentFolderName(folder) }}
            </c-text>
            <c-file-read-only-lock v-if="readOnlyFolders.has(folder)" />
          </div>
        </c-list-item>
      </c-list>
    </section>
  </div>
  <c-text v-else-if="filter.trim() !== ''" class="text-muted" variant="body3">No Matches</c-text>
</template>
