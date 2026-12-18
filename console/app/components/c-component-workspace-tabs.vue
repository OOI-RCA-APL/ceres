<script lang="ts" setup>
import type { DropdownMenuItem } from '@nuxt/ui'
import { useResizeObserver } from '@vueuse/core'
import { nextTick, watch } from 'vue'

import { useAccess } from '@/api/access'
import { engineRoot } from '@/api/address'
import { useAuth } from '@/api/auth'
import strip from '@/assets/css/tab-strip.module.css'
import { useDashboards } from '@/dashboards'
import { useDialogs } from '@/dialogs'
import { isWorkspaceFile, useFileDrop } from '@/filedrop'
import icons from '@/icons'
import { useModifiers } from '@/modifiers'
import { moved, usePointerReorder } from '@/reorder'
import { isStructurallyEqual, keepFocusWhile } from '@/utilities'
import {
  comparableWorkspaceData,
  isWorkspaceWritable,
  useWorkspaces,
  type Workspace,
  type WorkspaceEdit,
  type WorkspaceHeaderActions,
  type WorkspaceHeaderState,
} from '@/workspace'
import { useWorkspaceShortcuts } from '@/workspace-shortcuts'

const {
  workspaces,
  active,
  canManage,
  canCreate,
  openable = [],
  showPlacement = false,
  bound = false,
  managed = false,
  activeActions,
  activeState,
} = defineProps<{
  workspaces: Workspace[]
  active: string | null
  /** Workspaces placed here that the strip is not currently showing, offered by the add button. */
  openable?: Workspace[]
  /** Whether this strip mixes placements, which makes naming them on each tab useful. */
  showPlacement?: boolean
  /** Whether the caller may manage the component, which a shared workspace here follows. */
  canManage: boolean
  /** Whether the caller may add a workspace here, which needs only view since it lands private. */
  canCreate: boolean

  /** Whether this strip belongs to one component.

  "Open all" is only offered on a bound strip since the Workspaces page draws from every workspace
  the caller can see and opening all of those is never intended.
  */
  bound?: boolean

  /** Whether the add menu offers "Manage Workspaces". */
  managed?: boolean

  activeActions?: WorkspaceHeaderActions
  activeState?: WorkspaceHeaderState
}>()

const emit = defineEmits<{
  select: [id: string]
  close: [id: string]
  closeOthers: [id: string]
  closeAll: []
  open: [id: string]
  openAll: []
  /** A copy to put on the strip directly after the workspace it was copied from. */
  openBeside: [afterId: string, id: string]
  /** Workspaces to copy a link to, which the page builds from its own placement. */
  share: [ids: string[]]
  create: []
  import: [files: File[]]
  manage: []
  reorder: [workspaces: Workspace[]]
}>()

const auth = useAuth()
const access = useAccess()
const dashboards = useDashboards()
const dialogs = useDialogs()
const workspaceStore = useWorkspaces()
const shortcuts = useWorkspaceShortcuts()

// The menu says whether each workspace is already a personal dashboard.
void dashboards.load()

// Dropping an exported workspace file onto the strip adds it to this component, the same as
// dropping a file onto a browser's tab bar opens it there.
const fileDrop = useFileDrop((files) => emit('import', files), isWorkspaceFile)

function isWritable(workspace: Workspace): boolean {
  return isWorkspaceWritable(workspace, auth.user?.id, canManage)
}

// Tabs reorder by pointer rather than by the HTML5 drag API so they behave the way browser tabs
// do. The same behavior drives the Workspaces page's workspace list, which is why it lives in a
// shared composable rather than here.
let rootElement = $ref<HTMLElement | null>(null)
let scrollerElement = $ref<HTMLElement | null>(null)

const reorder = usePointerReorder({
  axis: 'horizontal',
  elements: () => [...(scrollerElement?.querySelectorAll<HTMLElement>('[data-tab]') ?? [])],
  onReorder: (from, to) => emit('reorder', moved([...workspaces], from, to)),
  // The strip scrolls once it outgrows its room so a tab held near either end carries the strip
  // along and can be taken past what is showing.
  scroller: () => scrollerElement,
})

// Whether the tabs have outgrown the strip and started scrolling. It decides where the picker
// sits since a strip with room can keep the button beside its last tab while a scrolling one has
// no such place to put it.
let overflowing = $ref(false)

function measureOverflow() {
  overflowing =
    scrollerElement != null && scrollerElement.scrollWidth > scrollerElement.clientWidth + 1
}

useResizeObserver($$(rootElement), measureOverflow)

watch(
  () => workspaces.map((workspace) => workspace.id),
  async () => {
    await nextTick()
    measureOverflow()
  },
  { immediate: true },
)

// The add button offers what is already here before making something new, the way a browser's new
// tab button opens a page of somewhere to go. Holding shift skips the picker, for anyone who knows
// they want a new one.
let picking = $ref(false)

const { shift: shiftHeld } = useModifiers()

// The button's icon says which of the two it is about to do, a chevron for the picker and a plus
// once shift turns it into creating. The picker opens either way so creating is always reached
// the same way.
const opensPicker = $computed(() => !shiftHeld.value)

// Intercepted ahead of the popover's own trigger so shift can bypass the picker entirely.
function onAddClick(event: MouseEvent) {
  if (event.shiftKey) {
    event.stopPropagation()
    picking = false
    emit('create')
  }
}

function onTabClick(workspace: Workspace, event: MouseEvent) {
  if (reorder.consumeClick()) {
    return
  }

  // Shift renames the tab rather than turning to it. The press makes the rename a real edit, so
  // it outlasts shift being released.
  if (event.shiftKey) {
    openRename(workspace)
    return
  }

  emit('select', workspace.id)
}

/** Which tab is showing its name as a field, whether offered or being typed into.

Holding shift over a tab turns its name into a field in place so renaming is discoverable.
Clicking into it makes it a real edit that survives shift being released.
*/
let hoveredId = $ref<string | null>(null)

// Reported by the label rather than by the tab so the offer belongs to the text being renamed.
// Leaving only clears what it was set to since the pointer can reach the next name before the one
// it left says it has been left.
function setNameHovered(workspace: Workspace, hovered: boolean) {
  if (hovered) {
    hoveredId = workspace.id
  } else if (hoveredId === workspace.id) {
    hoveredId = null
  }
}

function isNaming(workspace: Workspace): boolean {
  if (editingId === workspace.id) {
    return true
  }

  return shiftHeld.value && hoveredId === workspace.id && isWritable(workspace)
}

// Shift with an arrow key arranges the strip from the keyboard, the same as dragging a tab does
// with the pointer.
async function onTabKeydown(event: KeyboardEvent, index: number) {
  if (!event.shiftKey) {
    return
  }

  const step = event.key === 'ArrowLeft' ? -1 : event.key === 'ArrowRight' ? 1 : 0
  const to = index + step
  if (step === 0 || to < 0 || to >= workspaces.length) {
    return
  }

  event.preventDefault()
  event.stopPropagation()
  emit('reorder', moved([...workspaces], index, to))

  // The tab travels with the key so focus goes with it rather than staying on whatever has
  // taken its place.
  await nextTick()
  scrollerElement?.querySelectorAll<HTMLElement>('[data-tab]')[to]?.focus()
}

// The active tab's working-copy state comes live from its own loaded workspace context, since
// that is authoritative. For every other tab, unsaved changes are detected by comparing each
// workspace's stored edit for the current user against its shared data, fetched once up front
// rather than by loading a full workspace context per tab.
let edits = $ref<Record<string, WorkspaceEdit>>({})

watch(
  () => [active, ...workspaces.map((workspace) => workspace.id)],
  async () => {
    const ids = workspaces.map((workspace) => workspace.id)
    if (ids.length === 0) {
      edits = {}
      return
    }

    const fetched = await workspaceStore.getEdits(ids)
    edits = Object.fromEntries(fetched.map((edit) => [edit.workspace_id, edit]))
  },
  { immediate: true },
)

// Computed as one map so the deep compares re-run when the edits or workspaces change, not on
// every hover or drag re-render of the strip.
const workingCopyIds = $computed(() => {
  const ids = new Set<string>()
  for (const workspace of workspaces) {
    const edit = edits[workspace.id]
    if (
      edit != null &&
      !isStructurallyEqual(
        comparableWorkspaceData(edit.data),
        comparableWorkspaceData(workspace.data),
      )
    ) {
      ids.add(workspace.id)
    }
  }

  return ids
})

function hasWorkingCopy(workspace: Workspace): boolean {
  if (workspace.id === active && activeState != null) {
    return activeState.edited
  }

  return workingCopyIds.has(workspace.id)
}

// Which tab is having its name edited in place, if any.
let editingId = $ref<string | null>(null)

const menuContent = keepFocusWhile(() => editingId != null)

// Renaming a workspace changes it for everybody who can see it so it takes the same write access
// deleting does rather than being offered to anyone who can merely look at it.
function openRename(workspace: Workspace) {
  if (!isWritable(workspace)) {
    return
  }

  editingId = workspace.id
}

// The active tab renames through the live workspace context so the same handler that persists the
// standalone header's rename keeps doing so here. Any other tab has no context loaded so it goes
// to the store directly.
async function rename(workspace: Workspace, value: string) {
  if (workspace.id === active && activeActions != null) {
    activeActions.rename(value)
    return
  }

  await workspaceStore.rename(workspace.id, value)
}

function openSettingsById(workspace: Workspace) {
  dialogs.workspaceSettings(workspace.id).onOk(() => workspaceStore.refresh())
}

function duplicateById(workspace: Workspace) {
  dialogs.duplicateWorkspace(workspace.id).onOk((created) => {
    emit('openBeside', workspace.id, created.id)
  })
}

function promptDeleteById(workspace: Workspace) {
  dialogs
    .delete({
      title: 'Delete Workspace',
      message: `Are you sure you'd like to delete workspace "${workspace.name}"?`,
      note:
        'This action cannot be undone. You and any users with access to this workspace will ' +
        'never see it again. To remove it from your own tabs without deleting it, close the ' +
        'tab instead.',
    })
    .onOk(async () => {
      await workspaceStore.delete(workspace.id)
    })
}

type MenuItem = DropdownMenuItem

/** Making `workspace` a dashboard for everyone, for engine managers, or for the user alone. A
global dashboard already shows for the user, so it offers no personal entry. */
function dashboardItems(workspace: Workspace): MenuItem[] {
  const items: MenuItem[] = []
  const isShared = workspace.owner_id == null
  if (isShared && access.canManage(engineRoot)) {
    items.push({
      label: workspace.global_dashboard
        ? 'Remove From Global Dashboards'
        : 'Set As Global Dashboard',
      icon: icons.globalDashboard,
      onSelect: () => void setGlobalDashboard(workspace, !workspace.global_dashboard),
    })
  }

  if (!workspace.global_dashboard) {
    const isPersonal = dashboards.isPersonal(workspace.id)
    items.push({
      label: isPersonal ? 'Remove From Personal Dashboards' : 'Set As Personal Dashboard',
      icon: icons.personalDashboard,
      onSelect: () =>
        void (isPersonal
          ? dashboards.removePersonal(workspace.id)
          : dashboards.setPersonal(workspace.id)),
    })
  }

  return items
}

async function setGlobalDashboard(workspace: Workspace, isGlobal: boolean) {
  await workspaceStore.update(workspace.id, { global_dashboard: isGlobal })
  await workspaceStore.refresh()
}

/** The tab's menu, one definition serving the dots dropdown and the right-click context menu. */
function menuItems(workspace: Workspace): MenuItem[][] {
  const isActive = workspace.id === active && activeActions != null && activeState != null
  const closing: MenuItem[] = [
    { label: 'Close', icon: icons.close, onSelect: () => emit('close', workspace.id) },
    {
      label: 'Close Other Tabs',
      icon: icons.closeOthers,
      disabled: workspaces.length < 2,
      onSelect: () => emit('closeOthers', workspace.id),
    },
    { label: 'Close All', icon: icons.closeAll, onSelect: () => emit('closeAll') },
  ]

  const editing: MenuItem[] = []
  if (isWritable(workspace)) {
    editing.push({ label: 'Rename', icon: icons.rename, onSelect: () => openRename(workspace) })
  }
  editing.push({
    label: 'Settings',
    icon: icons.settings,
    onSelect: () =>
      isActive && activeActions != null
        ? activeActions.openSettings()
        : openSettingsById(workspace),
  })

  const sharing: MenuItem[] = [
    { label: 'Copy Link', icon: icons.share, onSelect: () => emit('share', [workspace.id]) },
    shortcuts.isPinned(workspace.id)
      ? {
          label: 'Unpin From Drawer',
          icon: icons.unpin,
          onSelect: () => void shortcuts.unpin(workspace.id),
        }
      : {
          label: 'Pin To Drawer',
          icon: icons.pin,
          onSelect: () => void shortcuts.pin(workspace.id),
        },
    {
      label: 'Duplicate',
      icon: icons.duplicate,
      onSelect: () =>
        isActive && activeActions != null ? activeActions.duplicate() : duplicateById(workspace),
    },
  ]
  if (isActive && activeActions != null) {
    sharing.push({
      label: 'Export',
      icon: icons.export,
      onSelect: () => activeActions.exportFile(),
    })
  }

  const groups = [closing, editing, sharing, dashboardItems(workspace)]

  const mayDelete = isActive ? activeState?.canManage === true : isWritable(workspace)
  if (mayDelete) {
    groups.push([
      {
        label: 'Delete',
        icon: icons.delete,
        onSelect: () =>
          isActive && activeActions != null
            ? activeActions.promptDelete()
            : promptDeleteById(workspace),
      },
    ])
  }

  if (isActive && activeState?.edited === true && activeState.isViewingOriginal) {
    groups.push([
      {
        label: 'Revert to Original Version',
        icon: icons.revertToOriginal,
        color: 'warning',
        onSelect: () => activeActions?.promptRevert(),
      },
      {
        label: 'Stop Viewing Original',
        icon: icons.close,
        onSelect: () => activeActions?.stopViewingOriginal(),
      },
    ])
  }

  return groups
}
</script>

<!-- The strip takes the full height of the header row it sits in and its tabs stretch to fill it,
so the selected tab's fill runs from the top of the header into the separator beneath it, the way
a tab is expected to meet the surface it belongs to. The picker floats over the trailing edge
rather than reserving space beside the tabs so it stays in the same place however long the strip
grows and the tabs pass beneath it. -->
<template>
  <div
    ref="rootElement"
    class="relative flex min-w-0 flex-1 flex-nowrap items-stretch self-stretch overflow-hidden pt-1"
    :class="[
      // Inset rather than a border, so the strip does not shift by a pixel as a file crosses it.
      fileDrop.active.value && 'rounded shadow-[inset_0_0_0_2px_var(--ui-primary)]',
    ]"
    data-workspace-drop="tabs"
    v-bind="canCreate ? fileDrop.handlers : {}"
  >
    <div
      ref="scrollerElement"
      class="flex min-w-0 flex-nowrap items-stretch pl-2"
      :class="strip.scroller"
    >
      <c-context-menu
        v-for="(workspace, index) in workspaces"
        :key="workspace.id"
        :content="menuContent"
        :items="menuItems(workspace)"
      >
        <div
          :aria-selected="workspace.id === active"
          :class="[
            strip.tab,
            workspace.id === active && strip.activeTab,
            reorder.isSwapping && strip.swapping,
            reorder.isDragging && strip.arranging,
            reorder.isHeld(index) && strip.held,
            reorder.isGrabbed(index) && strip.grabbed,
          ]"
          data-tab
          role="tab"
          :style="reorder.styleFor(index)"
          tabindex="0"
          v-on="reorder.handlers(index)"
          @click="onTabClick(workspace, $event)"
          @dblclick.stop="openRename(workspace)"
          @keydown="onTabKeydown($event, index)"
        >
          <!-- Room ahead of the icon for the edited mark, which is drawn over this padding. -->
          <div class="relative flex h-full flex-nowrap items-center pl-[22px]" :class="strip.name">
            <!-- The mark hangs off this box rather than the tab, so it follows the name wherever
            the name sits. -->
            <span class="relative flex min-w-0 items-center">
              <c-workspace-tab-label
                :claim="editingId === workspace.id"
                :editing="isNaming(workspace)"
                :show-placement="showPlacement"
                :workspace="workspace"
                @hover-name="(value: boolean) => setNameHovered(workspace, value)"
                @rename="(value: string) => rename(workspace, value)"
                @update:editing="(value: boolean) => (editingId = value ? workspace.id : null)"
              />
              <c-tooltip
                v-if="hasWorkingCopy(workspace)"
                :delay-duration="0"
                text="This workspace has unsaved changes."
              >
                <span :class="strip.edited" />
              </c-tooltip>
            </span>
            <c-dropdown-menu :content="menuContent" :items="menuItems(workspace)">
              <button
                class="rounded-full"
                :class="[strip.menu, workspace.id === active && strip.menuShown]"
                type="button"
                @click.stop
                @mousedown.stop
                @pointerdown.stop
                @touchstart.stop
              >
                <c-icon :name="icons.more" size="13" />
              </button>
            </c-dropdown-menu>
            <c-tooltip :delay-duration="500" text="Close Workspace">
              <button
                :class="[strip.close, workspace.id === active && strip.closeShown]"
                type="button"
                @click.stop="emit('close', workspace.id)"
                @mousedown.stop
                @pointerdown.stop
                @touchstart.stop
              >
                <c-icon :name="icons.close" size="13" />
              </button>
            </c-tooltip>
          </div>
        </div>
      </c-context-menu>
    </div>
    <!-- The picker sits beside the last tab while there is room for it there, takes the middle of
    an empty strip rather than hugging an edge with nothing next to it, and pins to the trailing
    edge once the tabs have outgrown the strip and begun to scroll under it. -->
    <c-popover
      v-if="canCreate"
      v-model:open="picking"
      :content="{ side: 'bottom', align: 'center', sideOffset: 4 }"
    >
      <c-tooltip :disabled="opensPicker" text="Create Workspace">
        <button
          class="z-[2] flex w-[34px] flex-none items-center justify-center bg-shell text-muted hover:text-default"
          :class="[
            workspaces.length === 0 && 'mx-auto',
            workspaces.length > 0 && overflowing
              ? 'absolute inset-y-0 right-0'
              : 'ml-1 self-stretch',
          ]"
          type="button"
          @click.capture="onAddClick"
        >
          <!-- The chevron speaks for itself so only the plus that shift turns it into is named. -->
          <c-icon :name="opensPicker ? icons.chevronDown : icons.add" size="18" />
        </button>
      </c-tooltip>
      <template #content>
        <div class="min-w-[280px]">
          <c-workspace-chooser
            create-label="Create Workspace"
            empty="All of them are already open."
            :items="openable"
            @create="
              () => {
                picking = false
                emit('create')
              }
            "
            @select="
              (workspace: Workspace) => {
                picking = false
                emit('open', workspace.id)
              }
            "
          />
          <!-- Both stay on the menu whatever the strip holds so each is where it was last time
          rather than appearing and vanishing as the strip fills and empties, and each is simply
          spent once there is nothing left for it to do. Opening all is offered only on a strip
          with a placement behind it, where what it opens is bounded by what is on this component.
          Closing has no such bound to worry about. -->
          <c-separator />
          <div class="py-1">
            <button
              v-if="bound"
              class="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-50"
              :disabled="openable.length === 0"
              type="button"
              @click="((picking = false), emit('openAll'))"
            >
              <c-icon :name="icons.tabAdd" size="18" />
              <c-text variant="body2">
                Open All<template v-if="openable.length > 0"> ({{ openable.length }})</template>
              </c-text>
            </button>
            <button
              class="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-50"
              :disabled="workspaces.length === 0"
              type="button"
              @click="((picking = false), emit('closeAll'))"
            >
              <c-icon :name="icons.closeAll" size="18" />
              <c-text variant="body2">
                Close All<template v-if="workspaces.length > 0">
                  ({{ workspaces.length }})</template
                >
              </c-text>
            </button>
            <!-- The whole strip rather than one tab so a link hands over the set of workspaces
            being looked at together and opens all of them where it lands. -->
            <button
              class="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover disabled:opacity-50"
              :disabled="workspaces.length === 0"
              type="button"
              @click="
                ((picking = false),
                emit(
                  'share',
                  workspaces.map((workspace) => workspace.id),
                ))
              "
            >
              <c-icon :name="icons.share" size="18" />
              <c-text variant="body2">
                Copy Link{{ workspaces.length === 1 ? '' : 's' }}
                <template v-if="workspaces.length > 0">({{ workspaces.length }})</template>
              </c-text>
            </button>
            <button
              v-if="managed"
              class="flex w-full items-center gap-2 px-3 py-1.5 text-left hover:bg-hover"
              type="button"
              @click="((picking = false), emit('manage'))"
            >
              <c-icon :name="icons.settings" size="18" />
              <c-text variant="body2">Manage Workspaces</c-text>
            </button>
          </div>
        </div>
      </template>
    </c-popover>
  </div>
</template>
