<script lang="ts" setup>
import type { DropdownMenuItem } from '@nuxt/ui'
import { useDocumentVisibility, useEventListener } from '@vueuse/core'
import { debounce, uniqBy } from 'lodash-es'
import { nextTick, onMounted, reactive, watch, watchEffect } from 'vue'

import { useEngine } from '@/api/engine'
import type { Record } from '@/api/entity'
import CFilterBar from '@/components/c-filter-bar.vue'
import { recordRowHeight } from '@/components/c-record-view-record.vue'
import { compileQuery, hasValue, seedQueryFromFilter } from '@/filters/compile'
import { dataFieldDefinitions, definitionsForColumn } from '@/filters/definitions'
import type { RecordKind } from '@/filters/definitions'
import { createCondition, flattenQuery, isBlock } from '@/filters/model'
import icons from '@/icons'
import { orderedHiddenColumns, provideRecordViewContext } from '@/record-view'
import { createRecordFeed } from '@/records/feed'
import { afterMenuCloses, debouncedComputed } from '@/utilities'
import { useWidgetMenu } from '@/widget-menu'
import { useWorkspace } from '@/workspace'
import type { AlertsWidget, LogsWidget, MessagesWidget, ParticlesWidget } from '@/workspace'

export type ColumnDefinition = {
  label: string
  name: string
  minWidth?: number
}

const { widget, columns: appendedColumns } = defineProps<{
  widget: MessagesWidget | ParticlesWidget | AlertsWidget | LogsWidget
  columns: ColumnDefinition[]
}>()

const engine = useEngine()
const workspace = useWorkspace()

const recordKind = $computed<RecordKind>(() => widget.type)

// A workspace saved before the bar existed carries only the flat filter, which seeds the
// bar once.
if (widget.query.length === 0 && Object.values(widget.filter).some(hasValue)) {
  widget.query = seedQueryFromFilter(widget.filter, widget.type)
}

// The flat filter would seed the bar again once its query is cleared, so the first edit drops
// it.
watch(
  () => widget.query,
  () => {
    if (Object.keys(widget.filter).length > 0) {
      widget.filter = {}
    }
  },
  { deep: true },
)

/** The query compiled, every address selector resolved through the workspace and the root one
defaulting to the workspace's placement. */
const resolvedFilter = $computed(() => {
  const compiled = compileQuery(
    widget.query,
    (selector) => workspace.resolveFilterAddress(selector)?.toString() ?? selector,
  )
  return { ...compiled, address: workspace.resolveFilterAddress(compiled.address as never) }
})

// The address filter offers each component and its subtree selector, narrowed to the
// workspace's placement so it matches what the record APIs can actually return.
const scopedComponents = $computed(() =>
  engine.components.all.filter((component) => workspace.isWithinScope(component.address)),
)

const addressFilterOptions = $computed(() =>
  scopedComponents.flatMap((component) => [
    component.address.toString(),
    // The `:all` form reaches a component's descendants, so it selects nothing beyond the
    // plain address on one that has none.
    ...(component.components.length > 0 ? [component.address.all().toString()] : []),
  ]),
)

/** The components the address filter reaches, within the workspace's placement.

Drawn from the filter rather than from the placement alone, since a workspace at the engine root
places every component in scope and a view narrowed to one of them would otherwise complete
connection names and data fields belonging to the others.
*/
const reachableComponents = $computed(() => {
  const selected = resolvedFilter.address
  return selected == null
    ? scopedComponents
    : scopedComponents.filter((component) => selected.selects(component.address))
})

/** Every connection name the address filter can reach, offered as a connection condition's
value. */
const connectionFilterOptions = $computed(() => [
  ...new Set(
    reachableComponents.flatMap((component) =>
      component.connections.map((connection) => connection.name),
    ),
  ),
])

/** The data fields of every particle type the address filter can reach, each type once. */
const dataFilterDefinitions = $computed(() =>
  widget.type === 'particles'
    ? dataFieldDefinitions(
        uniqBy(
          reachableComponents.flatMap((component) => component.particles),
          (type) => type.type,
        ),
      )
    : [],
)

const columns = $computed(() => [
  { label: 'Timestamp', name: 'timestamp', minWidth: 88 },
  { label: 'Address', name: 'address', minWidth: 64 },
  ...appendedColumns,
])

// Both read from the definitions rather than from the stored names, so a workspace holding a
// column this view no longer defines neither counts towards the chip nor fills the menu with
// an entry that would restore nothing.
const visibleColumns = $computed(() =>
  columns.filter((column) => !widget.hiddenColumns.includes(column.name)),
)
const hiddenColumns = $computed(() =>
  columns.filter((column) => widget.hiddenColumns.includes(column.name)),
)

function hideColumn(name: string) {
  widget.hiddenColumns = orderedHiddenColumns(columns, [...widget.hiddenColumns, name])
}

function showColumn(name: string) {
  const hidden = new Set(widget.hiddenColumns)
  hidden.delete(name)
  widget.hiddenColumns = orderedHiddenColumns(columns, hidden)
}

const hiddenColumnItems = $computed<DropdownMenuItem[]>(() =>
  hiddenColumns.map((column) => ({
    label: column.label,
    icon: icons.view,
    onSelect: () => showColumn(column.name),
  })),
)

/** The data fields a particle view can show as columns of their own, each field once however
many types declare it, the ones shown checked. */
const dataColumnItems = $computed<DropdownMenuItem[]>(() => {
  if (widget.type !== 'particles') {
    return []
  }

  const particles = widget
  return uniqBy(dataFilterDefinitions, (definition) => definition.field).map((definition) => ({
    label: definition.label,
    type: 'checkbox' as const,
    checked: particles.dataColumns.includes(definition.field),
    onUpdateChecked: (checked: boolean) => {
      particles.dataColumns = checked
        ? [...particles.dataColumns, definition.field]
        : particles.dataColumns.filter((path) => path !== definition.field)
    },
  }))
})

/** The fields the bar's conditions name, wherever they nest, for marking filtered columns. */
const activeFields = $computed(() => {
  const fields = new Set<string>()
  for (const item of flattenQuery(widget.query)) {
    if (!isBlock(item) && hasValue(item.value)) {
      fields.add(item.field)
    }
  }

  return fields
})

function columnIsFiltered(name: string): boolean {
  return definitionsForColumn(recordKind, name).some((definition) =>
    activeFields.has(definition.field),
  )
}

let filterBar = $ref<InstanceType<typeof CFilterBar> | null>(null)

const widgetMenu = useWidgetMenu()

/** Narrow the view to records whose `field` holds `value`, or leave those out with `ne`. Filtering
to a value replaces any other the bar's top level requires of the field, which no record could hold
at once. */
function filterByValue(field: string, operator: 'eq' | 'ne', value: unknown) {
  const kept =
    operator === 'eq'
      ? widget.query.filter(
          (item) => isBlock(item) || item.field !== field || item.operator !== 'eq',
        )
      : widget.query
  widget.query = [...kept, createCondition(field, operator, value)]
}

/** Offer the widget's context menu the value of the cell right-clicked, where it carries one. */
function offerCellFilters(event: MouseEvent) {
  const cell = event.target instanceof Element ? event.target.closest('[data-filter-field]') : null
  const field = cell?.getAttribute('data-filter-field')
  const encoded = cell?.getAttribute('data-filter-value')
  if (widgetMenu == null || field == null || encoded == null) {
    return
  }

  const value: unknown = JSON.parse(encoded)
  widgetMenu.offer([
    {
      label: 'Filter To This Value',
      icon: icons.filter,
      onSelect: () => filterByValue(field, 'eq', value),
    },
    {
      label: 'Exclude This Value',
      icon: icons.disable,
      onSelect: () => filterByValue(field, 'ne', value),
    },
  ])
}

/** How a message's data column can be spelled out, matching what the widget stores. */
const messageDataDisplays = [
  { label: 'Default', value: 'default' },
  { label: 'Hex', value: 'hex' },
  { label: 'Binary', value: 'binary' },
] as const

function columnMenuItems(name: string): DropdownMenuItem[][] {
  const filters = definitionsForColumn(recordKind, name).map((definition) => ({
    label: definition.label,
    icon: icons.filter,
    onSelect: () => afterMenuCloses(() => filterBar?.appendField(definition.field)),
  }))

  // How a message's bytes are spelled out belongs to the column that draws them, which is the
  // only place left to reach it from.
  const display: DropdownMenuItem[] =
    widget.type === 'messages' && name === 'data'
      ? [
          {
            label: 'Display',
            icon: icons.display,
            children: messageDataDisplays.map((option) => ({
              label: option.label,
              type: 'checkbox' as const,
              checked: (widget as MessagesWidget).dataDisplay === option.value,
              onUpdateChecked: () => ((widget as MessagesWidget).dataDisplay = option.value),
            })),
          },
        ]
      : []

  // The last column keeps no hide, a view drawn with no columns leaving nothing to bring one
  // back from.
  const hide =
    visibleColumns.length > 1
      ? [{ label: 'Hide', icon: icons.hide, onSelect: () => hideColumn(name) }]
      : []

  return [filters, [...display, ...hide]].filter((group) => group.length > 0)
}

const get = $computed(() => {
  switch (widget.type) {
    case 'messages':
      return engine.messages.getAll
    case 'particles':
      return engine.particles.getAll
    case 'alerts':
      return engine.alerts.getAll
    case 'logs':
      return engine.logs.getAll
  }
})

const useStream = $computed(() => {
  switch (widget.type) {
    case 'messages':
      return engine.messages.useStream
    case 'particles':
      return engine.particles.useStream
    case 'alerts':
      return engine.alerts.useStream
    case 'logs':
      return engine.logs.useStream
  }
})

let filterKey = $ref(0)
watch(
  () => JSON.stringify(resolvedFilter),
  () => {
    filterKey++
  },
)
const filterIsEmpty = $computed(() => widget.query.length === 0)

const context = provideRecordViewContext(() => widget.hiddenColumns)

const recordHeight = recordRowHeight
const recordsVisible = $computed(() => Math.ceil(containerInfo.clientHeight / recordHeight))
// Deep pages rather than screenfuls, since a page buys the scroll its next stretch of travel and
// a shallow one is spent before the request after it has landed.
const recordLoadSize = $computed(() => Math.min(recordsVisible + 200, 1000))
// Screenfuls kept drawn above and below the ones on screen. Nothing here is measured so a
// row held in reserve costs only the drawing of it.
const recordOverscan = 2
const recordCullThreshold = $computed(() => recordsVisible + 500)
const recordCullCount = $computed(() => recordsVisible + 100)
// How far above the top the records above start being fetched. Deep enough that the request
// has long landed before the top is reached so arriving there shows records rather than a
// wait.
const recordsUntilNearTop = 800

// How far above the top the records above are actually put in. Far enough out that a scroll
// running at speed is given its next stretch well before it arrives, the fetch after it starting
// only once these are in. Reaching the top then means there is nothing above, not that the
// records above are late.
const recordsUntilPlacingPrevious = 300

const feed = createRecordFeed<Record>({
  getAll: (filter) => get(filter as never),
  filter: () => resolvedFilter,
  pageSize: () => recordLoadSize,
})

const records = feed.rows
const isLoadingCurrent = $(feed.isLoadingCurrent)

let scroll = $shallowRef<{
  scrollTo: (index: number) => void
  moveTo: (top: number) => void
  refresh: () => void
} | null>(null)
let scrollElement = $shallowRef<HTMLElement | null>(null)
let laneElement = $shallowRef<HTMLElement | null>(null)

let tableElement = $ref<HTMLElement | null>(null)
watchEffect(() => {
  if (tableElement == null) {
    return
  }

  // Sync the scroll position of the header with the main table.
  tableElement.scrollLeft = containerInfo.scrollLeft
})

const documentVisibility = $(useDocumentVisibility())
const isDocumentVisible = $computed(() => documentVisibility === 'visible')
let isDocumentJustVisible = $ref(false)

watch(
  () => isDocumentVisible,
  () => {
    if (isDocumentVisible) {
      isDocumentJustVisible = true
      setTimeout(() => {
        isDocumentJustVisible = false
      }, 500)

      if (isFollowing) {
        scrollToBottom(1000)
      }
    }
  },
)

let resizes = $ref(0)

useEventListener(window, 'resize', () => {
  const follow = isFollowing
  resizes++

  if (follow) {
    setTimeout(() => {
      nextTick(() => {
        scroll?.refresh()
        setTimeout(() => {
          nextTick(() => {
            scrollToBottom(1000)
            isFollowing = true
          })
        })
      })
    })
  }

  setTimeout(() => {
    resizes--
  }, 1000)
})

const isWindowJustResized = $computed(() => resizes > 0)

const containerInfo = reactive({
  scrollHeight: 0,
  scrollWidth: 0,
  scrollTop: 0,
  scrollLeft: 0,
  clientHeight: 0,
  clientWidth: 0,
})

// The rows scroll in one box and the columns in another, so each axis is read from the box that
// owns it.
function updateContainerInfo() {
  if (scrollElement != null) {
    containerInfo.scrollHeight = scrollElement.scrollHeight
    containerInfo.scrollTop = scrollElement.scrollTop
    containerInfo.clientHeight = scrollElement.clientHeight
  }

  if (laneElement != null) {
    containerInfo.scrollWidth = laneElement.scrollWidth
    containerInfo.scrollLeft = laneElement.scrollLeft
    containerInfo.clientWidth = laneElement.clientWidth
  }
}

let scrollsToBottom = $ref(0)
const isScrollingToBottom = $computed(() => scrollsToBottom > 0)

async function scrollToBottom(duration = 1000, interval = 50) {
  function go() {
    updateContainerInfo()
    if (scroll != null) {
      scroll.scrollTo(records.length)
    }
    setTimeout(() => {
      nextTick(() => {
        if (scrollElement != null) {
          scroll?.moveTo(containerInfo.scrollHeight * 2)
        }
      })
    })
  }

  scrollsToBottom++
  try {
    go()
    const id = setInterval(() => {
      go()
    }, interval)
    await delay(duration)
    clearInterval(id)
  } finally {
    scrollsToBottom--
  }
}

let isFollowing = $ref(true)

/** When the scroller last moved for any reason, marking a scroll in progress. */
let lastScrolledAt = 0

/** Where the scroller stood at the previous event, for telling a move up from a move down. */
let previousScrollTop = 0

async function onScroll() {
  lastScrolledAt = performance.now()
  const previous = previousScrollTop
  updateContainerInfo()
  previousScrollTop = containerInfo.scrollTop

  // Following ends on a move upwards alone. A record landing between the move to the end and the
  // event announcing it grows the list underneath, which position on its own reads as leaving.
  if (isScrollingToBottom) {
    isFollowing = true
  } else if (!isDocumentJustVisible && !isWindowJustResized) {
    if (isAtBottom()) {
      isFollowing = true
    } else if (containerInfo.scrollTop < previous - 1) {
      isFollowing = false
    }
  }

  if (isLoadingCurrent || !isDocumentVisible) {
    return
  }

  // Fetched well before they are wanted so reaching the top does not mean waiting on a
  // request. Only once the view has been scrolled up off the newest records, a first page being
  // short enough to sit within reach of its own top and otherwise walking back through the
  // history with nobody asking it to.
  if (!isFollowing && isWithinReachOfTop()) {
    void fetchPrevious()
  }

  // Held back until the scroll is over, or until they are the only thing left to show.
  // Putting them in grows the scrollable extent, and a scrollbar's thumb is sized and placed
  // by that extent so growing it mid-gesture is what the thumb shows as a jump.
  if (feed.bufferedCount.value > 0) {
    if (isCloseToTop()) {
      void placePrevious()
    } else {
      placePreviousOnceStill()
    }
  }
}

/** How long the scroller must hold still before the list may grow underneath it. */
const stillnessBeforeLoading = 180

let placePreviousTimer: ReturnType<typeof setTimeout> | null = null

function placePreviousOnceStill() {
  if (placePreviousTimer != null) {
    return
  }

  placePreviousTimer = setTimeout(() => {
    placePreviousTimer = null

    if (feed.bufferedCount.value === 0) {
      return
    }

    // Still moving so wait out another stretch of quiet rather than growing the list now.
    if (performance.now() - lastScrolledAt < stillnessBeforeLoading) {
      placePreviousOnceStill()
      return
    }

    void placePrevious()
  }, stillnessBeforeLoading)
}

// Both boxes are listened to, the rows scrolling in one and the columns in the other, and the
// header follows the second of them.
watchEffect((onCleanup) => {
  const boxes = [scrollElement, laneElement]
  for (const box of boxes) {
    box?.addEventListener('scroll', onScroll, { passive: true })
  }

  void onScroll()
  onCleanup(() => {
    for (const box of boxes) {
      box?.removeEventListener('scroll', onScroll)
    }
  })
})

/** Close enough to the top that the records above ought to be on their way. */
function isWithinReachOfTop() {
  if (scrollElement == null) {
    return false
  }

  return containerInfo.scrollTop <= recordsUntilNearTop * recordHeight
}

/** Close enough to the top that the records above are wanted now, before the top is
reached. */
function isCloseToTop() {
  if (scrollElement == null) {
    return false
  }

  return containerInfo.scrollTop <= recordsUntilPlacingPrevious * recordHeight
}

function isAtBottom() {
  if (scrollElement == null) {
    return true
  }

  return containerInfo.scrollTop + containerInfo.clientHeight >= containerInfo.scrollHeight - 2
}

const isShowingVerticalScrollBar = $computed(() => {
  if (scrollElement == null) {
    return true
  }

  return containerInfo.scrollHeight > containerInfo.clientHeight
})

const isShowingHorizontalScrollBar = $computed(() => {
  if (scrollElement == null) {
    return true
  }

  return containerInfo.scrollWidth > containerInfo.clientWidth
})

async function delay(milliseconds = 0) {
  return await new Promise((resolve) => setTimeout(resolve, milliseconds))
}

async function fetchPrevious() {
  await feed.fetchPrevious()

  // The top may have been come up on while these were still on their way, and there is
  // nothing above to scroll to that would ask for them again so they go in the moment they
  // land.
  if (feed.bufferedCount.value > 0 && isCloseToTop()) {
    await placePrevious()
    return
  }

  // The feed turns down a fetch that comes too soon after the last, and a scroller resting at the
  // top raises no event to ask a second time, so the asking is carried on from here.
  if (
    !isFollowing &&
    !feed.isExhausted.value &&
    feed.bufferedCount.value === 0 &&
    isWithinReachOfTop()
  ) {
    retryFetchPrevious()
  }
}

/** How long to wait before asking again, which is the stretch the feed turns a fetch down for. */
const beforeAskingAgain = 1000

let retryPreviousTimer: ReturnType<typeof setTimeout> | null = null

function retryFetchPrevious() {
  if (retryPreviousTimer != null) {
    return
  }

  retryPreviousTimer = setTimeout(() => {
    retryPreviousTimer = null

    // Gone from the top, or gone entirely, and the records above are nobody's concern now.
    if (!isFollowing && !isLoadingCurrent && isDocumentVisible && isWithinReachOfTop()) {
      void fetchPrevious()
    }
  }, beforeAskingAgain)
}

// Older records arrive above whatever is on screen, which would carry it down the list by
// exactly their height. Adding that height back leaves the same records under the eye so a
// scroll upwards runs on rather than jumping.
async function placePrevious() {
  // Asked of the element rather than of the last reading taken from it. A reading is only as
  // new as the last scroll event, and a scroll still under way has moved on since.
  const scrollTop = scrollElement?.scrollTop ?? containerInfo.scrollTop
  const placed = feed.placePrevious()
  if (placed === 0) {
    return
  }

  // Only once the rows are there can the position move past where they end since a box
  // refuses to scroll further than it reaches.
  await nextTick()
  scroll?.moveTo(scrollTop + placed * recordHeight)
  await nextTick()
}

async function followAppends() {
  if (records.length > recordCullThreshold) {
    feed.cull(recordCullCount)
    await scrollToBottom(100)
  } else {
    scroll?.scrollTo(records.length)
    await nextTick()
    scroll?.scrollTo(records.length)
  }
}

async function loadCurrent() {
  updateContainerInfo()
  await feed.loadCurrent()
  await scrollToBottom()
  updateContainerInfo()
}

async function onScrollToBottomClicked() {
  feed.cull(recordCullCount)
  await nextTick()
  await scrollToBottom(250)
}

onMounted(async () => {
  await loadCurrent()
})

const debouncedLoadCurrent = debounce(loadCurrent, 750)

watch(
  () => filterKey,
  () => {
    feed.reset()
    debouncedLoadCurrent()
  },
)

const debouncedFilter = debouncedComputed(() => ({ ...resolvedFilter }), 750)

/** Whether arriving records should wait rather than land in the list right away.

A record appended mid-scroll grows the list under the scrollbar, and the thumb recomputing
against a new total once or twice a second reads as stutter. The new records belong below
the viewport of someone reading history so nothing visible is lost by holding them until the
scrolling pauses. At the bottom the view is following and the whole point is watching them
arrive.
*/
function shouldHoldAppends() {
  return !isFollowing && performance.now() - lastScrolledAt < 400
}

let pendingFlushTimer: ReturnType<typeof setTimeout> | null = null

function flushPendingSoon() {
  if (pendingFlushTimer != null) {
    return
  }

  pendingFlushTimer = setTimeout(async () => {
    pendingFlushTimer = null
    if (feed.pendingCount.value === 0) {
      return
    }

    if (isLoadingCurrent || shouldHoldAppends()) {
      flushPendingSoon()
      return
    }

    const flushed = feed.flushPending()
    if (flushed.length > 0 && isFollowing) {
      await followAppends()
    }
  }, 300)
}

useStream(debouncedFilter as never, async (record: Record) => {
  const outcome = feed.receive(record, shouldHoldAppends())
  if (outcome === 'held') {
    flushPendingSoon()
  } else if (isFollowing) {
    await followAppends()
  }
})
</script>

<template>
  <div class="border-default flex h-full flex-col rounded-md border">
    <c-filter-bar
      ref="filterBar"
      v-model="widget.query"
      :address-options="addressFilterOptions"
      :connection-options="connectionFilterOptions"
      :data-definitions="dataFilterDefinitions"
      :record-kind="recordKind"
    />
    <c-separator />
    <div class="flex">
      <div
        :ref="(header) => (tableElement = (header as HTMLElement) ?? null)"
        class="h-4.75 min-w-0 grow overflow-hidden"
        style="contain: size"
      >
        <div
          class="flex"
          :style="{ minWidth: `${context.headerWidth}px`, maxWidth: `${context.headerWidth}px` }"
        >
          <template v-for="(column, i) in visibleColumns" :key="column.name">
            <!-- Hung off the column's leading edge rather than centred on it, a wide column
            otherwise putting its menu far from the header that opened it. -->
            <c-dropdown-menu
              :content="{ align: 'start', alignOffset: 6, side: 'bottom', sideOffset: 6 }"
              :items="columnMenuItems(column.name)"
              size="sm"
            >
              <button
                :class="[
                  'group border-default flex h-4.75 cursor-pointer items-center',
                  'border-r px-2 text-left text-3xs last:border-r-0',
                  // The last column is given no width, so it takes what the sized ones leave
                  // and the header reaches as far as the rows under it.
                  i === visibleColumns.length - 1 && 'grow',
                ]"
                :style="[
                  i < visibleColumns.length - 1 ? { width: `${context.getColumnWidth(i)}px` } : {},
                  { minWidth: column.minWidth != null ? `${column.minWidth}px` : undefined },
                ]"
                type="button"
              >
                <span class="group-hover:opacity-50">{{ column.label }}</span>
                <c-icon
                  class="-mr-1 ml-1 opacity-0 group-hover:opacity-25"
                  :class="columnIsFiltered(column.name) && 'text-primary opacity-100!'"
                  :name="icons.filter"
                  size="9.5"
                />
              </button>
            </c-dropdown-menu>
          </template>
        </div>
      </div>
      <!-- Beside the header rather than over it, so the count stays put while the columns
      scroll under it and needs no background of its own to stay readable. -->
      <c-dropdown-menu v-if="dataColumnItems.length > 0" :items="dataColumnItems" size="sm">
        <button
          :class="[
            'border-default text-muted hover:text-default flex h-4.75 shrink-0 cursor-pointer',
            'items-center gap-1 border-l pr-1.5 pl-2 text-3xs whitespace-nowrap',
          ]"
          type="button"
        >
          Data Columns
          <c-icon :name="icons.chevronDown" size="9.5" />
        </button>
      </c-dropdown-menu>
      <c-dropdown-menu v-if="hiddenColumns.length > 0" :items="hiddenColumnItems" size="sm">
        <button
          :class="[
            'border-default text-muted hover:text-default flex h-4.75 shrink-0 cursor-pointer',
            'items-center gap-1 border-l pr-1.5 pl-2 text-3xs whitespace-nowrap',
          ]"
          type="button"
        >
          {{ hiddenColumns.length }} Hidden
          <c-icon :name="icons.chevronDown" size="9.5" />
        </button>
      </c-dropdown-menu>
    </div>
    <c-separator />
    <div class="relative grow" style="contain: size">
      <div
        v-if="isLoadingCurrent"
        class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
      >
        <c-page-spinner />
      </div>
      <span
        v-else-if="records.length === 0"
        class="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2"
      >
        <span class="text-sm italic opacity-50">
          No {{ filterIsEmpty ? '' : 'matching' }} {{ widget.type }} found.
        </span>
      </span>
      <c-record-scroller
        :ref="
          (instance: any) => {
            scroll = instance
            scrollElement = instance?.element ?? null
            laneElement = instance?.lane ?? null
          }
        "
        class="h-full w-full transition-opacity duration-250"
        :class="records.length === 0 && 'opacity-0'"
        :item-size="recordHeight"
        :items="records"
        :overscan="recordOverscan"
        style="overscroll-behavior: contain"
        @contextmenu="offerCellFilters"
      >
        <template #default="{ item }">
          <c-record-view-message
            v-if="widget.type === 'messages'"
            :key="(item as Record).id"
            :data-display="(widget as MessagesWidget).dataDisplay"
            :message="item as never"
          />
          <c-record-view-particle
            v-else-if="widget.type === 'particles'"
            :key="(item as Record).id"
            :data-columns="(widget as ParticlesWidget).dataColumns"
            :particle="item as never"
          />
          <c-record-view-alert
            v-else-if="widget.type === 'alerts'"
            :key="(item as Record).id"
            :alert="item as never"
          />
          <c-record-view-log-entry v-else :key="(item as Record).id" :entry="item as never" />
        </template>
      </c-record-scroller>
      <c-button
        v-if="!isLoadingCurrent && !isFollowing"
        class="absolute z-1"
        color="primary"
        :icon="icons.arrowDown"
        size="sm"
        square
        :style="{
          right: isShowingVerticalScrollBar ? '20px' : '4px',
          bottom: isShowingHorizontalScrollBar ? '20px' : '4px',
        }"
        @click="onScrollToBottomClicked"
      />
    </div>
    <slot />
  </div>
</template>
