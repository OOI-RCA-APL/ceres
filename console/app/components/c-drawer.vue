<script lang="ts" setup>
import type { DropdownMenuItem } from '@nuxt/ui'

import { useEngine } from '@/api/engine'
import type { User } from '@/api/users'
import constants from '@/constants'
import { useDialogs } from '@/dialogs'
import { isOnPathTo, useDrawer } from '@/drawer'
import { guard } from '@/errors'
import icons from '@/icons'
import { useNavigation } from '@/navigation'
import { useNotify } from '@/notify'
import { usePreferences } from '@/preferences'

const engine = useEngine()
const drawer = useDrawer()
const navigation = useNavigation()
const notify = useNotify()
const dialogs = useDialogs()
const preferences = usePreferences()
const isDevelopment = import.meta.dev

// Narrows the tree to what answers it, keeping the path down to each match. Held here rather than
// persisted, since a filter is a question being asked now and not a preference.
let componentFilter = $ref('')

// Which top level component the open one is in, or below. The tree's own rows work this out for
// their children, and this is the same answer for the header, which the tree hangs from.
const activeTopLevelIndex = $computed(() => {
  const active = navigation.component
  if (active == null) {
    return -1
  }

  return engine.components.topLevel.findIndex((component) =>
    isOnPathTo(active, component.address.toString()),
  )
})

// What the header reports. Components that answer the filter rather than rows left showing, since
// a parent kept only to carry a matching child is a path to an answer and not one itself.
const matchingComponents = $computed(() => {
  const text = componentFilter.trim().toLowerCase()
  if (text === '') {
    return engine.components.all.length
  }

  return engine.components.all.filter((component) =>
    component.address.toString().toLowerCase().includes(text),
  ).length
})

const isDeveloperMode = $computed(() => isDevelopment && preferences.isDeveloperModeEnabled)

void engine.auth.loadFeatures()

// Everything only an administrator may do, gathered behind the one entry that says so rather
// than standing along the foot of the drawer beside what anyone can reach.
const adminItems = $computed<DropdownMenuItem[][]>(() => [
  [
    { label: 'Users', icon: icons.user, to: '/users' },
    { label: 'Groups', icon: icons.group, to: '/groups' },
  ],
  [{ label: 'Reload Configuration', icon: icons.configuration, onSelect: promptReload }],
  // Standing apart from the rest, since becoming someone else changes what every other entry
  // here would do.
  ...(canImpersonate
    ? [
        [
          {
            label: 'Impersonate',
            icon: icons.impersonate,
            slot: 'impersonate',
            onSelect: (event: Event) => {
              // Held open, since choosing who to become happens after this menu would close.
              event.preventDefault()
              isChoosingIdentity = true
            },
          },
        ],
      ]
    : []),
])

const developerItems = $computed<DropdownMenuItem[][]>(() => [
  [
    {
      label: 'Clear Local Storage',
      icon: icons.clearLocalStorage,
      onSelect: clearLocalStorage,
    },
    {
      label: 'Schema Form Playground',
      icon: icons.json,
      to: '/developer/schema-form-playground',
    },
  ],
  [
    { label: 'Base Components', icon: icons.baseComponents, to: '/developer/components' },
    { label: 'Theme', icon: icons.palette, to: '/developer/theme' },
  ],
])

function clearLocalStorage() {
  dialogs
    .show({
      title: 'Clear Local Storage',
      message:
        'This will clear all saved UI state, form state and settings for this site from your ' +
        'local browser.',
      okLabel: 'Clear',
    })
    .onOk(() => {
      window.localStorage.clear()
      notify.success('Local storage cleared successfully.', { icon: icons.clearLocalStorage })
    })
}

function promptReload() {
  dialogs.reload()
}

// The engine decides whether impersonation exists at all, and only an administrator may do it.
const canImpersonate = $computed(() => engine.auth.canImpersonate && engine.auth.isAdmin)

let isChoosingIdentity = $ref(false)

// Everything the console shows is filtered by who the caller is, so the access map, the workspace
// list and the current page all have to be rebuilt around the new identity.
async function adoptIdentity(change: Promise<unknown>) {
  await guard(change, () => notify.error('Failed to change user.'))
  await engine.access.refresh()
  await engine.workspaces.refresh()
  await navigation.enforceAccess(engine.auth.user)
  navigation.reload()
}

async function impersonate(userId: string) {
  isChoosingIdentity = false
  await adoptIdentity(engine.auth.impersonate(userId))
}

async function stopImpersonating() {
  await adoptIdentity(engine.auth.stopImpersonating())
}

const rowClass = 'hover:bg-hover flex w-full cursor-pointer items-center gap-3 px-3 text-sm h-row'
</script>

<template>
  <!-- The drawer does not clip, since the resize handle sits on its right edge. The tree below
  scrolls on its own. -->
  <aside class="bg-shell border-default flex flex-col border-r">
    <!-- Drawn by the edge it sits on rather than by the handle, whose own line would stack
    against that border in a color the theme does not decide. It sits on the border, the drawer's
    last px, so its grip centers there. -->
    <c-resize-handle
      v-model="drawer.width"
      class="absolute top-0 z-10"
      direction="horizontal"
      :max="600"
      :min="250"
      :style="{ left: `${drawer.width - 1}px` }"
      visibility="hidden"
    />
    <!-- The project's own row, the height of every page bar so the rule under both runs as one. -->
    <div class="flex h-row flex-none items-center gap-2 px-2">
      <c-button
        aria-label="Toggle Drawer"
        color="neutral"
        :icon="icons.drawer"
        size="sm"
        variant="ghost"
        @click="drawer.toggle()"
      />
      <nuxt-link class="flex min-w-0 items-center gap-2" to="/">
        <img alt="" class="size-5" src="/favicon.svg" />
        <c-text class="truncate" inline variant="title2">
          {{ engine.config.console.title ?? constants.defaultTitle }}
        </c-text>
      </nuxt-link>
    </div>
    <c-separator />
    <div class="grow overflow-y-auto">
      <!-- A workspace row dropped here is made global, the same as one dropped on a component
      below is associated with it. -->
      <nuxt-link
        :class="rowClass"
        data-workspace-drop-placement="~"
        exact-active-class="bg-selected text-primary"
        to="/"
      >
        <c-icon class="size-5" :name="icons.workspace" />
        <span>Workspaces</span>
      </nuxt-link>
      <nuxt-link
        v-if="engine.auth.user != null"
        active-class="bg-selected text-primary"
        :class="rowClass"
        to="/files"
      >
        <c-icon class="size-5" :name="icons.files" />
        <span>Files</span>
      </nuxt-link>
      <nuxt-link
        v-if="engine.auth.isAdmin"
        active-class="bg-selected text-primary"
        :class="rowClass"
        to="/engine"
      >
        <c-icon class="size-5" :name="icons.engine" />
        <span>Engine</span>
      </nuxt-link>
      <template v-if="engine.auth.isViewer && engine.components.topLevel.length > 0">
        <c-drawer-components-header
          v-model:filter="componentFilter"
          :count="matchingComponents"
          :on-path="activeTopLevelIndex >= 0"
        />
        <c-drawer-component
          v-for="(component, index) in engine.components.topLevel"
          :key="component.address.toString()"
          :active-after-me="activeTopLevelIndex > index"
          :address="component.address"
          :component
          :filter="componentFilter"
          :has-following-sibling="index < engine.components.topLevel.length - 1"
        />
      </template>
    </div>

    <c-separator />
    <div class="flex-none">
      <c-dropdown-menu
        v-if="engine.auth.isAdmin"
        :content="{ side: 'right', align: 'start' }"
        :items="adminItems"
      >
        <div :class="rowClass">
          <c-icon class="size-5" :name="icons.admin" />
          <span class="grow text-left">Admin</span>
          <c-icon class="size-5" :name="icons.menuRight" />
        </div>
        <template #impersonate>
          <c-tooltip :content="{ side: 'right' }" text="Intended for development.">
            <span class="grow text-left">Impersonate</span>
          </c-tooltip>
        </template>
      </c-dropdown-menu>

      <!-- Choosing who to become outlives the menu it is started from, so it stands on its own
      rather than inside a panel that closes on the way to it. -->
      <c-modal v-model:open="isChoosingIdentity" title="Impersonate">
        <template #body>
          <c-user-chooser
            empty="No other users to impersonate."
            :omit="(user: User) => user.id === engine.auth.user?.id"
            @select="(user: User) => impersonate(user.id)"
          />
        </template>
      </c-modal>

      <nuxt-link active-class="bg-selected text-primary" :class="rowClass" to="/preferences">
        <c-icon class="size-5" :name="icons.preferences" />
        <span class="grow text-left">Preferences</span>
      </nuxt-link>

      <!-- Everything here is a development tool, which the engine warns should only be turned on
      while developing. So the whole section follows the one switch that says whether these are
      wanted, rather than a menu that stays put while emptying out. -->
      <template v-if="isDeveloperMode">
        <c-separator />
        <c-dropdown-menu :content="{ side: 'right', align: 'end' }" :items="developerItems">
          <div :class="rowClass">
            <c-icon class="size-5" :name="icons.developer" />
            <span class="grow text-left">Developer</span>
            <c-icon class="size-5" :name="icons.menuRight" />
          </div>
        </c-dropdown-menu>
      </template>

      <!-- Impersonating is a state the whole console is in, so getting back out of it stays at the
      top level rather than inside the menu that started it. -->
      <template v-if="engine.auth.isImpersonating">
        <c-separator />
        <button :class="rowClass" @click="stopImpersonating">
          <c-icon class="text-warning size-5" :name="icons.viewer" />
          <span class="grow text-left">
            Impersonating {{ engine.auth.user?.username }}
            <c-text variant="description">Return to your own account.</c-text>
          </span>
        </button>
      </template>

      <c-separator />
      <nuxt-link :class="rowClass" :to="engine.auth.user == null ? '/login' : '/account'">
        <c-icon class="size-5" :name="icons.user" />
        <span class="grow text-left">
          {{ engine.auth.user != null ? engine.auth.user.username : 'Login' }}
        </span>
        <c-tooltip
          v-if="engine.auth.user?.admin"
          text="You are logged in with administrative access."
        >
          <c-badge color="primary" :icon="icons.admin" size="sm">Admin</c-badge>
        </c-tooltip>
      </nuxt-link>
    </div>
  </aside>
</template>
