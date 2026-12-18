<script lang="ts" setup>
import { useQueryClient } from '@tanstack/vue-query'
import { omit } from 'lodash-es'
import { computed } from 'vue'

import { useQuery } from '@/api/client'
import { useEngine } from '@/api/engine'
import type { Group } from '@/api/groups'
import type { UserCreate } from '@/api/users'
import { useDialogs } from '@/dialogs'
import { guard, NotFoundError } from '@/errors'
import { useForm } from '@/form'
import icons from '@/icons'
import { useNavigation } from '@/navigation'
import { useNotify } from '@/notify'
import { useValidate } from '@/validate'

const { id = null } = defineProps<{
  id?: string | null
}>()

const dialogs = useDialogs()
const navigation = useNavigation()
const notify = useNotify()
const validate = useValidate()
const engine = useEngine()
const queryClient = useQueryClient()

const isAccountPage = $computed(() => id != null && id === engine.auth.user?.id)

let isShowingPassword = $ref(false)

const user = id != null ? await engine.users.get(id) : null
if (user == null && id != null) {
  throw new NotFoundError('user', `User ID "${id}" does not exist.`)
}

const emptyUser: UserCreate = {
  username: '',
  email: '',
  password: '',
  disabled: false,
  admin: false,
}

const form = useForm({
  editing: user == null,
  data: emptyUser,
  validators: {
    username: validate.isUsername(
      'A username is required and can only contain letters, numbers or: ".-_".',
    ),
    email: validate.isEmail('A valid email address is required.'),
    password: user ? validate.accept() : validate.isNotEmpty('A password is required.'),
  },
  async onSubmit(data) {
    if (id == null) {
      const created = await guard(engine.users.create(data), {
        'already-exists-error': () => notify.error(`User "${data.username}" already exists.`),
      })

      notify.success(`User "${created.username}" created successfully.`)
      await navigation.go(`/users/${created.id}`)
      return
    }

    // Only an administrator may change what an account is allowed to be. The password has its own
    // dialog, so it never travels with the rest of the fields.
    const update = engine.auth.isAdmin
      ? omit(data, ['password'])
      : omit(data, ['password', 'admin', 'disabled'])
    const updated = await guard(engine.users.update(id, update), {
      'already-exists-error': () => notify.error(`User "${data.username}" already exists.`),
    })

    notify.success(
      isAccountPage
        ? 'Account updated successfully.'
        : `User "${updated.username}" updated successfully.`,
    )
    form.done(updated)

    if (isAccountPage) {
      void engine.auth.refresh()
    }
  },
})

form.load({ ...user })

const title = $computed(() => {
  if (isAccountPage) {
    return 'Account'
  }

  return user == null ? 'Create User' : form.data.username.trim() || user.username
})

const trail = isAccountPage ? [] : [{ label: 'Users', to: '/users' }]

const membershipsQuery =
  id != null
    ? useQuery({
        queryKey: computed(() => ['user-group-memberships', id]),
        queryFn: () => engine.groups.getMembershipsForUser(id),
      })
    : null

const allGroupsQuery =
  id != null
    ? useQuery({
        queryKey: ['all-groups'],
        queryFn: () => engine.groups.getAll(),
      })
    : null

const userGroupIds = $computed(
  () => new Set(membershipsQuery?.data.value?.map((membership) => membership.group_id) ?? []),
)

const userGroups = $computed(
  () => allGroupsQuery?.data.value?.filter((group) => userGroupIds.has(group.id)) ?? [],
)

let isAddingToGroup = $ref(false)

/** Group membership decides what a user inherits, so the permissions section has to be rebuilt
alongside the membership list. */
async function refreshMemberships() {
  await membershipsQuery?.refetch()
  await queryClient.invalidateQueries({ queryKey: ['user-inherited-permissions', id] })
}

async function addToGroup(group: Group) {
  if (id == null) {
    return
  }

  isAddingToGroup = false
  await guard(engine.groups.addUserToGroup(id, group.id), () => {
    notify.error('Failed to add user to group.')
  })
  notify.success(`Added to "${group.name}".`)
  await refreshMemberships()
}

function promptRemoveFromGroup(group: Group) {
  if (id == null) {
    return
  }

  dialogs
    .show({
      title: 'Remove from Group',
      message: `Remove this user from "${group.name}"?`,
      okLabel: 'Remove',
      okColor: 'error',
    })
    .onOk(async () => {
      await guard(engine.groups.removeUserFromGroup(id, group.id), () => {
        notify.error('Failed to remove user from group.')
      })
      notify.success(`Removed from "${group.name}".`)
      await refreshMemberships()
    })
}

function promptChangePassword() {
  if (user != null) {
    dialogs.changePassword(user.id)
  }
}

async function issueInvite() {
  if (user == null) {
    return
  }

  const issued = await guard(engine.users.inviteAgain(user.id), () => {
    notify.error('Failed to issue an invite link.')
  })
  dialogs.inviteUser(issued)
}

async function issueReset() {
  if (user == null) {
    return
  }

  const issued = await guard(engine.users.resetPassword(user.id), () => {
    notify.error('Failed to issue a reset link.')
  })
  dialogs.showPasswordReset(issued)
}

function promptDelete() {
  if (id == null || user == null) {
    return
  }

  dialogs.delete({ message: `Permanently delete user "${user.username}"?` }).onOk(async () => {
    await engine.users.delete(id)
    notify.success(`User "${user.username}" deleted successfully.`)
    await navigation.go('/users')
  })
}

async function logout() {
  await navigation.go('/')
  await engine.auth.logout()
  notify.success('You have signed out.', { icon: icons.logout })
}
</script>

<template>
  <c-card-page :title :trail>
    <form @submit.prevent="form.submit()">
      <div class="flex flex-col gap-3 p-3">
        <c-form-field
          :description="
            isAccountPage ? 'Your username, must be unique.' : `The user's unique username.`
          "
          label="Username"
        >
          <c-input
            v-model="form.data.username"
            class="w-full"
            :disabled="form.readonly"
            :icon="icons.user"
            :spellcheck="false"
          />
        </c-form-field>
        <c-form-field
          v-if="user == null"
          description="Pick an initial password they can use to sign in."
          label="Password"
        >
          <c-input
            v-model="form.data.password"
            class="w-full"
            :icon="icons.password"
            :type="isShowingPassword ? 'text' : 'password'"
          >
            <template #trailing>
              <c-button
                color="neutral"
                :icon="isShowingPassword ? icons.view : icons.locked"
                size="xs"
                variant="link"
                @click="isShowingPassword = !isShowingPassword"
              />
            </template>
          </c-input>
        </c-form-field>
        <c-form-field
          :description="
            isAccountPage
              ? 'The email address you can be reached at.'
              : 'The email address this user can be reached at.'
          "
          label="Email"
        >
          <c-input
            v-model="form.data.email"
            class="w-full"
            :disabled="form.readonly"
            :icon="icons.email"
            :spellcheck="false"
            type="email"
          />
        </c-form-field>
        <div v-if="engine.auth.isAdmin" class="flex gap-6">
          <c-tooltip text="Grant full access to every component and setting.">
            <c-switch v-model="form.data.admin" :disabled="form.readonly" label="Administrator" />
          </c-tooltip>
          <c-tooltip text="Temporarily disable login access.">
            <c-switch
              v-model="form.data.disabled"
              color="error"
              :disabled="form.readonly"
              label="Disabled"
            />
          </c-tooltip>
        </div>
      </div>
      <c-separator />
      <div class="flex items-center justify-end gap-2 p-3">
        <template v-if="user">
          <template v-if="form.state === 'viewing'">
            <c-button
              v-if="isAccountPage"
              color="error"
              :icon="icons.logout"
              label="Sign Out"
              size="sm"
              variant="soft"
              @click="logout"
            />
            <c-button
              v-if="engine.auth.isAdmin && !isAccountPage"
              color="error"
              :icon="icons.delete"
              label="Delete"
              size="sm"
              variant="soft"
              @click="promptDelete"
            />
            <div class="flex-1" />
            <c-tooltip
              v-if="engine.auth.isAdmin && !isAccountPage"
              text="Replace any invite with a link that sets this user's password once."
            >
              <c-button
                color="neutral"
                :icon="icons.invite"
                label="New Invite Link"
                size="sm"
                variant="outline"
                @click="issueInvite"
              />
            </c-tooltip>
            <c-tooltip
              v-if="engine.auth.isAdmin && !isAccountPage"
              text="Issue a link that sets a new password once, mailed when the engine sends mail."
            >
              <c-button
                color="neutral"
                :icon="icons.password"
                label="New Reset Link"
                size="sm"
                variant="outline"
                @click="issueReset"
              />
            </c-tooltip>
            <c-button
              v-if="engine.auth.isAdmin || isAccountPage"
              color="neutral"
              :icon="icons.password"
              label="Change Password"
              size="sm"
              variant="outline"
              @click="promptChangePassword"
            />
            <c-button :icon="icons.edit" label="Edit" size="sm" @click="form.edit()" />
          </template>
          <template v-else>
            <c-button
              color="neutral"
              :icon="icons.cancel"
              label="Cancel"
              size="sm"
              variant="outline"
              @click="form.discard()"
            />
            <c-button
              :disabled="form.validation !== 'valid'"
              :icon="icons.submit"
              label="Update"
              size="sm"
              @click="form.submit()"
            />
          </template>
        </template>
        <c-button
          v-else
          :disabled="form.validation !== 'valid'"
          :icon="icons.submit"
          label="Create"
          :loading="form.state === 'submitting'"
          size="sm"
          @click="form.submit()"
        />
      </div>
    </form>

    <template
      v-if="id != null && user != null && engine.auth.isAdmin && form.state !== 'editing'"
      #sections
    >
      <c-panel divided :title="`Groups (${userGroups.length})`">
        <template #actions>
          <c-popover
            v-model:open="isAddingToGroup"
            :content="{ side: 'bottom', align: 'end' }"
            :ui="{ content: 'w-[220px]' }"
          >
            <c-tooltip :content="{ side: 'left' }" text="Add to Group">
              <c-button
                aria-label="Add to Group"
                color="neutral"
                :icon="icons.add"
                size="xs"
                variant="ghost"
              />
            </c-tooltip>
            <template #content>
              <c-group-chooser
                empty="No groups available."
                :omit="(group: Group) => userGroupIds.has(group.id)"
                @select="addToGroup"
              />
            </template>
          </c-popover>
        </template>
        <c-list flush>
          <c-list-item v-for="group in userGroups" :key="group.id" :to="`/groups/${group.id}`">
            <span class="min-w-0 grow">
              <c-text class="block truncate" variant="body2">{{ group.name }}</c-text>
              <c-text v-if="group.description" class="block truncate" variant="description">
                {{ group.description }}
              </c-text>
            </span>
            <c-button
              aria-label="Remove from Group"
              color="error"
              :icon="icons.delete"
              size="xs"
              variant="ghost"
              @click.prevent="promptRemoveFromGroup(group)"
            />
          </c-list-item>
          <c-list-item v-if="userGroups.length === 0">
            <c-text class="text-muted block" variant="body2">No groups.</c-text>
          </c-list-item>
        </c-list>
      </c-panel>
      <c-permissions-section :subject-id="id" subject-type="user" />
    </template>
  </c-card-page>
</template>
