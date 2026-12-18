<script lang="ts" setup>
import { useElementSize } from '@vueuse/core'
import { useSlots, watch } from 'vue'

import { useAuth } from '@/api/auth'
import CWorkspace from '@/components/c-workspace.vue'
import icons from '@/icons'
import { useNavigation } from '@/navigation'
import { useScrollMemory } from '@/scroll'
import { useLastWorkspace, useRequestedWorkspaces, useTabs } from '@/tabs'
import type { Workspace } from '@/workspace'
import { useWorkspaceShortcuts } from '@/workspace-shortcuts'

const {
  placement,
  workspaces,
  openable,
  adoptable,
  canCreate = false,
  canManage = false,
  bound = false,
  showPlacement = false,
  managed = false,
  refresh = null,
  addressed = false,
} = defineProps<{
  /** The address the tabs are kept under, and the scroll memory's key. */
  placement: string

  /** The workspaces on the tab row, resolved by the hosting page. */
  workspaces: Workspace[]

  /** Workspaces not on the tab row that the add button offers. */
  openable: Workspace[]

  /** The workspaces an address request may open. Empty means the page's list has not landed
  yet, and a request waits rather than writing a tab that resolves to nothing. */
  adoptable: Workspace[]

  canCreate?: boolean
  canManage?: boolean

  /** Forwarded to the tabs, which draw a bound tab row differently. */
  bound?: boolean

  /** Whether each tab names where its workspace came from, for a tab row spanning several
  placements. */
  showPlacement?: boolean

  /** Whether the add menu offers "Manage Workspaces". */
  managed?: boolean

  /** Refetches the page's placed workspaces, awaited before a copy joins the tabs so they can
  resolve it. Pages whose lists follow the store need none. */
  refresh?: (() => Promise<void>) | null

  /** Whether the page's address names the showing workspace through `active`. An address with
  none shows the empty state, so the host never falls back to the workspace it last showed. */
  addressed?: boolean
}>()

const emit = defineEmits<{
  create: []
  import: [files: File[]]
  share: [ids: string[]]
  manage: []
}>()

/** Whether the inspector shows beside the open workspace. */
let inspectorOpen = $(defineModel<boolean>('inspectorOpen', { default: false }))

/** The inspector's width in pixels. */
let inspectorSize = $(defineModel<number>('inspectorSize', { default: 380 }))

const slots = useSlots()
const navigation = useNavigation()
const tabs = useTabs()
const auth = useAuth()
const shortcuts = useWorkspaceShortcuts()

/** The narrowest the canvas gets beside the inspector. Narrower than this the inspector opens
as a sheet over the canvas instead, which keeps the canvas mounted and scrolled where it was. */
const canvasMinimum = 560

// The host fills what the application bar and the footer leave of the screen so the canvas and the
// inspector each own their scroll, and neither moves when the other is scrolled.
const height = `calc(
  var(--console-viewport-height) - var(--spacing-row) - var(--console-footer-height)
)`

const lastWorkspace = useLastWorkspace(() => placement)

/** The workspace showing. A page whose address names it binds this, and the host keeps it
otherwise. Either way the address's `workspace` request is cleared once given so a stale address
never contradicts the tabs. */
let activeWorkspaceId = $(defineModel<string | null>('active', { default: null }))

// What the address is currently asking for, which the fallback below waits for rather than
// choosing a workspace that is about to be replaced.
const requested = useRequestedWorkspaces(navigation.router)
const requestedIds = $computed(() => requested.workspace)

let rootElement = $ref<HTMLElement | null>(null)
let canvasElement = $ref<HTMLElement | null>(null)

const { width } = useElementSize($$(rootElement))

const hasInspector = $computed(() => slots.inspector != null)

// With nothing open the details are the page, so they take the whole width.
const inspectorFills = $computed(() => hasInspector && activeWorkspaceId == null)

const inspectorFits = $computed(() => width.value >= inspectorSize + canvasMinimum)
const inspectorBeside = $computed(
  () => hasInspector && inspectorOpen && activeWorkspaceId != null && inspectorFits,
)
const inspectorSheet = $computed(
  () => hasInspector && inspectorOpen && activeWorkspaceId != null && !inspectorFits,
)

// Switching tabs returns to where each workspace was left, the way switching browser tabs does.
useScrollMemory($$(canvasElement), () =>
  activeWorkspaceId == null ? null : `${placement}/${activeWorkspaceId}`,
)

// Whatever is showing is what the page reopens on so it is recorded here rather than at each
// of the places that can choose one.
function showWorkspace(id: string) {
  activeWorkspaceId = id
  lastWorkspace.id = id
}

// Reached for the tabs' active workspace actions and state, and exposed so a page can land
// widgets on the open workspace's live working copy.
let workspaceRef = $ref<InstanceType<typeof CWorkspace> | null>(null)

async function open(id: string) {
  await tabs.open(placement, id)
  showWorkspace(id)
}

// A copy belongs next to its original so the tabs read as the original followed by its copy.
async function openBeside(afterId: string, id: string) {
  await refresh?.()
  await tabs.openBeside(
    placement,
    id,
    afterId,
    workspaces.map((workspace) => workspace.id),
  )
  showWorkspace(id)
}

/** Give the address what it asked for, then take the request back out of it.

Workspaces named there join the tabs if they were not already there so a link behaves the same
as opening them from the tabs themselves, and the first of them is what ends up showing. Only
what `adoptable` carries can join, and nothing is done until that list has landed since a link
can arrive before it does.
*/
async function adoptRequested() {
  if (requestedIds.length === 0) {
    return
  }

  const known = new Set(adoptable.map((workspace) => workspace.id))
  const opening = requestedIds.filter((id) => known.has(id))
  if (opening.length === 0 && adoptable.length === 0) {
    return
  }

  // Only this host's own request is taken back out, leaving whatever else the bar carries.
  requested.workspace = []
  if (opening.length === 0) {
    return
  }

  await tabs.openMany(placement, opening)
  showWorkspace(opening[0] as string)
}

// Closing moves to whichever tab takes the closed one's place, or to nothing when it was the
// last one. The workspace itself is untouched, which separates closing from deleting.
async function close(id: string) {
  const remaining = workspaces.filter((workspace) => workspace.id !== id)
  await tabs.close(placement, id)

  if (activeWorkspaceId !== id) {
    return
  }

  activeWorkspaceId = remaining[0]?.id ?? null
  lastWorkspace.id = activeWorkspaceId
}

// Closing the rest leaves the kept one showing, whether or not it was the one being looked at.
async function closeOthers(id: string) {
  const others = workspaces.filter((workspace) => workspace.id !== id)
  await tabs.closeMany(
    placement,
    others.map((workspace) => workspace.id),
  )
  showWorkspace(id)
}

async function closeAll() {
  await tabs.closeMany(
    placement,
    workspaces.map((workspace) => workspace.id),
  )
  activeWorkspaceId = null
  lastWorkspace.id = null
}

// Opening the rest keeps whatever was already showing since opening tabs is not a request to
// look somewhere else. With nothing showing it lands on the first of them.
async function openAll() {
  const opening = openable.map((workspace) => workspace.id)
  await tabs.openMany(placement, opening)

  if (activeWorkspaceId == null && opening.length > 0) {
    showWorkspace(opening[0] as string)
  }
}

// Dragging positions this user's own tabs. A shared standard order is edited under "Manage
// Workspaces" so one user arranging their tabs does not rearrange everyone else's.
async function reorder(ordered: Workspace[]) {
  await tabs.reorder(
    placement,
    ordered.map((workspace) => workspace.id),
  )
}

// Watched rather than read once because the page stays mounted while an action elsewhere sends
// a workspace here, which arrives as a change of address rather than as a fresh visit.
watch(
  () => [requestedIds, adoptable] as const,
  () => {
    void adoptRequested()
  },
  { immediate: true },
)

// Each workspace shown joins the drawer's recent ones, so returning to it is one click from any
// page.
watch(
  () => activeWorkspaceId,
  (id) => {
    if (id != null && auth.user != null) {
      void shortcuts.touch(id)
    }
  },
  { immediate: true },
)

// With nothing showing, the page opens on whichever workspace it last showed, falling back to
// the first tab when that one is gone. An empty tab row has nothing to open on, and a request
// still pending is about to name one itself. The remembered workspace may only appear once the
// adoptable list has landed, so an empty one is waited for rather than guessed past.
watch(
  () => [activeWorkspaceId, workspaces, requestedIds] as const,
  ([active, listed, pending]) => {
    if (addressed || active != null || listed.length === 0 || pending.length > 0) {
      return
    }

    if (adoptable.length === 0) {
      return
    }

    const remembered = listed.find((workspace) => workspace.id === lastWorkspace.id)
    showWorkspace((remembered ?? (listed[0] as Workspace)).id)
  },
  { immediate: true },
)

// An address naming a workspace off the tab row opens it as a tab, the way a pasted link opens
// one. One that names nothing the user can see shows the empty state once the list has landed.
watch(
  () => [activeWorkspaceId, adoptable] as const,
  ([active, known]) => {
    if (!addressed || active == null || known.length === 0) {
      return
    }

    if (workspaces.some((workspace) => workspace.id === active)) {
      lastWorkspace.id = active
      return
    }

    if (!known.some((workspace) => workspace.id === active)) {
      activeWorkspaceId = null
      return
    }

    void open(active)
  },
  { immediate: true },
)

defineExpose({
  /** The open workspace's component, through which a page lands widgets on its live working
  copy. */
  workspace: $$(workspaceRef),
  activeWorkspaceId: $$(activeWorkspaceId),
  showWorkspace,
  openBeside,
  close,
})
</script>

<template>
  <div ref="rootElement" class="relative flex min-h-0" :style="{ height }">
    <div class="flex min-w-0 flex-1 flex-col">
      <div v-if="workspaces.length > 0 || canCreate" class="flex-none bg-shell">
        <div class="flex h-8 flex-nowrap items-center">
          <c-component-workspace-tabs
            :active="activeWorkspaceId"
            :active-actions="workspaceRef?.headerActions"
            :active-state="workspaceRef?.headerState"
            :bound="bound"
            :can-create="canCreate"
            :can-manage="canManage"
            :managed="managed"
            :openable="openable"
            :show-placement="showPlacement"
            :workspaces="workspaces"
            @close="close"
            @close-all="closeAll"
            @close-others="closeOthers"
            @create="emit('create')"
            @import="(files: File[]) => emit('import', files)"
            @manage="emit('manage')"
            @open="open"
            @open-all="openAll"
            @open-beside="openBeside"
            @reorder="reorder"
            @select="showWorkspace"
            @share="(ids: string[]) => emit('share', ids)"
          />
          <c-button
            v-if="hasInspector && activeWorkspaceId != null"
            :aria-pressed="inspectorOpen"
            class="mr-2 flex-none"
            :color="inspectorOpen ? 'primary' : 'neutral'"
            :icon="icons.details"
            label="Details"
            size="xs"
            :variant="inspectorOpen ? 'soft' : 'ghost'"
            @click="inspectorOpen = !inspectorOpen"
          />
        </div>
        <c-separator />
      </div>

      <!-- The canvas owns its scroll. Deliberately not keyed on the workspace ID, since the
      workspace context follows its ID and switching tabs updates this in place. -->
      <div
        v-if="activeWorkspaceId != null"
        ref="canvasElement"
        class="min-h-0 flex-1 overflow-y-auto"
        data-workspace-canvas
      >
        <c-workspace :id="activeWorkspaceId" ref="workspaceRef" @duplicated="openBeside" />
      </div>
      <div v-else class="min-h-0 flex-1 overflow-y-auto">
        <!-- A page may fill the empty canvas with something of its own, such as its full list of
        workspaces. -->
        <slot name="empty">
          <div class="flex items-center gap-2 px-4 pt-3">
            <c-text variant="description">No workspace is open.</c-text>
            <c-button
              v-if="canCreate"
              :icon="icons.add"
              label="Create Workspace"
              size="xs"
              variant="soft"
              @click="emit('create')"
            />
            <c-dropdown-menu
              v-if="openable.length > 0"
              :items="
                openable.map((workspace) => ({
                  label: workspace.name,
                  onSelect: () => void open(workspace.id),
                }))
              "
            >
              <c-button
                color="neutral"
                :icon="icons.tabAdd"
                label="Open Workspace"
                size="xs"
                :trailing-icon="icons.chevronDown"
                variant="soft"
              />
            </c-dropdown-menu>
          </div>
        </slot>
        <slot v-if="inspectorFills" name="inspector" />
      </div>
    </div>

    <!-- Beside the canvas so a source in the details can be dragged straight onto it. Never a
    drop target itself, so a drag passing over it offers no placement on the workspace. -->
    <aside
      v-if="inspectorBeside"
      aria-label="Details"
      class="relative flex flex-none flex-col border-l border-default"
      data-no-drop
      :style="{ width: `${inspectorSize}px` }"
    >
      <c-resize-handle
        v-model="inspectorSize"
        class="absolute inset-y-0 left-0"
        direction="horizontal"
        label="Details Width"
        leading
        :max="720"
        :min="300"
      />
      <div class="flex h-8 flex-none items-center pl-3 pr-1">
        <c-text class="grow" variant="th">Details</c-text>
        <c-tooltip text="Hide Details">
          <c-button
            aria-label="Hide Details"
            color="neutral"
            :icon="icons.close"
            size="xs"
            variant="ghost"
            @click="inspectorOpen = false"
          />
        </c-tooltip>
      </div>
      <c-separator />
      <div class="min-h-0 flex-1 overflow-y-auto">
        <slot name="inspector" />
      </div>
    </aside>

    <!-- Too narrow for both, the details cover the canvas, which stays mounted underneath. -->
    <aside
      v-if="inspectorSheet"
      aria-label="Details"
      class="absolute inset-0 z-[6] flex flex-col bg-default"
      data-no-drop
    >
      <div class="flex h-8 flex-none items-center pl-3 pr-1">
        <c-text class="grow" variant="th">Details</c-text>
        <c-button
          color="neutral"
          :icon="icons.close"
          label="Close"
          size="xs"
          variant="ghost"
          @click="inspectorOpen = false"
        />
      </div>
      <c-separator />
      <div class="min-h-0 flex-1 overflow-y-auto">
        <slot name="inspector" />
      </div>
    </aside>
  </div>
</template>
