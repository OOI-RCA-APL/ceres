<script lang="ts" setup>
import type { DropdownMenuItem } from '@nuxt/ui'
import { onMounted, useTemplateRef, watch } from 'vue'

import type { TableChartView } from '@/components/c-table-chart-slide.vue'
import {
  type DataView,
  dataViewNames,
  dataViewRefusal,
  dataViews,
  isDataViewWidget,
  shownAs,
} from '@/data-views'
import icons from '@/icons'
import { useNavigation } from '@/navigation'
import { useNotify } from '@/notify'
import { usePreferences } from '@/preferences'
import { keepFocusWhile } from '@/utilities'
import { isOnWidgetFrame } from '@/widget-drop'
import { provideWidgetMenu } from '@/widget-menu'
import type { WidgetStatus } from '@/widget-status'
import {
  createWidget,
  fitsContent,
  getWidgetInfo,
  pagesWidgetConversionItems,
  useWorkspace,
  type Widget,
  type WidgetRow,
  widgetTargetSelector,
  widgetTargetSignature,
} from '@/workspace'

const { widget, container, row, column, layoutId } = defineProps<{
  widget: Widget
  container: WidgetRow
  row: number
  column: number

  /** The layout this widget sits in, which its row and column are counted against. */
  layoutId: string
}>()

const navigation = useNavigation()
const notify = useNotify()
const workspace = useWorkspace()
const preferences = usePreferences()

let isEditingName = $ref(false)

// Hovering the name turns it into a field there and then, and clicking into it is what makes the
// offer a real edit. The rest of the header stays the widget's drag handle.
let isNameHovered = $ref(false)
const isNameOffered = $computed(() => isEditingName || isNameHovered)

// A menu closing hands focus back to whatever opened it, which would take the caret straight out
// of the field the menu's own rename just opened.
const menuContent = keepFocusWhile(() => isEditingName)

const info = $computed(() => getWidgetInfo(widget.type))

/** The view a chart or a table shows here for now, switched from its header. It changes nothing
stored, and unset shows the stored kind. */
let previewView = $ref<TableChartView | null>(null)
watch(
  () => widget.type,
  () => (previewView = null),
)

const isPreviewable = $computed(
  () => (widget.type === 'chart' || widget.type === 'table') && !widget.restricted,
)

const shownView = $computed<TableChartView>({
  get: () => previewView ?? (widget.type === 'table' ? 'table' : 'chart'),
  set: (view) => (previewView = view === widget.type ? null : view),
})

/** The widget as the header's switch shows it, a copy no edit reaches. */
const previewed = $computed(() =>
  previewView == null || !isDataViewWidget(widget) ? null : shownAs(widget, previewView),
)

/** The kind drawn, the switched-to one while the header shows another. */
const shownInfo = $computed(() => (previewed == null ? info : getWidgetInfo(previewed.type)))

const viewRefusals = $computed(() =>
  isDataViewWidget(widget) ? { chart: dataViewRefusal(widget, 'chart') } : {},
)

const dataViewIcons: Record<DataView, string> = {
  chart: icons.chart,
  table: icons.table,
  meter: icons.meter,
}

/** Show the widget as `view` from now on, one step to undo. */
function showAs(view: DataView) {
  if (!isDataViewWidget(widget)) {
    return
  }

  const refusal = dataViewRefusal(widget, view)
  if (refusal != null) {
    notify.error(refusal)
    return
  }

  workspace.replaceWidget(widget.id, shownAs(widget, view))
}

/** How the card takes its height. A fixed row gives it the row's. A row sized to its contents
takes its height from a widget that fits them, and holds one that does not, such as a chart, at
its opening height, drawn out of flow so the chart still has a definite box to fill. */
const sizing = $computed<'row' | 'content' | 'floor'>(() => {
  if (container.height !== 'auto') {
    return 'row'
  }

  return fitsContent(widget) ? 'content' : 'floor'
})
/** Whether the widget is drawn as its content alone. A restricted one keeps its card, since the
card's menu is the way back to an editable widget. */
const isBare = $computed(() => info.options.bare && !widget.restricted)

/** Take hold of a bare widget from a press on its content, which drags it once the pointer
travels and stays the content's own press otherwise. A held modifier picks it out instead, as a
press on a header does. */
function onContentPress(event: MouseEvent) {
  if (event.button !== 0) {
    return
  }

  // Shift asks a button for its rename, so only the other modifiers pick a bare widget out.
  if (event.shiftKey) {
    return
  }

  if (event.metaKey || event.ctrlKey) {
    pickOut(event)
    return
  }

  const widgets = workspace.isSelected(widget.id) ? [...workspace.selectedWidgets] : [widget]
  workspace.drag = { widget, widgets, layout: layoutId, quiet: true }
}

const settingsComponent = $computed(() => {
  if ('settingsComponent' in info) {
    return info.settingsComponent
  }

  return null
})

let isShowingSettingsDialog = $ref(false)

// Settings open on everything picked out with this widget when all of it is this kind, so one
// dialog edits them together. A mix of kinds shares no settings dialog.
const settingsTargets = $computed((): Widget[] | null => {
  const targets = menuTargets.map((id) => workspace.getWidget(id)).filter((found) => found != null)
  return targets.every((target) => target.type === widget.type) ? targets : null
})
/** A short note the widget sends up for the header, such as the video's transport. */
let status = $ref<WidgetStatus | null>(null)
let isShowingGroupDialog = $ref(false)

// Bumped through the workspace so a reload asked of a selection reaches every widget in it.
const reloads = $computed(() => workspace.reloadStamp(widget.id))

function onReloadRequested() {
  workspace.requestReload(menuTargets)
}

function onSettingsRequested() {
  isShowingSettingsDialog = true
}

// A widget added to be told what to show opens on its settings, once.
onMounted(() => {
  if (settingsComponent != null && workspace.takeSettingsRequest(widget.id)) {
    isShowingSettingsDialog = true
  }
})

/** The widget's pages under each other pages-widget kind, none for a widget without pages.
Offered from the header as well as from a strip itself because it changes the widget rather
than any one of its pages. */
const conversions = $computed(() =>
  pagesWidgetConversionItems(widget, (converted) => workspace.replaceWidget(widget.id, converted)),
)

// The menu acts on everything picked out when this widget is among them, the same way
// dragging does, and on this widget alone otherwise. Actions that only make sense for one
// widget hide behind `actsOnMany` instead.
const menuTargets = $computed(() =>
  workspace.isSelected(widget.id) ? [...workspace.selection] : [widget.id],
)

const actsOnMany = $computed(() => menuTargets.length > 1)

/** Toggle every targeted widget's frame to where this one is headed, so a mixed selection
settles on one state rather than each widget flipping its own. */
function toggleFrames() {
  const value = !widget.frameless
  for (const id of menuTargets) {
    const target = workspace.getWidget(id)
    if (target != null) {
      target.frameless = value
    }
  }
}

// Replace the widget with a fresh one of its kind, which is all a stub is once it no longer
// hides anything.
function onResetRequested() {
  workspace.replaceWidget(widget.id, createWidget(widget.type))
}

const key = $computed(() => {
  if (info.options.reloadOnThemeChange) {
    return String(preferences.isDark) + '/' + String(reloads)
  }

  return String(reloads)
})

// The address of the one component the widget is a view of, resolved through the scope, or null
// when it is a view of none or of the workspace's own component, whose page holds the workspace.
const targetAddress = $computed(() => {
  const raw = widgetTargetSelector(widget)
  if (raw == null) {
    return null
  }

  const text = workspace.resolveAddress(raw)?.toString() ?? null
  return text != null &&
    text.startsWith('@') &&
    !text.includes(':') &&
    text !== workspace.scope?.toString()
    ? text
    : null
})

// A press on the header either picks the widget out or takes hold of it. Held with a modifier it
// only changes what is picked out since a selection is built up one press at a time. Otherwise it
// takes hold of everything picked out, which is just this widget unless it was already among them.
function onPress(event: MouseEvent | TouchEvent) {
  if (pickOut(event)) {
    workspace.drag = { widget, widgets: [...workspace.selectedWidgets], layout: layoutId }
  }
}

/** Pick the widget out for a press, returning whether the press may go on to take hold of it. */
function pickOut(event: MouseEvent | TouchEvent): boolean {
  // Only the primary button arranges anything. A right press is asking the widget a question, and
  // the menu it opens is the answer.
  if ('button' in event && event.button !== 0) {
    return false
  }

  if ('metaKey' in event && (event.metaKey || event.ctrlKey)) {
    workspace.selectWidget(widget.id, 'toggle', layoutId)
    return false
  }
  if ('shiftKey' in event && event.shiftKey) {
    workspace.selectWidget(widget.id, 'extend', layoutId)
    return false
  }

  if (!workspace.isSelected(widget.id) || workspace.selectionLayout !== layoutId) {
    workspace.selectWidget(widget.id, 'replace', layoutId)
  }

  return true
}

// A restricted stub loads with its address fields redacted so the user could not have set
// them knowingly. Once the user repoints the widget to a new target, the stub is stale and its
// lock placeholder should give way to a fresh, editable widget.
const targetSignature = $computed(() => widgetTargetSignature(widget))
watch(
  () => targetSignature,
  () => {
    if (widget.restricted) {
      widget.restricted = false
    }
  },
)

type MenuItem = DropdownMenuItem

/** Open the widget composer beside this widget, at `atColumn` of its row. */
function composeAt(atColumn: number) {
  workspace.compose({ layout: layoutId, row, column: atColumn })
}

/** The widget's menu, one definition serving the dots dropdown and the right-click context
menu. */
const menuItems = $computed<MenuItem[][]>(() => {
  const single: MenuItem[] = []
  if (!actsOnMany) {
    single.push({ label: 'Rename', icon: icons.rename, onSelect: () => (isEditingName = true) })
  }
  if (!actsOnMany && targetAddress != null) {
    single.push({
      label: `Open ${targetAddress}`,
      icon: icons.chevronRight,
      onSelect: () => void navigation.push(`/components/${targetAddress}`),
    })
  }

  // A widget the viewer may not see loads with its configuration stripped, and most kinds of
  // widget are configured on the widget itself, which is exactly what is hidden. This is the way
  // back to one, and it gives up what it could not show in the first place.
  if (widget.restricted) {
    single.push({ label: 'Reset Widget', icon: icons.discard, onSelect: onResetRequested })
  }
  if (settingsComponent != null && settingsTargets != null) {
    single.push({
      label: 'Settings',
      icon: icons.settings,
      onSelect: () => (isShowingSettingsDialog = true),
    })
  }
  single.push({
    label: 'Duplicate',
    icon: icons.duplicate,
    onSelect: () => workspace.duplicateWidgets(menuTargets),
  })

  const arranging: MenuItem[] = []
  if (!actsOnMany) {
    arranging.push(
      { label: 'Add Widget Before', icon: icons.add, onSelect: () => composeAt(column) },
      { label: 'Add Widget After', icon: icons.add, onSelect: () => composeAt(column + 1) },
    )
  }
  arranging.push(...conversions)
  if (isDataViewWidget(widget) && !actsOnMany) {
    for (const view of dataViews.filter((view) => view !== widget.type)) {
      arranging.push({
        label: `Show As ${dataViewNames[view]}`,
        icon: dataViewIcons[view],
        onSelect: () => showAs(view),
      })
    }
  }

  // Grouping puts the widget, or everything picked out with it, onto the pages of a fresh tabs,
  // carousel, or section widget standing in its place. Which kind and how the pages are dealt are
  // ironed out in the dialog. Ungrouping is the inverse, for a widget that holds pages. Widgets
  // picked out across several layouts have no one place to stand a holder in.
  arranging.push({
    label: 'Group',
    icon: icons.groupWidgets,
    kbds: ['meta', 'G'],
    disabled: !workspace.canGroup(menuTargets),
    onSelect: () => (isShowingGroupDialog = true),
  })
  if (conversions.length > 0) {
    arranging.push({
      label: 'Ungroup',
      icon: icons.ungroupWidgets,
      kbds: ['meta', 'shift', 'G'],
      onSelect: () => workspace.ungroupWidget(widget.id),
    })
  }

  // Frames are held here as well as on the header since a widget wearing no frame has no header
  // to reach them from.
  const framing: MenuItem[] = [
    {
      label: `${widget.frameless ? 'Show' : 'Hide'} ${actsOnMany ? 'Frames' : 'Frame'}`,
      icon: widget.frameless ? icons.frame : icons.frameless,
      onSelect: toggleFrames,
    },
    { label: 'Reload', icon: icons.refresh, onSelect: onReloadRequested },
  ]

  // Dragging a row's edge fixes its height, and this is the way back besides double-clicking it.
  if (container.height !== 'auto') {
    framing.splice(1, 0, {
      label: 'Fit Row To Content',
      icon: icons.fitContent,
      onSelect: () => (container.height = 'auto'),
    })
  }

  return [
    [...single, ...arranging],
    framing,
    [
      {
        label: 'Delete',
        icon: icons.delete,
        kbds: ['backspace'],
        onSelect: () => workspace.deleteWidgets(menuTargets),
      },
    ],
  ]
})

const widgetMenu = provideWidgetMenu()

/** The right-click menu: what the content offered for the spot clicked, then the widget's own. */
const contextItems = $computed<MenuItem[][]>(() => {
  const offered = widgetMenu.offered.value
  return offered.length === 0 ? menuItems : [offered, ...menuItems]
})

const card = useTemplateRef<HTMLElement>('card')

/** Keep the widget's menu to its header and frame, since a right click on what the widget shows
means that thing, which may open its own menu. Content offering entries for the spot opens it there
too, with those entries first. */
function keepMenuToFrame(event: MouseEvent) {
  const isOffered = widgetMenu.offered.value.length > 0
  if (!isOffered && (card.value == null || !isOnWidgetFrame(event, card.value))) {
    event.stopPropagation()
  }
}

/** A press on the frame picks the widget out the way one on its header does, without a drag. The
header's own handler runs for a press on it, which this one would repeat. */
function onFramePress(event: MouseEvent) {
  const inHeader =
    event.target instanceof Element && event.target.closest('[data-widget-header]') != null
  if (card.value != null && !inHeader && isOnWidgetFrame(event, card.value)) {
    pickOut(event)
  }
}

/** Whether the pointer rests on the header or frame, which outlines a widget not picked out. */
let isFrameHovered = $ref(false)

function onFrameHover(event: PointerEvent) {
  isFrameHovered = card.value != null && isOnWidgetFrame(event, card.value)
}
</script>

<template>
  <!-- A bare widget carries its own menu, so only the outline marking it picked out is drawn
  around it. -->
  <div
    v-if="isBare"
    class="relative mx-auto w-fit rounded-md outline-offset-2"
    :class="workspace.isSelected(widget.id) && 'outline-primary outline-2'"
    data-widget-bare
    :data-widget-id="widget.id"
    :data-widget-selected="workspace.isSelected(widget.id) || undefined"
  >
    <component
      :is="info.component as any"
      :container="container"
      :widget="widget"
      @press="onContentPress"
      @settings-requested="onSettingsRequested"
    />
    <c-workspace-widget-settings-dialog
      v-if="settingsComponent != null"
      v-model:open="isShowingSettingsDialog"
      :component="settingsComponent"
      :targets="settingsTargets"
      :widget
    />
  </div>
  <c-context-menu
    v-else
    :content="menuContent"
    :items="contextItems"
    @update:open="(open: boolean) => !open && widgetMenu.clear()"
  >
    <div
      ref="card"
      class="relative flex h-full flex-col overflow-hidden rounded-md"
      :class="[
        !widget.frameless && 'border border-default bg-elevated',
        widget.frameless && 'group/frameless',
        // Outside the card's own border rather than in place of it, so picking a widget out does
        // not nudge everything inside it by a pixel.
        'outline-offset-[-1px]',
        // Hover and selection both show at once, a fade reading as lag under the pointer.
        workspace.isSelected(widget.id)
          ? 'outline-primary outline-2'
          : ['outline-1', isFrameHovered ? 'outline-primary/35' : 'outline-transparent'],
      ]"
      data-widget-frame
      :data-widget-id="widget.id"
      :data-widget-selected="workspace.isSelected(widget.id) || undefined"
      :style="sizing === 'floor' ? { minHeight: `${info.options.initialHeight}px` } : undefined"
      @mousedown="onFramePress"
      @pointerleave="isFrameHovered = false"
      @pointermove="onFrameHover"
    >
      <!-- A widget wearing no frame is still taken hold of and still answers to a menu so what
      the header carried comes up over its own corner while the pointer is on it. -->
      <div
        v-if="widget.frameless"
        :class="[
          'bg-elevated absolute top-0 right-0 z-2 flex items-center gap-0.5 rounded-bl px-0.5',
          'py-px opacity-0 transition-opacity duration-150 touch-none',
          // Out of reach while out of sight, so a tap on a widget's top-right corner reaches the
          // widget rather than a handle nothing on a touchscreen ever showed.
          'pointer-events-none group-hover/frameless:pointer-events-auto',
          'group-hover/frameless:opacity-85 hover:opacity-100!',
        ]"
        data-widget-header
        :style="{ cursor: workspace.drag != null ? 'grabbing' : 'grab' }"
        @mousedown.prevent="onPress"
        @mousemove.prevent
        @touchmove.prevent
        @touchstart.prevent="onPress"
      >
        <c-icon :name="icons.dragVertical" size="14" />
        <c-dropdown-menu :content="menuContent" :items="menuItems">
          <button
            class="flex items-center rounded-full p-0.5 opacity-60 hover:opacity-100"
            type="button"
            @click.stop
            @mousedown.stop
            @touchstart.stop
          >
            <c-icon :name="icons.more" size="13" />
          </button>
        </c-dropdown-menu>
      </div>
      <div
        v-else
        class="h-widget-header bg-elevated flex touch-none items-center px-2"
        data-widget-header
        :style="{ cursor: workspace.drag != null ? 'grabbing' : 'grab' }"
        @mousedown.prevent="onPress"
        @mousemove.prevent
        @touchmove.prevent
        @touchstart.prevent="onPress"
      >
        <div class="flex min-w-0 grow flex-nowrap items-center">
          <c-text
            :class="
              isNameOffered
                ? 'max-w-none overflow-visible'
                : 'max-w-60 overflow-hidden text-ellipsis whitespace-nowrap'
            "
            variant="title3"
            @pointerenter="isNameHovered = true"
            @pointerleave="isNameHovered = false"
          >
            <c-inline-name-edit
              :claim="isEditingName"
              :editing="isNameOffered"
              :name="widget.name"
              @rename="(value: string) => (widget.name = value)"
              @update:editing="(value: boolean) => (isEditingName = value)"
            />
          </c-text>
          <button
            v-if="settingsComponent != null"
            class="flex items-center rounded-full p-0.5 opacity-60 hover:opacity-100"
            :class="widget.name !== '' && 'ml-1'"
            type="button"
            @click.stop="isShowingSettingsDialog = true"
            @mousedown.stop
            @touchstart.stop
          >
            <c-icon :name="icons.settings" size="13" />
          </button>
          <c-dropdown-menu :content="menuContent" :items="menuItems">
            <!-- No margin after the gear, whose own padding already matches the name gap. -->
            <button
              class="flex items-center rounded-full p-0.5 opacity-60 hover:opacity-100"
              :class="widget.name !== '' && settingsComponent == null && 'ml-1'"
              type="button"
              @click.stop
              @mousedown.stop
              @touchstart.stop
            >
              <c-icon :name="icons.more" size="13" />
            </button>
          </c-dropdown-menu>
          <div class="flex-1" />
          <!-- A look at the other view, which "Show As" in the menu makes stored. -->
          <span v-if="isPreviewable" class="mr-1" @click.stop @mousedown.stop @touchstart.stop>
            <c-table-chart-toggle v-model="shownView" compact :refusals="viewRefusals" />
          </span>
          <c-widget-status v-if="status != null && !container.collapsed" class="mr-1" :status />
          <button
            class="flex items-center rounded-full p-0.5 opacity-60 hover:opacity-100"
            type="button"
            @click.prevent="onReloadRequested"
            @mousedown.stop
            @touchstart.stop
          >
            <c-icon :name="icons.refresh" size="12" />
          </button>
          <button
            class="flex items-center rounded-full p-0.5 opacity-60 hover:opacity-100"
            type="button"
            @click.prevent="container.collapsed = !container.collapsed"
            @mousedown.stop
            @touchstart.stop
          >
            <c-icon :name="container.collapsed ? icons.menuDown : icons.menuUp" size="12" />
          </button>
        </div>
      </div>
      <template v-if="!container.collapsed">
        <c-separator v-if="!widget.frameless" />
        <!-- Padded only where there is a frame to pad it away from. A widget wearing none stands
        on the layout itself so it takes the whole of the space the frame would have taken rather
        than sitting inset inside a box that is no longer drawn. -->
        <div
          :key="key"
          :class="[
            // The box takes the card's size rather than its own contents', in both directions.
            // Left to itself it grows to whatever it holds, and something wide inside, a long
            // strip of tabs most of all, drags the whole row wider instead of scrolling. A widget
            // setting its row's height is the exception, growing to what it holds.
            sizing === 'content' ? 'w-full' : 'h-0! w-full',
            'grow',
            sizing === 'floor' ? 'relative' : 'overflow-auto',
            !widget.frameless && 'bg-default',
            !widget.frameless && sizing !== 'floor' && shownInfo.options.paddingClass,
          ]"
          data-widget-frame
          @contextmenu="keepMenuToFrame"
          @contextmenu.capture="widgetMenu.clear()"
        >
          <c-workspace-widget-restricted v-if="widget.restricted" :widget />
          <component
            :is="shownInfo.component as any"
            v-else
            :class="[
              (shownInfo.options.fullHeight || widget.frameless) && 'h-full',
              sizing === 'floor' && [
                'absolute! inset-0 h-auto! overflow-auto',
                !widget.frameless && shownInfo.options.paddingClass,
              ],
            ]"
            :container="container"
            v-bind="previewed == null ? {} : { preview: true }"
            :widget="previewed ?? widget"
            @reload-requested="onReloadRequested"
            @settings-requested="onSettingsRequested"
            @status="(next: WidgetStatus | null) => (status = next)"
          />
        </div>
      </template>
      <!-- Mounted only while showing so its remembered choices are read fresh each time. -->
      <c-workspace-widget-group-dialog
        v-if="isShowingGroupDialog"
        :widget-ids="menuTargets"
        @close="isShowingGroupDialog = false"
      />
      <!-- Hung off the card rather than off the button that opens it so the menu can open it too
      on a widget that is wearing no header. -->
      <c-workspace-widget-settings-dialog
        v-if="settingsComponent != null"
        v-model:open="isShowingSettingsDialog"
        :component="settingsComponent"
        :targets="settingsTargets"
        :widget
      />
    </div>
  </c-context-menu>
</template>
