import { useEventListener } from '@vueuse/core'
import { debounce } from 'lodash-es'
import { defineStore } from 'pinia'
import { v7 } from 'uuid'
import {
  computed,
  inject,
  type MaybeRef,
  onScopeDispose,
  provide,
  reactive,
  readonly,
  unref,
  watch,
  watchEffect,
} from 'vue'
import * as z from 'zod'

import { useAccess } from '@/api/access'
import { Address, AddressSelector, engineRoot } from '@/api/address'
import { useAuth } from '@/api/auth'
import { useClient, useQuery } from '@/api/client'
import { useConsoleVersion } from '@/console-version'
import { Failure } from '@/errors'
import { createHistory } from '@/history'
import { useNavigation } from '@/navigation'
import { useNotify } from '@/notify'
import { workspaceInjectionKey } from '@/symbols'
import { workspaceQueryKey } from '@/tabs'
import { copyText, deepClone, downloadFile, isStructurallyEqual, selectFile } from '@/utilities'
import { DraftSync } from '@/workspace/draft'
import {
  collectLayouts,
  filledWidths,
  flexPlacement,
  layoutsWithin,
  planIsCurrent,
  planWidgetsGroup,
  planWidgetsMove,
  planWidgetUngroup,
  resolveWidgetWidths,
  rootLayoutId,
  widgetsIn,
  withFreshIds,
  type GroupSplit,
  type WidgetPlacement,
  type WorkspaceLayoutRef,
} from '@/workspace/layout'
import {
  comparableWorkspaceData,
  type PagesWidgetType,
  resolveWidgetAddress,
  widgetWidthSubdivisions,
  withoutMeta,
  type Widget,
  type WidgetClipboard,
  WidgetClipboardModel,
  type WidgetRow,
  WidgetRowModel,
  type WidgetType,
  type Workspace,
  type WorkspaceData,
  type WorkspaceEdit,
  WorkspaceEditModel,
  type WorkspaceInput,
  WorkspaceModel,
} from '@/workspace/models'
import {
  arrangeAccepts,
  createWidget,
  openedRowFor,
  openedRowHeight,
  widgetInfos,
  widgetMinHeight,
} from '@/workspace/registry'

export type WorkspaceContext = ReturnType<typeof createWorkspaceContext>

/** How long a commit or draft write waits for the server before it is reported as failed.
Video widgets each hold one of the six HTTP/1.1 connections a browser allows per origin, and a
write queued behind six of them never leaves the browser. */
export const saveTimeoutMs = 15_000

/** Handlers a workspace page instance exposes to its hosting page, which renders the tab
strip the workspace is shown on. */
export type WorkspaceHeaderActions = {
  rename: (name: string) => void
  openSettings: () => void
  undo: () => void
  redo: () => void
  duplicate: () => void
  exportFile: () => void
  promptDelete: () => void
  promptCommit: () => void
  promptRevert: () => void
  startViewingOriginal: () => void
  stopViewingOriginal: () => void
}

/** State a workspace page instance exposes alongside `WorkspaceHeaderActions`, read-only. */
export type WorkspaceHeaderState = {
  edited: boolean
  canManage: boolean
  canEdit: boolean
  canUndo: boolean
  canRedo: boolean
  isViewingOriginal: boolean
}

export type Drag = {
  /** The widget the press landed on. */
  widget: Widget

  /** Everything in hand, in layout order, `widget` among it. */
  widgets: Widget[]

  /** The layout everything came from. A selection is always made within one layout. */
  layout: string

  /** Takes the release of a drag carrying widgets from outside any layout, called with where
  they landed or null when the drag never took hold anywhere. The widgets in hand stand for
  what would be created, so releasing moves nothing itself. */
  drop?: (placement: WidgetPlacement | null) => void

  /** Whether the press landed on what the widget shows, such as a button, rather than on its
  frame. Such a press picks nothing out unless it travels, so it stays a press. */
  quiet?: boolean
}

/** How a widget joins what is already picked out when it is chosen. */
export type SelectMode = 'replace' | 'toggle' | 'extend'

/** Where the widget composer adds what it builds, set by every "Add" entry. */
export type WidgetComposition = {
  /** The workspace it was opened on, which an insert must still be showing. */
  workspace: string
  placement: WidgetPlacement
}

/** What became of widgets handed to the composer's destination. */
export type WidgetCompositionResult = 'added' | 'refused' | 'stale'

function createWorkspaceContext(workspaceId: MaybeRef<string>) {
  const auth = useAuth()
  const access = useAccess()
  const workspaces = useWorkspaces()
  const id = $computed(() => unref(workspaceId))

  const query = useQuery({
    queryKey: computed(() => ['workspace-context', id, auth.user?.id]),
    experimental_prefetchInRender: true,
    queryFn: async () => {
      return { workspace: await workspaces.get(id) }
    },
  })

  const workspace = $computed(
    () =>
      (query.data.value?.workspace
        ? readonly(query.data.value.workspace)
        : null) as Workspace | null,
  )

  const scope = $computed(() => workspace?.scope ?? null)

  /** Whether the caller may edit and manage this workspace, which are the same right. */
  function isWritable(): boolean {
    if (workspace == null) {
      return false
    }
    if (workspace.owner_id != null) {
      return workspace.owner_id === auth.user?.id
    }

    return access.canManage(workspace.scope.toString())
  }

  // Whether this workspace is bound to a component rather than the engine root. The root
  // contains every component so a workspace placed there restricts nothing.
  const isBound = $computed(() => scope != null && !scope.isEngine)

  /** The widget just added that asks for its settings, until its card takes the request. Not
  reactive, since the card reads it once as it mounts. */
  let settingsRequest: string | null = null

  function resolveAddress(
    value: string | AddressSelector | null | undefined,
  ): AddressSelector | null {
    return resolveWidgetAddress(value, scope)
  }

  /** Whether an address falls within this workspace's placement.
   *
   * A workspace at the engine root admits every component, one bound to a component admits that
   * component and its descendants. Must agree with what `resolveFilterAddress` produces.
   */
  function isWithinScope(address: Address | string): boolean {
    if (scope == null || scope.isEngine) {
      return true
    }

    const base = scope.toString()
    const value = address.toString()
    return value === base || value.startsWith(`${base}.`)
  }

  // Like `resolveAddress`, but an unset value falls back to the scope's own subtree. A record
  // widget with no address chosen must default to the scope, not to every component.
  function resolveFilterAddress(
    value: string | AddressSelector | null | undefined,
  ): AddressSelector | null {
    if (value == null) {
      return scope == null ? null : AddressSelector.parse(`${scope}:all`)
    }

    return AddressSelector.parse(value).asAbsolute(scope)
  }

  /** The one component `value` names, relative to this workspace's placement, or null where it
  names none, such as a selector of several. */
  function resolveComponentAddress(value: string): Address | null {
    try {
      const resolved = resolveAddress(value)
      return resolved == null ? null : Address.parse(resolved.toString())
    } catch {
      return null
    }
  }

  let data = $ref<WorkspaceData | null>(null)

  // The workspace the working copy was seeded from. A switch can outrun a fetch, and without
  // this a save would write one workspace's rows into another's draft.
  let dataId: string | null = $ref(null)

  // Undo history for the working copy, capped so a long editing session cannot grow without
  // bound. Snapshots are recorded on the same debounce as the autosave, which groups a burst of
  // drags or keystrokes into one undo step rather than one per frame.
  const history = createHistory<WorkspaceData>({
    limit: 50,
    equal: isStructurallyEqual,
    clone: (value) => deepClone(value) as WorkspaceData,
  })

  function recordHistory() {
    if (data != null) {
      history.record(data)
    }
  }

  // An edit still inside the recording debounce is recorded first, so an undo pressed straight
  // after it takes back that edit and not the one before.
  function undo() {
    recordHistory()
    const previous = history.back()
    if (previous != null) {
      data = previous
    }
  }

  function redo() {
    recordHistory()
    const next = history.forward()
    if (next != null) {
      data = next
    }
  }

  const draft = new DraftSync()

  async function saveEdit() {
    // Only an edit of this tab's own is written. Seeding schedules a save too, and a reload or a
    // close saves on the way out, which would otherwise put this tab's older copy over a draft
    // another tab wrote since.
    if (workspace == null || data == null || dataId !== id || !draft.isUnsaved(data)) {
      return
    }

    const written = deepClone(data) as WorkspaceData
    if ((await workspaces.assignEdit(id, written)) != null) {
      draft.agree(written)
    }
  }

  /** Takes the draft another tab wrote since this one loaded, unless this tab has an edit of its
  own still to write. A commit or revert elsewhere leaves no draft, so the saved workspace then
  stands in for it. */
  async function takeNewerDraft() {
    if (data == null || dataId !== id || draft.isUnsaved(data)) {
      return
    }

    const seenId = id
    let edit: WorkspaceEdit | null
    try {
      await query.refetch()
      edit = await workspaces.getEdit(id)
    } catch {
      return
    }
    if (id !== seenId || dataId !== id) {
      return
    }

    const server = edit?.data ?? (workspace == null ? null : (workspace.data as WorkspaceData))
    const next = draft.incoming(data, server)
    if (next != null) {
      // A draft another tab wrote is where this tab starts over, not an edit of its own. Kept in
      // the undo history, an undo would bring back the older copy and write it over the draft.
      draft.agree(next)
      history.reset(next)
      data = next
    }
  }

  // A tab learns of another tab's edits as it comes back into view, the moment its user looks.
  useEventListener(window, 'focus', () => void takeNewerDraft())
  useEventListener(document, 'visibilitychange', () => {
    if (document.visibilityState === 'visible') {
      void takeNewerDraft()
    }
  })

  watch(
    () => data,
    debounce(() => {
      recordHistory()
      // A failed draft write is not surfaced per edit. The working copy stays in memory and the
      // next edit retries, while a commit reports its own failure.
      saveEdit().catch((error: unknown) => console.warn('Failed to save workspace draft.', error))
    }, 500),
    { deep: true },
  )

  useEventListener(window, 'beforeunload', async () => {
    try {
      await saveEdit()
    } catch {
      // Ignore.
    }
  })

  // The save watcher is debounced, so an edit made just before the hosting page unmounts, such
  // as the workspace content being hidden, would otherwise never reach the server.
  onScopeDispose(() => {
    saveEdit().catch((error: unknown) => console.warn('Failed to save workspace draft.', error))
  })

  const edited = $computed(() => {
    if (data == null || workspace == null) {
      return false
    }

    return !isStructurallyEqual(
      comparableWorkspaceData(data),
      comparableWorkspaceData(workspace.data),
    )
  })

  async function rename(newName: string) {
    return await workspaces.rename(id, newName)
  }

  async function save() {
    if (workspace == null || data == null) {
      return
    }

    console.log(`Saving workspace changes to ${id}.`)
    const committed = deepClone(data) as WorkspaceData
    const result = await update({ data: committed })
    // The commit took the draft with it, so the working copy agrees with the server again.
    draft.agree(committed)
    await refresh()
    return result
  }

  async function revert() {
    if (workspace == null || data == null) {
      return
    }

    await refresh()
    if (workspace == null || data == null) {
      return
    }

    console.log(`Discarding workspace changes to ${id}.`)
    data = deepClone(workspace.data) as WorkspaceData
    await workspaces.assignEdit(id, data)
    draft.agree(data)
    return workspace
  }

  async function update(data: Partial<Workspace>) {
    return await workspaces.update(id, data)
  }

  async function del() {
    return await workspaces.delete(id)
  }

  async function exportFile() {
    if (workspace == null || data == null) {
      return
    }

    await workspaces.exportFile({
      name: workspace.name,
      data,
    })
  }

  /** Every layout this workspace holds, its own and each carousel slide's, in that order. */
  function layoutRefs(): WorkspaceLayoutRef[] {
    if (data == null) {
      return []
    }

    const current = data
    return collectLayouts(current.layout, (rows) => (current.layout = rows))
  }

  function layoutMap(): Map<string, WidgetRow[]> {
    return new Map(layoutRefs().map((layout) => [layout.id, layout.rows]))
  }

  function findLayout(id: string): WorkspaceLayoutRef | null {
    return layoutRefs().find((layout) => layout.id === id) ?? null
  }

  /** A row opened to hold `widget`, no taller than the widget requires.

  Opening at the default row height would leave a short widget above a band of empty space.
  */
  function openedRow(widgets: Widget[], opening: Widget): WidgetRow {
    return WidgetRowModel.parse({ widgets, height: openedRowHeight([opening]) })
  }

  function insertWidget(
    widget: Widget,
    row: number,
    column: number = 0,
    layoutId: string = rootLayoutId,
  ): boolean {
    const layout = findLayout(layoutId)
    if (layout == null || !arrangeAccepts(layout.arrange, [widget])) {
      return false
    }

    // A flex layout holds its widgets in its one row.
    if (layout.arrange === 'flex') {
      row = 0
    }

    const rows = layout.rows
    row = Math.min(rows.length, row)
    const widgets = [...(rows[row]?.widgets ?? [])]
    widgets.splice(column, 0, widget)
    widget.width = Math.min(widgetWidthSubdivisions / widgets.length, widget.width)
    resolveWidgetWidths(widgets, widgets.indexOf(widget))

    const rowObject = rows[row] ?? null
    if (row < 0) {
      layout.set([openedRow(widgets, widget), ...rows])
    } else if (rowObject == null) {
      layout.set([...rows, openedRow(widgets, widget)])
    } else {
      // A row sized to its contents grows to the widget by itself.
      const minHeight = widgetMinHeight(widget)
      if (rowObject.height !== 'auto' && rowObject.height < minHeight) {
        rowObject.height = minHeight
      }

      rowObject.widgets = widgets
    }

    return true
  }

  /** Insert widgets arriving from outside the workspace at a drop placement.

  A null column opens a row of their own at that index, and a column splices them into the
  row side by side.
  */
  function insertWidgetsAt(widgets: Widget[], placement: WidgetPlacement) {
    const layout = findLayout(placement.layout)
    if (widgets.length === 0 || layout == null || !arrangeAccepts(layout.arrange, widgets)) {
      return
    }

    if (layout.arrange === 'flex') {
      placement = flexPlacement(layout.rows, placement)
    }

    if (placement.column != null) {
      for (const [offset, widget] of widgets.entries()) {
        insertWidget(widget, placement.row, placement.column + offset, placement.layout)
      }

      return
    }

    resolveWidgetWidths(widgets)
    const rows = layout.rows
    const index = Math.max(0, Math.min(rows.length, placement.row))
    layout.set([...rows.slice(0, index), openedRowFor(widgets), ...rows.slice(index)])
  }

  /** Add `widgets` as one new row at the end of the workspace, where nothing it holds moves. */
  function appendWidgets(widgets: Widget[]) {
    const rows = findLayout(rootLayoutId)?.rows.length ?? 0
    insertWidgetsAt(widgets, { layout: rootLayoutId, row: rows, column: null })
  }

  function addWidget(
    type: WidgetType,
    row: number,
    column: number = 0,
    layoutId: string = rootLayoutId,
  ) {
    if (data == null) {
      return null
    }

    const widget = createWidget(type)
    if (!insertWidget(widget, row, column, layoutId)) {
      return null
    }

    if (widgetInfos[type].options.opensSettingsWhenAdded) {
      settingsRequest = widget.id
    }

    return widget
  }

  let composition = $ref<WidgetComposition | null>(null)

  /** Open the widget composer on `placement` in this workspace. */
  function compose(placement: WidgetPlacement) {
    composition = { workspace: id, placement }
  }

  function closeComposer() {
    composition = null
  }

  /** Add what the composer built where it was opened.

  Refused, and the composer left open, when the destination layout cannot hold the widgets.
  Stale, and the composer closed, when the workspace or the layout it was opened on is gone.
  A widget picked by kind alone asks for its settings, and one built from data arrives
  configured.
  */
  function addComposed(widgets: Widget[], configure: boolean): WidgetCompositionResult {
    const destination = composition
    const layout = destination == null ? null : findLayout(destination.placement.layout)
    if (destination == null || destination.workspace !== id || layout == null) {
      composition = null
      return 'stale'
    }

    if (widgets.length === 0 || !arrangeAccepts(layout.arrange, widgets)) {
      return 'refused'
    }

    insertWidgetsAt(widgets, destination.placement)
    const [only] = widgets
    if (configure && only != null && widgets.length === 1) {
      if (widgetInfos[only.type].options.opensSettingsWhenAdded) {
        settingsRequest = only.id
      }
    }

    composition = null
    return 'added'
  }

  /** Whether `id` was just added and asks for its settings, answered once so a later remount or a
  copy of it never opens them again. */
  function takeSettingsRequest(id: string): boolean {
    if (settingsRequest !== id) {
      return false
    }

    settingsRequest = null
    return true
  }

  function deleteWidgets(ids: string[]) {
    if (data == null || ids.length === 0) {
      return
    }

    const removed = new Set(ids)

    // Every layout is searched since widgets are deleted by ID and carousel slides hold
    // widgets too.
    for (const layout of layoutRefs()) {
      const rows: WidgetRow[] = []
      let changed = false

      for (const row of layout.rows) {
        const remaining = row.widgets.filter((widget) => !removed.has(widget.id))
        if (remaining.length === row.widgets.length) {
          rows.push(row)
          continue
        }

        changed = true
        if (remaining.length === 0) {
          continue
        }

        resolveWidgetWidths(remaining)
        rows.push({ ...row, widgets: remaining })
      }

      if (changed) {
        layout.set(rows)
      }
    }
  }

  function deleteWidget(id: string) {
    deleteWidgets([id])
  }

  function getWidget(id: string) {
    for (const layout of layoutRefs()) {
      const found = layout.rows.flatMap((row) => row.widgets).find((widget) => widget.id === id)
      if (found != null) {
        return found
      }
    }

    return null
  }

  /** Put `replacement` where the widget named `id` stands, keeping its ID and width. */
  function replaceWidget(id: string, replacement: Widget) {
    for (const layout of layoutRefs()) {
      const existing = layout.rows.flatMap((row) => row.widgets).find((widget) => widget.id === id)
      if (existing == null) {
        continue
      }

      const kept: Widget = { ...replacement, id: existing.id, width: existing.width }
      layout.set(
        layout.rows.map((row) =>
          row.widgets.some((widget) => widget.id === id)
            ? { ...row, widgets: row.widgets.map((widget) => (widget.id === id ? kept : widget)) }
            : row,
        ),
      )

      return kept
    }

    return null
  }

  /** Group the widgets named by `ids` under a fresh widget of `type`, standing in their place. */
  function groupWidgets(
    ids: string[],
    type: PagesWidgetType,
    split: GroupSplit = 'widget',
    frameless: boolean = false,
  ) {
    if (data == null || ids.length === 0) {
      return null
    }

    // Grouping builds one holder in one layout, so widgets from several layouts have none to share.
    if (!canGroup(ids)) {
      return null
    }

    for (const layout of layoutRefs()) {
      const plan = planWidgetsGroup(layout.rows, ids, type, split, frameless)
      if (plan == null) {
        continue
      }

      // The holder takes a share of a row's width, which a flex layout has none of to give.
      if (!arrangeAccepts(layout.arrange, [plan.holder])) {
        return null
      }

      layout.set(plan.rows)

      // The holder stands in for what it took so it becomes the selection.
      selectionLayout = layout.id
      selection = [plan.holder.id]
      selectionAnchor = plan.holder.id

      return plan.holder
    }

    return null
  }

  /** Dissolve the pages widget named `id`, its pages' rows standing in its place. */
  function ungroupWidget(id: string) {
    if (data == null) {
      return
    }

    for (const layout of layoutRefs()) {
      const plan = planWidgetUngroup(layout.rows, id)
      if (plan == null) {
        continue
      }

      layout.set(plan.rows)

      // The released widgets become the selection.
      selectionLayout = layout.id
      selection = plan.released.map((widget) => widget.id)
      selectionAnchor = plan.released[plan.released.length - 1]?.id ?? null

      return
    }
  }

  function moveWidgets(moved: string[], placement: WidgetPlacement) {
    if (data == null) {
      return
    }

    const ids = outermost(moved)
    const refs = layoutRefs()
    const layouts = new Map(refs.map((layout) => [layout.id, layout.rows]))
    const widgets = widgetsIn(layouts)
    const destination = refs.find((layout) => layout.id === placement.layout) ?? null
    if (destination == null) {
      return
    }

    const moving = ids.map((id) => widgets.get(id)).filter((widget) => widget != null)
    if (!arrangeAccepts(destination.arrange, moving)) {
      return
    }

    // A group drop builds a section in place of a widget, which takes a share of a row's width.
    if (placement.group != null && destination.arrange !== 'rows') {
      return
    }

    if (destination.arrange === 'flex') {
      placement = flexPlacement(
        destination.rows.map((row) => ({
          ...row,
          widgets: row.widgets.filter((widget) => !ids.includes(widget.id)),
        })),
        placement,
      )
    }

    const plan = planWidgetsMove(layouts, ids, placement)
    if (plan == null) {
      return
    }

    // A drop that lands widgets back where they came from changes nothing so skip the rewrite
    // and the server edit.
    if (planIsCurrent(plan, layouts)) {
      return
    }

    for (const [widgetId, width] of Object.entries(plan.widths)) {
      const widget = widgets.get(widgetId)
      if (widget != null) {
        widget.width = width
      }
    }

    for (const created of plan.created ?? []) {
      widgets.set(created.id, created)
    }

    // The selection moves with the widgets so a widget dragged into a slide stays selected.
    if (selection.length > 0 && selection.every((id) => ids.includes(id))) {
      selectionLayout = placement.layout
    }

    for (const [layoutId, rows] of Object.entries(plan.layouts)) {
      const layout = refs.find((candidate) => candidate.id === layoutId) ?? null
      layout?.set(
        rows.map((row) => ({
          id: row.id,
          height: row.height,
          collapsed: row.collapsed,
          widgets: row.widgets
            .map((widgetId) => widgets.get(widgetId))
            .filter((widget) => widget != null),
        })),
      )
    }
  }

  // The selected widgets, held as IDs so a layout rebuilt underneath them keeps the selection. They
  // may come from several layouts, a holder together with what it holds included.
  let selection = $ref<string[]>([])

  // The layout being worked in, where a paste lands and a range extends. The last widget chosen on
  // its own sets it.
  let selectionLayout = $ref<string>(rootLayoutId)

  // The widget a range extends from, whichever one was last chosen on its own.
  let selectionAnchor = $ref<string | null>(null)

  function widgetOrder(layoutId: string = selectionLayout): string[] {
    const rows = layoutMap().get(layoutId) ?? []

    return rows.flatMap((row) => row.widgets.map((widget) => widget.id))
  }

  /** The layout holding each widget, by widget ID, in layout order. */
  function widgetLayouts(): Map<string, string> {
    return new Map(
      layoutRefs().flatMap((layout) =>
        layout.rows.flatMap((row) => row.widgets.map((widget) => [widget.id, layout.id] as const)),
      ),
    )
  }

  /** `ids` without any widget another of them holds, since moving or copying the holder already
  takes it along. */
  function outermost(ids: string[]): string[] {
    const layouts = widgetLayouts()
    const widgets = widgetsIn(layoutMap())
    const inside = layoutsWithin(
      ids.map((id) => widgets.get(id)).filter((widget) => widget != null),
    )

    return ids.filter((id) => {
      const layout = layouts.get(id)
      return layout != null && !inside.has(layout)
    })
  }

  /** Whether `ids` can be grouped: all in one layout, since a holder stands in one place. */
  function canGroup(ids: string[]): boolean {
    const layouts = widgetLayouts()
    return new Set(ids.map((id) => layouts.get(id))).size === 1
  }

  /** The rows holding a selected widget, across every layout, which a resize of one of them
  carries to the rest. */
  function selectedRows(): WidgetRow[] {
    return layoutRefs()
      .flatMap((layout) => layout.rows)
      .filter((row) => row.widgets.some((widget) => isSelected(widget.id)))
  }

  function isSelected(id: string) {
    return selection.includes(id)
  }

  function clearSelection() {
    selection = []
    selectionAnchor = null
  }

  /** Work in `layoutId` from now on, with nothing selected.

  Pressing an empty layout is how it becomes the paste target since it has no widget to select.
  */
  function focusLayout(layoutId: string) {
    selectionLayout = layoutId
    selection = []
    selectionAnchor = null
  }

  function selectWidget(id: string, mode: SelectMode = 'replace', layoutId: string = rootLayoutId) {
    if (mode === 'toggle') {
      selection = isSelected(id)
        ? selection.filter((current) => current !== id)
        : [...selection, id]
      selectionLayout = layoutId
      selectionAnchor = id
      return
    }

    // A range runs through one layout's order, so extending into another starts over there.
    if (mode === 'extend' && selectionAnchor != null && layoutId === selectionLayout) {
      const order = widgetOrder(layoutId)
      const from = order.indexOf(selectionAnchor)
      const to = order.indexOf(id)
      if (from !== -1 && to !== -1) {
        selection = order.slice(Math.min(from, to), Math.max(from, to) + 1)
        return
      }
    }

    selectionLayout = layoutId
    selection = [id]
    selectionAnchor = id
  }

  /** Select `ids` in place of the selection. */
  function selectWidgets(ids: string[]) {
    selection = [...new Set(ids)]

    const last = selection[selection.length - 1]
    if (last != null) {
      selectionLayout = widgetLayouts().get(last) ?? selectionLayout
    }

    selectionAnchor = last ?? null
  }
  /** The selection as text for the system clipboard, or null when nothing is selected. Widgets
  from several layouts come out as their rows in layout order. */
  function copySelection(): string | null {
    if (selection.length === 0) {
      return null
    }

    // A selected holder carries what it holds, which would otherwise be pasted twice.
    const copied = new Set(outermost(selection))
    const rows = layoutRefs()
      .flatMap((layout) => layout.rows)
      .map((row) => ({ ...row, widgets: row.widgets.filter((widget) => copied.has(widget.id)) }))
      .filter((row) => row.widgets.length > 0)

    return JSON.stringify({ ceres: 'widgets', rows } satisfies WidgetClipboard, null, 2)
  }

  /** Put the widgets `text` holds into the layout and select them.

  Returns how many landed, zero when the text is not a widget copy.
  */
  function pasteWidgets(text: string): number {
    // Pastes land in the layout being worked in, even when copied from another workspace.
    const layout = findLayout(selectionLayout) ?? findLayout(rootLayoutId)
    if (layout == null) {
      return 0
    }

    let parsed: unknown
    try {
      parsed = JSON.parse(text)
    } catch {
      return 0
    }

    const clipboard = WidgetClipboardModel.safeParse(parsed).data ?? null
    if (clipboard == null) {
      return 0
    }

    const pasted: WidgetRow[] = []
    for (const row of clipboard.rows) {
      // Fresh IDs so pasting twice creates two of everything.
      const widgets = row.widgets.map(withFreshIds)
      if (widgets.length === 0) {
        continue
      }

      resolveWidgetWidths(widgets)
      pasted.push({ id: v7(), height: row.height, collapsed: row.collapsed, widgets })
    }

    if (pasted.length === 0) {
      return 0
    }

    const widgets = pasted.flatMap((row) => row.widgets)
    if (!arrangeAccepts(layout.arrange, widgets)) {
      return 0
    }

    if (layout.arrange === 'flex') {
      // A flex layout's one row takes the paste after the last widget picked out in it.
      const row = layout.rows[0]
      const selected = row?.widgets.findLastIndex((widget) => isSelected(widget.id)) ?? -1
      const at = selected >= 0 ? selected + 1 : (row?.widgets.length ?? 0)
      insertWidgetsAt(widgets, { layout: layout.id, row: 0, column: row == null ? null : at })
    } else {
      // Landing under the selection puts a paste beside its source rather than at the end of the
      // workspace.
      let after = layout.rows.length
      for (const [index, row] of layout.rows.entries()) {
        if (row.widgets.some((widget) => isSelected(widget.id))) {
          after = index + 1
        }
      }

      const rows = [...layout.rows]
      rows.splice(after, 0, ...pasted)
      layout.set(rows)
    }

    selectionLayout = layout.id
    selection = widgets.map((widget) => widget.id)
    selectionAnchor = selection[selection.length - 1] ?? null

    return selection.length
  }

  // The selection follows what the layouts actually hold since deletion or undo can remove
  // selected widgets or the layout they were in.
  watchEffect(() => {
    const present = widgetLayouts()
    const kept = selection.filter((id) => present.has(id))
    if (kept.length !== selection.length) {
      selection = kept
      if (selectionAnchor != null && !present.has(selectionAnchor)) {
        selectionAnchor = null
      }
    }
  })

  function duplicateWidget(
    id: string,
    toRow: number,
    toColumn: number,
    layoutId: string = rootLayoutId,
  ) {
    const widget = getWidget(id)
    if (widget == null) {
      return null
    }

    const copy = withFreshIds(deepClone(widget))
    insertWidget(copy, toRow, toColumn, layoutId)
    return copy
  }

  /** Where a widget currently stands, or null when no layout holds it. */
  function positionOf(id: string): { layout: string; row: number; column: number } | null {
    for (const layout of layoutRefs()) {
      for (const [rowIndex, rowObject] of layout.rows.entries()) {
        const columnIndex = rowObject.widgets.findIndex((widget) => widget.id === id)
        if (columnIndex >= 0) {
          return { layout: layout.id, row: rowIndex, column: columnIndex }
        }
      }
    }

    return null
  }

  /** Duplicate every widget in `ids`, each copy landing directly after its original.

  Positions are looked up one duplicate at a time since each insertion shifts the columns
  after it.
  */
  function duplicateWidgets(ids: string[]) {
    for (const id of ids) {
      const position = positionOf(id)
      if (position != null) {
        duplicateWidget(id, position.row, position.column + 1, position.layout)
      }
    }
  }

  // Reload requests by widget ID, read into each widget's render key. Transient view state,
  // sized by the widgets of this one workspace and freed with the context.
  const reloadStamps = reactive(new Map<string, number>())

  function requestReload(ids: string[]) {
    for (const id of ids) {
      reloadStamps.set(id, (reloadStamps.get(id) ?? 0) + 1)
    }
  }

  function reloadStamp(id: string): number {
    return reloadStamps.get(id) ?? 0
  }

  watchEffect(() => {
    for (const layout of layoutRefs()) {
      if (layout.rows.some((row) => row.widgets.length === 0)) {
        layout.set(layout.rows.filter((row) => row.widgets.length > 0))
      }
    }
  })

  // A stored width can be broken, negative or with a total drifted off the row's span. Broken
  // rows are spread back over the full span so they never draw wider than the workspace.
  watchEffect(() => {
    for (const layout of layoutRefs()) {
      for (const row of layout.rows) {
        const widths = row.widgets.map((widget) => widget.width)
        const total = widths.reduce((sum, current) => sum + current, 0)
        if (
          widths.length > 0 &&
          (total !== widgetWidthSubdivisions || widths.some((width) => width <= 0))
        ) {
          const fixed = filledWidths(widths)
          for (const [index, widget] of row.widgets.entries()) {
            widget.width = fixed[index] ?? widget.width
          }
        }
      }
    }
  })

  async function afterFetch() {
    if (data == null) {
      // A switch can outrun the fetch, and seeding from the previous workspace here would
      // write its rows into this one's draft on the first edit. The workspace watcher below
      // seeds once the right fetch lands.
      if (workspace != null && workspace.id !== id) {
        return
      }

      // A failed fetch falls through to stored data, the same as there being no pending edit.
      let edit: WorkspaceEdit | null = null
      try {
        edit = await workspaces.getEdit(id)
      } catch {
        // Ignore.
      }

      if (edit != null && workspace != null && workspace.id !== id) {
        return
      }

      // `load` and the workspace watcher can both start a seeding for one fetch. Whichever lands
      // second would put the loaded copy over any edit made after the first.
      if (data != null) {
        return
      }

      data = edit?.data ?? deepClone(workspace?.data ?? null) ?? null
      dataId = data == null ? null : id
      draft.agree(data)

      // Seed the history with the loaded state so the first edit has something to undo back to.
      if (data != null) {
        history.reset(data)
      }
    }
  }

  // True while a workspace is being fetched and its working copy seeded so a host can tell an
  // empty context apart from one whose workspace does not exist.
  let loading = $ref(true)

  async function load() {
    await query.promise.value
    await afterFetch()
    loading = false
  }

  async function refresh() {
    await query.refetch()
    await workspaces.refresh()
    await afterFetch()
  }

  // The context follows its workspace ID so a host switching workspaces keeps its chrome
  // mounted. The working copy and history belong to the previous workspace so clear them first.
  watch(
    () => id,
    async () => {
      loading = true
      data = null
      dataId = null
      composition = null
      draft.agree(null)
      history.clear()
      await query.promise.value
      await afterFetch()
      if (data != null) {
        loading = false
      }
    },
  )

  // Seeds the working copy once the fetch for the current ID lands, covering a switch whose
  // promise still belonged to the previous workspace.
  watch(
    () => workspace,
    async () => {
      if (data == null && workspace != null && workspace.id === id) {
        await afterFetch()
        loading = false
      }
    },
  )

  return reactive({
    load,
    refresh,
    loading: computed(() => loading),
    name: computed(() => workspace?.name ?? null),
    scope: computed(() => scope),
    resolveAddress,
    resolveComponentAddress,
    resolveFilterAddress,
    isWithinScope,
    isBound: computed(() => isBound),
    owner: computed(() => workspace?.owner_id ?? null),
    isPrivate: computed(() => workspace?.owner_id != null),
    isEnginePlaced: computed(() => workspace?.scope.isEngine === true),
    originalData: computed(() => workspace?.data ?? null),
    data: computed(() => data),
    edited: computed(() => edited),
    canUndo: computed(() => history.canBack),
    canRedo: computed(() => history.canForward),
    undo,
    redo,
    delete: del,
    rename,
    update,
    save,
    revert,
    exportFile,
    getWidget,
    layouts: computed(() => layoutRefs()),
    insertWidget,
    insertWidgetsAt,
    appendWidgets,
    addWidget,
    takeSettingsRequest,
    composition: computed(() => composition),
    compositionArrange: computed(() =>
      composition == null ? null : (findLayout(composition.placement.layout)?.arrange ?? null),
    ),
    compose,
    closeComposer,
    addComposed,
    deleteWidget,
    deleteWidgets,
    moveWidgets,
    duplicateWidgets,
    positionOf,
    requestReload,
    reloadStamp,
    replaceWidget,
    groupWidgets,
    ungroupWidget,
    drag: null as Drag | null,
    selection: computed(() => selection),
    selectionLayout: computed(() => selectionLayout),
    /** The selected widgets a drag carries: those no other selected widget holds, since a holder
    carries what it holds along. */
    selectedWidgets: computed(() => {
      const carried = new Set(outermost(selection))

      return layoutRefs()
        .flatMap((layout) => layout.rows.flatMap((row) => row.widgets))
        .filter((widget) => carried.has(widget.id))
    }),
    isSelected,
    canGroup,
    selectedRows,
    selectWidget,
    selectWidgets,
    clearSelection,
    focusLayout,
    copySelection,
    pasteWidgets,
    // A workspace's access is its placement's, except a private workspace belongs to its owner
    // alone.
    canView: computed(() => {
      if (workspace == null) {
        return false
      }
      if (workspace.owner_id != null) {
        return workspace.owner_id === auth.user?.id
      }

      return access.canView(workspace.scope.toString())
    }),
    canEdit: computed(() => isWritable()),
    canManage: computed(() => isWritable()),
  })
}

export function provideWorkspace(id: MaybeRef<string>) {
  const context = createWorkspaceContext(id)
  provide(workspaceInjectionKey, context)
  return context
}

export function useWorkspace() {
  const workspace = inject(workspaceInjectionKey)
  if (workspace == null) {
    throw new Error('Workspace context not found.')
  }

  return workspace
}

export const useWorkspaces = defineStore('workspaces', () => {
  const navigation = useNavigation()
  const client = useClient()
  const consoleVersion = useConsoleVersion()
  const auth = useAuth()
  const notify = useNotify()

  function getUserId() {
    if (auth.user == null) {
      throw new Error('Not logged in.')
    }

    return auth.user.id
  }

  async function get(id: string) {
    return await client.get(`/api/workspaces/${id}`, {
      parse: WorkspaceModel,
    })
  }

  // Every workspace the caller may see. The server limits to viewable placements plus the
  // private workspaces they own.
  async function getAll() {
    return await client.get(`/api/workspaces`, {
      parse: z.array(WorkspaceModel),
    })
  }

  async function listScoped(scope: Address) {
    return await client.get(`/api/workspaces`, {
      parse: z.array(WorkspaceModel),
      query: {
        scope: scope.toString(),
      },
    })
  }

  const query = useQuery({
    queryKey: computed(() => ['workspaces', auth.user?.id]),
    queryFn: async () => {
      return { all: await getAll() }
    },
    enabled: computed(() => auth.user != null),
  })

  async function load() {
    await query.promise.value
  }

  async function refresh() {
    await query.refetch()
  }

  const allWorkspaces = $computed(
    () => new Map((query.data.value?.all ?? []).map((workspace) => [workspace.id, workspace])),
  )

  async function create(
    workspace?: Omit<WorkspaceInput, 'name'> & { name?: string },
  ): Promise<Workspace> {
    const prepared = WorkspaceModel.parse({ name: 'Workspace', ...workspace })
    const result = await client.post(`/api/workspaces`, {
      data: prepared,
      parse: WorkspaceModel,
    })
    await refresh()
    return result
  }

  async function update(id: string, data: Partial<Workspace>) {
    const result = await client.patch(`/api/workspaces/${id}`, {
      data: WorkspaceModel.partial().parse(data),
      parse: WorkspaceModel,
      timeout: saveTimeoutMs,
    })
    await refresh()
    return result
  }

  async function rename(id: string, name: string) {
    return await update(id, { name })
  }

  /** Show a workspace on the Workspaces page by naming it in the query.

  The Workspaces page reads the query and adds the workspace to its strip so a link, a sidebar
  click, and an action all arrive the same way. The workspace keeps its placement.
  */
  async function open(id: string) {
    await navigation.push({ path: '/', query: { [workspaceQueryKey]: id } })
  }

  /** Copy a link that opens workspaces on the page a placement belongs to.

  The query is read on arrival and removed from the bar so a shareable link exists only through
  this.
  */
  async function copyLink(placement: string, ids: string[]) {
    const path = placement === engineRoot ? '/' : `/components/${placement}`
    await copyText(navigation.link({ path, query: { [workspaceQueryKey]: ids } }))
    notify.success(ids.length > 1 ? 'Links copied to clipboard.' : 'Link copied to clipboard.')
  }

  async function del(id: string) {
    const result = await client.delete(`/api/workspaces/${id}`, {
      parse: WorkspaceModel,
    })
    notify.success('Workspace deleted.')
    await refresh()
    return result
  }

  /** This user's pending edit for `workspaceId`, null when none exists.

  Rethrows on any failure other than not-found, so a caller reconciling the edit against fresh
  data can tell "no edit" apart from "could not check."
  */
  async function getEdit(workspaceId: string) {
    if (auth.user == null) {
      return null
    }

    try {
      return await client.get(`/api/users/${auth.user.id}/workspace-edits/${workspaceId}`, {
        parse: WorkspaceEditModel,
      })
    } catch (error) {
      if (error instanceof Failure && error.error.type === 'not-found-error') {
        return null
      }

      throw error
    }
  }

  /** Write this user's draft of `workspaceId`, unless the engine is known to serve a newer
  console, whose workspace data this page could save only in part. Answers null when skipped. */
  async function assignEdit(workspaceId: string, data: WorkspaceData) {
    return await consoleVersion.unlessOutdated(() =>
      client.put(`/api/users/${getUserId()}/workspace-edits/${workspaceId}`, {
        data: {
          // `meta` is shared so an edit carries content only. Committing an edit must not restore
          // the tab order that was in force when the edit began.
          data: withoutMeta(data),
        },
        parse: WorkspaceEditModel,
        timeout: saveTimeoutMs,
      }),
    )
  }

  // Lets the component-scoped tab strip learn which workspaces still have unsaved edits
  // without loading each one's full context.
  async function getEdits(workspaceIds: string[]) {
    if (auth.user == null || workspaceIds.length === 0) {
      return []
    }

    return await client.get(`/api/users/${auth.user.id}/workspace-edits`, {
      parse: z.array(WorkspaceEditModel),
      query: {
        'workspace-id': workspaceIds,
      },
    })
  }

  async function discardEdit(workspaceId: string) {
    if (auth.user == null) {
      return null
    }

    try {
      await client.delete(`/api/users/${auth.user.id}/workspace-edits/${workspaceId}`, {
        parse: WorkspaceEditModel,
      })
    } catch {
      return null
    }
  }

  async function exportFile(workspaceOrId: string | WorkspaceInput) {
    const workspace = typeof workspaceOrId === 'string' ? await get(workspaceOrId) : workspaceOrId
    if (workspace == null) {
      notify.error('Workspace not found.')
      return
    }

    const json = JSON.stringify(
      {
        name: workspace.name,
        data: workspace.data,
      },
      null,
      2,
    )

    downloadFile(`${workspace.name}.workspace.json`, json)
  }

  /** Import exported workspace files, placing each one on `placement`. */
  async function importWorkspaces(
    files: Iterable<File>,
    placement?: { scope?: Address; owner_id?: string | null },
  ) {
    const imported: Workspace[] = []

    for (const file of files) {
      let parsed: unknown
      try {
        parsed = JSON.parse(await file.text())
      } catch {
        notify.error(`Import of '${file.name}' failed. Invalid JSON.`)
        continue
      }

      const { data: workspace, error } = WorkspaceModel.safeParse(parsed)
      if (error != null) {
        notify.error(`Import of '${file.name}' failed. Invalid workspace file. ${error.message}`)
        continue
      }

      // Only the name and contents travel so the import lands where the user dropped it.
      const created = await create({
        name: workspace.name,
        data: workspace.data,
        ...placement,
      })
      imported.push(created)
    }

    if (imported.length > 0) {
      notify.success(`${imported.length} workspace(s) imported successfully.`)
    }

    return imported
  }

  async function importFiles(placement?: { scope?: Address; owner_id?: string | null }) {
    const files = await selectFile({ multiple: true, accept: 'application/json' })
    if (files == null) {
      return null
    }

    return await importWorkspaces(files, placement)
  }

  return {
    load,
    refresh,
    all: computed(() => [...allWorkspaces.values()]),
    get,
    getAll,
    listScoped,
    create,
    rename,
    update,
    open,
    copyLink,
    delete: del,
    getEdit,
    getEdits,
    assignEdit,
    discardEdit,
    importFiles,
    importWorkspaces,
    exportFile,
  }
})
