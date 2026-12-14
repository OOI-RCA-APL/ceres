<script lang="ts" setup>
import { createReusableTemplate } from '@vueuse/core'
import { isEqual } from 'lodash-es'
import { onMounted, useTemplateRef } from 'vue'

import { AddressSelector } from '@/api/address'
import { useEngine } from '@/api/engine'
import {
  choiceMatches,
  componentChoices,
  engineChoices,
  recordsChoices,
  type DataChoice,
} from '@/data-choices'
import { dataEntry, type DataEntry, type DataSource } from '@/data-sources'
import { useEngineSnapshot } from '@/engine-figures'
import icons from '@/icons'
import { particleFieldRef, particleSource, type ParticleFieldRef } from '@/particle-series'
import { useScopedAddresses } from '@/particle-types'
import { selectMode } from '@/row-selection'
import { useWorkspace } from '@/workspace'

/** A part of the picker, which a host leaves out where another of its own controls covers it. */
export type DataPickerGroup = 'particles' | 'records' | 'engine' | 'components'

const {
  address: pinnedAddress = null,
  groups = ['particles', 'records', 'engine', 'components'],
  selectionMode = 'toggle',
  single = false,
  accepts = () => null,
  collapseUnselected = false,
  maxHeight = 320,
  focusSearch = false,
} = defineProps<{
  /** Fixes the component choices to this one address rather than a workspace's scope. */
  address?: string | null
  groups?: readonly DataPickerGroup[]
  /** Whether choices toggle into `entries` with checkboxes or select as highlighted rows into
  `selection` for the host to act on. */
  selectionMode?: 'toggle' | 'highlight'
  /** Caps the highlight selection at one source, for hosts choosing a single value. */
  single?: boolean
  /** Why the host cannot take `source`, or `null` when it can. A refused choice that is not
  already chosen shows disabled with the reason. */
  accepts?: (source: DataSource) => string | null
  /** Starts each group collapsed unless it holds a chosen source. */
  collapseUnselected?: boolean
  /** The tallest the picker grows before it scrolls, in pixels. */
  maxHeight?: number
  /** Puts the cursor in the search box as the picker mounts, for a host opening on an empty
  choice. */
  focusSearch?: boolean
}>()

/** The sources toggle mode marks as on, each a widget entry the picker adds and removes. */
let entries = $(defineModel<DataEntry[]>('entries', { default: () => [] }))

/** The sources highlight mode has selected, in the order they were chosen. */
let selection = $(defineModel<DataSource[]>('selection', { default: () => [] }))

const engine = useEngine()
const workspace = pinnedAddress == null ? useWorkspace() : null
const snapshot = useEngineSnapshot()
const addresses = $(useScopedAddresses(() => pinnedAddress).addresses)

let search = $ref('')

const normalizedSearch = $computed(() => search.trim().toLowerCase())

/** `source` with a workspace-relative address resolved, so a stored source compares equal to the
choice it was made from. */
function resolved(source: DataSource): DataSource {
  if (workspace == null) {
    return source
  }

  switch (source.kind) {
    case 'particle': {
      const address = workspace.resolveAddress(source.address)
      return address == null
        ? source
        : { ...source, address: new AddressSelector(address.toString()) }
    }

    case 'component': {
      const address = workspace.resolveComponentAddress(source.address)
      return address == null ? source : { ...source, address: address.toString() }
    }

    default:
      return source
  }
}

const chosen = $computed<DataSource[]>(() =>
  (selectionMode === 'toggle' ? entries.map((entry) => entry.source) : selection).map(resolved),
)

function isChosen(source: DataSource): boolean {
  return chosen.some((current) => isEqual(current, source))
}

/** Why `choice` cannot be chosen now. A chosen one can always be put back. */
function blockedReason(source: DataSource): string | null {
  return isChosen(source) ? null : accepts(source)
}

// Every particle field shares one unit group, so whether any further field is accepted is one
// question the tree answers for all its rows.
const particleBlockedReason = $computed(() =>
  accepts({
    kind: 'particle',
    address: null,
    type: null,
    field: null,
    connection: { kind: 'all' },
  }),
)

/** The tree's toggles, which add and remove particle entries and leave the others alone. */
const particleEntries = $computed<DataEntry[]>({
  get: () => entries,
  set: (value) => (entries = value),
})

const particleSelection = $computed<ParticleFieldRef[]>({
  get: () =>
    chosen.flatMap((source) =>
      source.kind === 'particle' ? (particleFieldRef(source) ?? []) : [],
    ),
  set: (refs) => {
    const particles = refs.map(particleSource)
    selection = single
      ? particles.slice(0, 1)
      : [...particles, ...selection.filter((source) => source.kind !== 'particle')]
  },
})

function toggle(choice: DataChoice, value: boolean) {
  if (!value) {
    entries = entries.filter((entry) => !isEqual(resolved(entry.source), choice.source))
    return
  }

  if (!isChosen(choice.source)) {
    entries = [...entries, dataEntry(choice.source)]
  }
}

function onChoiceClick(choice: DataChoice, event: MouseEvent) {
  if (selectionMode === 'toggle' || blockedReason(choice.source) != null) {
    return
  }

  if (single || selectMode(event) === 'replace') {
    selection = [choice.source]
    return
  }

  selection = isChosen(choice.source)
    ? selection.filter((source) => !isEqual(resolved(source), choice.source))
    : [...selection, choice.source]
}

type ChoiceGroup = { key: string; title: string; choices: DataChoice[] }

const choiceGroups = $computed<ChoiceGroup[]>(() => {
  const all: ChoiceGroup[] = []
  if (groups.includes('records')) {
    all.push({ key: 'records', title: 'Records', choices: recordsChoices() })
  }

  if (groups.includes('engine')) {
    all.push({
      key: 'engine',
      title: 'Engine',
      choices: engineChoices(snapshot.value?.metrics ?? null),
    })
  }

  return all.map((group) => ({
    ...group,
    choices: group.choices.filter((choice) => choiceMatches(choice, normalizedSearch)),
  }))
})

/** One group per component in scope, each with what it did. */
const componentGroups = $computed<ChoiceGroup[]>(() => {
  if (!groups.includes('components')) {
    return []
  }

  return addresses.flatMap((address) => {
    const component = engine.components.get(address.toString())
    if (component == null) {
      return []
    }

    const choices = componentChoices(component).filter((choice) =>
      choiceMatches(choice, normalizedSearch),
    )
    return choices.length === 0
      ? []
      : [{ key: address.toString(), title: address.toString(), choices }]
  })
})

/** Every component choice the search leaves, for the group header that holds them all. */
const componentChoicesShown = $computed(() => componentGroups.flatMap((group) => group.choices))

/** Groups the user opened or closed, by key, over the default. */
let opened = $ref<Record<string, boolean>>({})

/** Whether a group shows its rows. A search opens every group it matched, and otherwise a group
holding a chosen source starts open where unchosen ones start closed. */
function isOpen(key: string, choices: readonly DataChoice[]): boolean {
  if (normalizedSearch !== '') {
    return true
  }

  return opened[key] ?? (!collapseUnselected || choices.some((choice) => isChosen(choice.source)))
}

function flip(key: string, choices: readonly DataChoice[]) {
  opened = { ...opened, [key]: !isOpen(key, choices) }
}

const particlesOpen = $computed(() => normalizedSearch !== '' || (opened.particles ?? true))

const nothingMatches = $computed(
  () =>
    !groups.includes('particles') &&
    choiceGroups.every((group) => group.choices.length === 0) &&
    componentGroups.length === 0,
)

const [DefineChoices, ReuseChoices] = createReusableTemplate<{ choices: DataChoice[] }>()

const searchInput = useTemplateRef<HTMLInputElement>('searchInput')

// Focused as the picker mounts, ahead of a hosting dialog's own first focus, which leaves focus
// where it already sits inside the dialog.
onMounted(() => {
  if (focusSearch) {
    searchInput.value?.focus()
  }
})
</script>

<template>
  <define-choices v-slot="{ choices }">
    <c-tooltip
      v-for="choice in choices"
      :key="choice.key"
      :disabled="blockedReason(choice.source) == null"
      :text="blockedReason(choice.source) ?? ''"
    >
      <div
        :class="[
          'hover:bg-hover flex min-h-6 items-center gap-2 rounded-sm px-1 select-none',
          blockedReason(choice.source) != null && 'opacity-55',
          // Neutral rather than a semantic color, so the highlight never fights the text.
          selectionMode === 'highlight' && isChosen(choice.source) && 'bg-selected',
        ]"
        data-data-choice
        @click="onChoiceClick(choice, $event)"
        @mousedown="(event: MouseEvent) => event.shiftKey && event.preventDefault()"
      >
        <c-checkbox
          v-if="selectionMode === 'toggle'"
          :disabled="blockedReason(choice.source) != null"
          :model-value="isChosen(choice.source)"
          size="xs"
          @click.stop
          @update:model-value="(value) => toggle(choice, Boolean(value))"
        />
        <div class="flex min-w-0 grow items-baseline gap-2 whitespace-nowrap">
          <c-text :class="isChosen(choice.source) && 'text-primary'" inline variant="body3">
            {{ choice.title }}
          </c-text>
          <c-text v-if="choice.detail != null" class="text-muted truncate" inline variant="mono-sm">
            {{ choice.detail }}
          </c-text>
        </div>
      </div>
    </c-tooltip>
  </define-choices>

  <div class="border-default rounded-md border">
    <div class="flex items-center gap-2 px-2">
      <c-icon class="text-muted shrink-0" :name="icons.search" size="14" />
      <input
        ref="searchInput"
        v-model="search"
        aria-label="Search Data"
        class="h-7 w-full bg-transparent text-xs outline-none"
        placeholder="Search"
        spellcheck="false"
        type="text"
      />
      <c-button
        v-if="search !== ''"
        color="neutral"
        :icon="icons.clear"
        size="xs"
        square
        variant="ghost"
        @click="search = ''"
      />
    </div>
    <c-separator />
    <div class="overflow-y-auto py-1" :style="{ maxHeight: `${maxHeight}px` }">
      <template v-if="groups.includes('particles')">
        <button
          class="hover:bg-hover flex w-full items-center gap-1 px-2 py-0.5 text-left"
          type="button"
          @click="opened = { ...opened, particles: !particlesOpen }"
        >
          <c-icon
            class="text-muted shrink-0 transition-transform"
            :class="particlesOpen && 'rotate-90'"
            :name="icons.chevronRight"
            size="14"
          />
          <c-text variant="th">Particles</c-text>
        </button>
        <div v-if="particlesOpen" class="pl-3">
          <c-particle-data-picker
            v-if="selectionMode === 'toggle'"
            v-model="particleEntries"
            :address="pinnedAddress"
            :blocked-reason="particleBlockedReason"
            :collapse-unselected="collapseUnselected"
            :search="normalizedSearch"
          />
          <c-particle-data-picker
            v-else
            v-model:selected="particleSelection"
            :address="pinnedAddress"
            :collapse-unselected="collapseUnselected"
            :search="normalizedSearch"
            selection-mode="highlight"
            :single="single"
          />
        </div>
      </template>
      <template v-for="group in choiceGroups" :key="group.key">
        <template v-if="group.choices.length > 0">
          <button
            class="hover:bg-hover flex w-full items-center gap-1 px-2 py-0.5 text-left"
            type="button"
            @click="flip(group.key, group.choices)"
          >
            <c-icon
              class="text-muted shrink-0 transition-transform"
              :class="isOpen(group.key, group.choices) && 'rotate-90'"
              :name="icons.chevronRight"
              size="14"
            />
            <c-text variant="th">{{ group.title }}</c-text>
          </button>
          <div v-if="isOpen(group.key, group.choices)" class="pl-5">
            <reuse-choices :choices="group.choices" />
          </div>
        </template>
      </template>
      <template v-if="componentGroups.length > 0">
        <button
          class="hover:bg-hover flex w-full items-center gap-1 px-2 py-0.5 text-left"
          type="button"
          @click="flip('components', componentChoicesShown)"
        >
          <c-icon
            class="text-muted shrink-0 transition-transform"
            :class="isOpen('components', componentChoicesShown) && 'rotate-90'"
            :name="icons.chevronRight"
            size="14"
          />
          <c-text variant="th">Components</c-text>
        </button>
        <template v-if="isOpen('components', componentChoicesShown)">
          <!-- A pinned component is the only one, so its address would only repeat the host. -->
          <div v-if="pinnedAddress != null" class="pl-5">
            <reuse-choices :choices="componentChoicesShown" />
          </div>
          <div v-for="group in componentGroups" v-else :key="group.key" class="pl-3">
            <button
              class="hover:bg-hover flex w-full items-center gap-1 px-2 py-0.5 text-left"
              type="button"
              @click="flip(group.key, group.choices)"
            >
              <c-icon
                class="text-muted shrink-0 transition-transform"
                :class="isOpen(group.key, group.choices) && 'rotate-90'"
                :name="icons.chevronRight"
                size="14"
              />
              <c-text variant="mono-sm">{{ group.title }}</c-text>
            </button>
            <div v-if="isOpen(group.key, group.choices)" class="pl-5">
              <reuse-choices :choices="group.choices" />
            </div>
          </div>
        </template>
      </template>
      <div v-if="nothingMatches" class="px-2 py-1">
        <c-text variant="description">No matching data.</c-text>
      </div>
    </div>
  </div>
</template>
