<script lang="ts" setup>
import type { DropdownMenuItem } from '@nuxt/ui'
import { startCase } from 'lodash-es'
import { nextTick, useTemplateRef } from 'vue'
import { stringify } from 'yaml'

import { useAccess } from '@/api/access'
import { Address } from '@/api/address'
import { isButtonProcedure, procedureNamespace } from '@/api/components'
import { useEngine } from '@/api/engine'
import { isError } from '@/api/shared'
import { type ColorVariant, monochromeClasses, semanticColor } from '@/colors'
import icons from '@/icons'
import { useModifiers } from '@/modifiers'
import { useNotify } from '@/notify'
import { rememberArguments } from '@/procedure-arguments'
import { isEmptyObjectSchema, useSchemaForm } from '@/schema-form'
import { displayDuration, useTime, utc } from '@/time'
import type { Datetime } from '@/time'
import { afterMenuCloses, deepClone, highlight } from '@/utilities'
import type { Plain } from '@/utilities'
import { useWorkspace } from '@/workspace'
import type { ButtonWidget } from '@/workspace'

const { widget } = defineProps<{
  widget: ButtonWidget
}>()

const emit = defineEmits<{
  /** A press on the button, which the workspace takes as the start of a drag once it travels. */
  press: [event: MouseEvent]
}>()

const access = useAccess()
const engine = useEngine()
const notify = useNotify()
const time = useTime()
const workspace = useWorkspace()

const resolvedAddress = $computed(() => {
  const resolved = workspace.resolveAddress(widget.address)
  return resolved == null ? null : Address.parse(resolved)
})

// What pressing runs, an action or a query returning a value. A query returning a file or a stream
// has nowhere to show here so it counts as missing.
const procedure = $computed(() => {
  if (resolvedAddress == null || widget.action == null) {
    return null
  }

  const found = engine.components.getProcedure(resolvedAddress, widget.action)
  return found != null && isButtonProcedure(found) ? found : null
})

const isQuery = $computed(() => procedure?.type === 'query')
const kind = $computed(() => (isQuery ? 'Query' : 'Action'))

// The full path of what pressing runs, written the way an address is. The popup only opens once
// there is a procedure to run so the parts are there to name.
const procedurePath = $computed(
  () => `${resolvedAddress}::${procedureNamespace(procedure)}::${widget.action}`,
)

const canOperate = $computed(
  () => resolvedAddress != null && access.canOperate(resolvedAddress.toString()),
)

// A fresh button holds no action yet so pressing it opens the settings that give it one. An unset
// address is the workspace's own component, so it is the resolved one that must be there.
const isConfigured = $computed(() => resolvedAddress != null && widget.action != null)

const color = $computed(() => semanticColor(widget.color))

const variant = $computed<ColorVariant>(() => {
  if (widget.styling === 'flat') {
    return 'ghost'
  }
  if (widget.styling === 'outlined') {
    return 'outline'
  }

  return 'solid'
})

const monochrome = $computed(() => monochromeClasses(widget.color, variant))

let isRunning = $ref(false)
let isShowingArguments = $ref(false)
const control = useTemplateRef<HTMLDivElement>('control')
let isShowingSettings = $ref(false)
let isShowingMenu = $ref(false)

// What the last run of a query returned. Shown under the form while the arguments popup is open,
// otherwise in a popup of its own that offers to run the query again.
let output = $ref<{
  value: unknown
  arguments: string | null
  sentAt: Datetime
  receivedAt: Datetime
} | null>(null)
let isShowingOutput = $ref(false)

// The arguments are edited on a copy of what the button holds so a popup opened and dismissed
// leaves the button exactly as it was found. They are kept on submitting or on locking, which are
// the two ways a user says the arguments are the ones they meant.
let draft: unknown = $ref({})

const held = {
  value: () => draft as Plain,
  onUpdate: (value: unknown) => {
    draft = value
  },
}

const form = useSchemaForm({
  ...held,
  schema: () => procedure?.arguments.json_schema ?? { type: 'object', properties: {} },
  title: 'Arguments',
  // The popup stays put while the procedure runs, with the button and the "Execute" control both
  // showing the wait so what was pressed and what it is doing stay in view together.
  async onSubmit(values: unknown) {
    keepArguments(values)
    await run(values)
  },
})

/** Hold the arguments on the button and remember them for its procedure across the console. */
function keepArguments(values: unknown) {
  widget.arguments = deepClone(values) as Record<string, unknown>
  if (resolvedAddress != null && widget.action != null) {
    rememberArguments(resolvedAddress, widget.action, values)
  }
}

/** Whether the procedure takes arguments, which decides whether pressing opens a popup.

Read off the schema rather than the form since the form holds a stale copy from the last time
the popup was open.
*/
const takesArguments = $computed(() => !isEmptyObjectSchema(form.getSchema([])))

/** The arguments a press runs with without asking, none for a procedure that takes none. */
function heldArguments() {
  return takesArguments ? deepClone(widget.arguments) : {}
}

/** Whether pressing opens something rather than running there and then. */
const opensDialog = $computed(() => (takesArguments && !widget.locked) || widget.confirm)

const named = $computed(
  () =>
    widget.name.trim() ||
    (widget.action != null ? startCase(widget.action) : '') ||
    (widget.address != null ? String(widget.address) : 'Button'),
)

// A button is renamed on the bar the way a tab is, the field offered under shift and made real by
// clicking into it. Renaming touches only the label so the action underneath keeps its own name.
const { shift: shiftHeld, command: commandHeld } = useModifiers()
let isLabelHovered = $ref(false)
let isEditingLabel = $ref(false)
const isLabelOffered = $computed(() => isEditingLabel || (shiftHeld.value && isLabelHovered))

function renameButton(name: string) {
  widget.name = name
}

// Resolves the open confirmation with the user's answer, which continues or stops the run.
let answerConfirm = $ref<((confirmed: boolean) => void) | null>(null)

// The arguments the confirmed run would send, highlighted for the dialog, or null with none.
let confirmingArguments = $ref<string | null>(null)

/** Arguments as highlighted YAML, or null when there are none to show. */
function highlightedArguments(values: unknown) {
  const hasArguments =
    values != null && typeof values === 'object' && Object.keys(values).length > 0
  return hasArguments ? highlight(stringify(values), 'yaml') : null
}

function askConfirm(values: unknown): Promise<boolean> {
  confirmingArguments = highlightedArguments(values)

  return new Promise((resolve) => {
    answerConfirm = resolve
  })
}

function confirmWith(confirmed: boolean) {
  answerConfirm?.(confirmed)
  answerConfirm = null
}

// The controller of the call in flight, held so a cancel can reach it. Aborting the request
// cancels the action since the server cancels a call whose client disconnects.
let running = $ref<AbortController | null>(null)

/** One toast that follows the whole run.

It carries the running time and an "Abort" for as long as the action runs, then settles into how
the run ended and leaves on the timeout that severity earns.
*/
function createRunToast(controller: AbortController) {
  const startedAt = time.now.valueOf()
  const elapsed = () => displayDuration((time.now.valueOf() - startedAt) / 1000, { short: true })

  // No icon while it runs. A toast cannot spin one, and a still ring reads as a progress bar
  // stuck at the same place, against a run whose length is not known anyway.
  const toast = notify.open({
    title: procedurePath,
    description: elapsed(),
    color: 'primary',
    actions: [{ label: 'Abort', color: 'neutral', onClick: () => controller.abort() }],
  })

  const ticker = setInterval(() => toast.update({ description: elapsed() }), 1000)

  function settle(color: 'success' | 'neutral' | 'error', title: string, duration: number) {
    clearInterval(ticker)
    toast.update({
      title,
      description: elapsed(),
      color,
      icon: color === 'error' ? icons.cancel : icons.confirm,
      actions: [],
      duration,
    })
  }

  return {
    succeeded: () => settle('success', `${kind} "${widget.action}" succeeded.`, 3000),
    canceled: () => settle('neutral', `${kind} "${widget.action}" was canceled.`, 3000),
    failed: (detail: string) =>
      settle('error', `${kind} "${widget.action}" failed. ${detail}`, 8000),
  }
}

async function run(values: unknown) {
  if (!canOperate || resolvedAddress == null || widget.action == null || procedure == null) {
    return
  }

  if (widget.confirm && !(await askConfirm(values))) {
    return
  }

  const controller = new AbortController()
  running = controller
  const toast = createRunToast(controller)

  try {
    isRunning = true
    const sentAt = utc()
    const result = await engine.components.call(
      resolvedAddress,
      widget.action,
      values as Record<string, unknown>,
      { signal: controller.signal },
    )

    if (isError(result)) {
      toast.failed(JSON.stringify(result))
    } else {
      toast.succeeded()
      if (isQuery) {
        output = {
          value: result,
          arguments: highlightedArguments(values),
          sentAt,
          receivedAt: utc(),
        }
        isShowingOutput = !isShowingArguments
      }
    }
  } catch (error) {
    // Asked for so not a failure. Anything else is one and stays thrown.
    if (!controller.signal.aborted) {
      toast.failed(String(error))
      throw error
    }

    toast.canceled()
  } finally {
    isRunning = false
    running = null
  }
}

async function showArguments() {
  draft = deepClone(widget.arguments)
  output = null
  isShowingArguments = true

  // The form reads the copy it was just handed, and anything left over from an action that has
  // since changed shape is not worth carrying into a field that cannot hold it.
  await nextTick()
  if (!form.isValid) {
    form.reset()
  }
}

/** Open the arguments from a menu, once that menu has finished closing.

A menu hands focus back to its own trigger as it goes, and the popup reads focus landing outside
itself as a click away, so opening any sooner closes it in the same breath.
*/
function showArgumentsFromMenu() {
  afterMenuCloses(() => void showArguments())
}

// While the action runs, "Cancel" cancels the action. At rest it closes the popup, which is all
// there is left to back out of.
function onCancel() {
  if (running != null) {
    running.abort()
    return
  }

  isShowingArguments = false
}

function onPress(event: MouseEvent) {
  // A locked button runs without ever opening the popup so the button itself is the one cancel
  // surface every flow has. Pressing it while the action runs aborts the action.
  if (running != null) {
    running.abort()
    return
  }

  // Shift is asking for the rename, the same as it does on a tab.
  if (event.shiftKey) {
    isEditingLabel = true
    return
  }

  // Command or control picks the button out among the workspace's widgets instead.
  if (event.metaKey || event.ctrlKey) {
    return
  }

  if (!isConfigured) {
    isShowingSettings = true
    return
  }

  if (!canOperate || procedure == null) {
    return
  }

  if (takesArguments && !widget.locked) {
    void showArguments()
    return
  }

  void run(heldArguments())
}

/** Keep the arguments as they stand and stop asking for them, or start asking again.

Locking keeps what the popup is holding since those are the arguments the button will go on
running with and there is nowhere left to say so once it stops asking. Unlocking keeps them too,
as the ones it will offer next time. The popup stays open either way so the choice can be
reconsidered where it was made.
*/
function toggleLock() {
  keepArguments(draft)
  widget.locked = !widget.locked
}

/** Add a fresh button beside this one, `offset` places past its own. */
function addButton(offset: number) {
  const position = workspace.positionOf(widget.id)
  if (position != null) {
    workspace.addWidget('button', position.row, position.column + offset, position.layout)
  }
}

const menuItems = $computed<DropdownMenuItem[][]>(() => [
  [
    { label: 'Settings', icon: icons.settings, onSelect: () => (isShowingSettings = true) },
    {
      label: 'Arguments',
      icon: icons.edit,
      disabled: !takesArguments,
      onSelect: showArgumentsFromMenu,
    },
    {
      label: 'Duplicate',
      icon: icons.duplicate,
      onSelect: () => workspace.duplicateWidgets([widget.id]),
    },
    { label: 'Add Button Before', icon: icons.add, onSelect: () => addButton(0) },
    { label: 'Add Button After', icon: icons.add, onSelect: () => addButton(1) },
  ],
  [
    {
      label: 'Delete',
      icon: icons.delete,
      kbds: ['backspace'],
      onSelect: () => workspace.deleteWidgets([widget.id]),
    },
  ],
])

const tooltip = $computed(() => {
  if (isRunning) {
    return 'Press to Abort'
  }
  if (!isConfigured) {
    return 'Button is not configured. Press to configure.'
  }
  if (procedure == null) {
    return `Button procedure ${resolvedAddress}::${widget.action} not found.`
  }

  return widget.tooltip ?? null
})
</script>

<template>
  <!-- A button is a bare widget, carrying the widget's menu itself, and the press that opens it
  stops here so a layout around it never opens one of its own. -->
  <c-context-menu :items="menuItems" @update:open="(value: boolean) => (isShowingMenu = value)">
    <!-- Named, since the flex layout around this one is a group too and the dots answer only to
    their own button being pointed at. -->
    <div ref="control" class="group/control relative inline-flex" @contextmenu.stop>
      <c-tooltip :disabled="tooltip == null" :text="tooltip ?? ''">
        <!-- The default cursor under Command or Control says the click picks the button out
          rather than running it. -->
        <c-button
          :class="[monochrome, commandHeld && 'cursor-default!']"
          :color="color"
          :disabled="isConfigured && (!canOperate || procedure == null)"
          size="sm"
          :variant="variant"
          @click="onPress"
          @mousedown="(event: MouseEvent) => emit('press', event)"
        >
          <!-- Drawn beside the label rather than through the button's own loading state, which
            swallows the press that is the abort. -->
          <c-icon v-if="isRunning" class="animate-spin" :name="icons.loading" size="14" />
          <span @pointerenter="isLabelHovered = true" @pointerleave="isLabelHovered = false">
            <c-inline-name-edit
              :claim="isEditingLabel"
              :editing="isLabelOffered"
              :name="named"
              @rename="renameButton"
              @update:editing="(value: boolean) => (isEditingLabel = value)"
            />
          </span>
          <!-- The chevron is how a control says it asks something before it acts, whether what
            it opens is the arguments or the question of whether to go ahead at all. -->
          <c-icon v-if="opensDialog" class="-mr-1 opacity-80" :name="icons.chevronDown" size="14" />
        </c-button>
      </c-tooltip>
      <!-- The arguments are asked for where the button is rather than in the middle of the
      screen, so the thing being run stays in view beside the form that runs it. Anchored rather
      than wrapping the button, since a wrapping trigger opens it on every press, locked or not. -->
      <c-popover
        v-model:open="isShowingArguments"
        :reference="control ?? undefined"
        :ui="{ content: 'w-[420px] max-w-[90vw]' }"
      >
        <template #content>
          <div class="p-2">
            <div class="mb-2 flex flex-nowrap items-center gap-1">
              <c-text class="grow" variant="mono-sm">{{ procedurePath }}</c-text>
              <c-tooltip
                :text="widget.confirm ? 'Confirm Dialog Enabled' : 'Confirm Dialog Disabled'"
              >
                <c-button
                  :color="widget.confirm ? 'primary' : 'warning'"
                  :icon="icons.confirmDialog"
                  size="xs"
                  variant="ghost"
                  @click="widget.confirm = !widget.confirm"
                />
              </c-tooltip>
              <!-- Locked runs with one less look at the arguments, which is the riskier state,
              so it is the one that carries the warning color. -->
              <c-tooltip :text="widget.locked ? 'Arguments Locked' : 'Arguments Unlocked'">
                <c-button
                  :color="widget.locked ? 'warning' : 'primary'"
                  :icon="widget.locked ? icons.locked : icons.unlocked"
                  size="xs"
                  variant="ghost"
                  @click="toggleLock"
                />
              </c-tooltip>
            </div>
            <div class="border-default mb-2 rounded-md border p-2">
              <c-schema-form :form />
            </div>
            <!-- The label says what backing out means right now, closing the popup at rest and
            aborting the action once one is in flight. -->
            <c-schema-form-controls
              :cancel-label="running != null ? 'Abort' : 'Cancel'"
              :form
              @cancel="onCancel"
            />
            <c-procedure-output
              v-if="output != null"
              class="mt-2"
              :received-at="output.receivedAt"
              :sent-at="output.sentAt"
              :value="output.value"
            />
          </div>
        </template>
      </c-popover>
      <c-dropdown-menu :items="menuItems">
        <!-- The dots wait just under the button rather than beside or over it, so a bar of
        buttons is a bar of buttons and arranging one costs no room until it is reached for. The
        short clipped box trims the icon's empty top so the dots sit close without covering it. -->
        <c-button
          :class="[
            'absolute top-full left-1/2 z-1 h-2.5 min-h-0 -translate-x-1/2 overflow-hidden',
            'px-[3px] py-0',
            'opacity-0 transition-opacity duration-150',
            'group-hover/control:opacity-50 hover:opacity-100! focus:opacity-100!',
            isShowingMenu && 'opacity-100!',
          ]"
          :icon="icons.more"
          size="xs"
          variant="link"
        />
      </c-dropdown-menu>
    </div>
  </c-context-menu>
  <c-modal
    v-model:open="isShowingSettings"
    title="Button"
    :ui="{ content: 'w-[400px] max-w-[90vw]' }"
  >
    <template #body>
      <c-workspace-widget-button-settings :widget />
    </template>
    <template #footer>
      <c-button
        block
        color="primary"
        label="Done"
        variant="ghost"
        @click="isShowingSettings = false"
      />
    </template>
  </c-modal>
  <c-modal
    v-model:open="isShowingOutput"
    :description="procedurePath"
    :title="named"
    :ui="{
      content: 'w-[480px] max-w-[90vw]',
      header: 'px-4 py-3 sm:px-4',
      description: 'font-mono text-[11px]',
      body: 'p-4 sm:p-4',
      footer: 'px-4 py-3 sm:px-4',
    }"
  >
    <template #body>
      <template v-if="output?.arguments != null">
        <c-text class="mb-1 block" variant="th">Arguments</c-text>
        <!-- eslint-disable vue/no-v-html -->
        <!-- prettier-ignore -->
        <pre
          class="m-0 mb-3 max-h-40 overflow-auto px-2 text-[12px] leading-normal"
        ><code v-html="output.arguments" /></pre>
        <!-- eslint-enable vue/no-v-html -->
      </template>
      <c-procedure-output
        v-if="output != null"
        :received-at="output.receivedAt"
        :sent-at="output.sentAt"
        :value="output.value"
      />
    </template>
    <template #footer>
      <div class="grid w-full grid-cols-2 gap-2">
        <c-button
          block
          color="primary"
          :icon="icons.refresh"
          label="Run Again"
          :loading="isRunning"
          @click="run(heldArguments())"
        />
        <c-button block label="Close" variant="ghost" @click="isShowingOutput = false" />
      </div>
    </template>
  </c-modal>
  <c-modal
    :open="answerConfirm != null"
    :title="`Execute ${widget.action}?`"
    :ui="{ content: 'w-[360px] max-w-[90vw]' }"
    @update:open="confirmWith(false)"
  >
    <template #body>
      <c-text variant="description">
        This executes {{ widget.action }} on {{ resolvedAddress }}.
      </c-text>
      <pre
        v-if="confirmingArguments != null"
        class="m-0 mt-2 max-h-60 overflow-auto text-[12px] leading-normal"
      ><!-- eslint-disable-line vue/no-v-html --><code v-html="confirmingArguments" /></pre>
    </template>
    <template #footer>
      <div class="grid w-full grid-cols-2 gap-2">
        <c-button block color="primary" label="Execute" @click="confirmWith(true)" />
        <c-button block label="Cancel" variant="ghost" @click="confirmWith(false)" />
      </div>
    </template>
  </c-modal>
</template>
