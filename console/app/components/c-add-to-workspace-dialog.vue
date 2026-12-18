<script lang="ts" setup>
import { useAccess } from '@/api/access'
import { engineRoot } from '@/api/address'
import { useAuth } from '@/api/auth'
import { useDialogs } from '@/dialogs'
import icons from '@/icons'
import { isWorkspaceWritable, type Widget, type Workspace } from '@/workspace'

export type AddToWorkspaceDialogProps = {
  /** What lands in the chosen workspace, named in the title. */
  widgets: Widget[]
}

const { widgets } = defineProps<AddToWorkspaceDialogProps>()

/** Closes with the workspace that takes the widgets, or `false` for a cancel. */
const emit = defineEmits<{ close: [Workspace | false] }>()

const access = useAccess()
const auth = useAuth()
const dialogs = useDialogs()

const title = $computed(() => {
  const [only] = widgets
  return only != null && widgets.length === 1
    ? `Add "${only.name}" to Workspace`
    : 'Add to Workspace'
})

// The server holds the same rule, this only says so before the click.
function isReadOnly(workspace: Workspace) {
  return !isWorkspaceWritable(
    workspace,
    auth.user?.id,
    access.canManage(workspace.scope.toString()),
  )
}

function create() {
  dialogs.createWorkspace(engineRoot).onOk((created) => emit('close', created))
}
</script>

<template>
  <c-modal
    :title
    :ui="{ content: 'w-[520px] max-w-[95vw]' }"
    @update:open="(value: boolean) => value || emit('close', false)"
  >
    <template #body>
      <c-workspace-chooser
        class="rounded-md border border-default"
        create-label="New Workspace"
        :disable="isReadOnly"
        empty="There are no workspaces you can see."
        @create="create"
        @select="(chosen: Workspace) => emit('close', chosen)"
      />
    </template>
    <template #footer>
      <c-button
        block
        color="neutral"
        :icon="icons.cancel"
        label="Cancel"
        variant="soft"
        @click="emit('close', false)"
      />
    </template>
  </c-modal>
</template>
