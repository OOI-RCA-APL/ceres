import { defineStore } from 'pinia'

import type { ReloadPlan } from '@/api/reload'
import type { IssuedUserInvite, IssuedUserPasswordReset } from '@/api/users'
import CConfirmDialog, { type ConfirmDialogProps } from '@/components/base/c-confirm-dialog.vue'
import CAddToWorkspaceDialog, {
  type AddToWorkspaceDialogProps,
} from '@/components/c-add-to-workspace-dialog.vue'
import CChangePasswordDialog from '@/components/c-change-password-dialog.vue'
import CExportRunDialog, { type ExportRunDialogProps } from '@/components/c-export-run-dialog.vue'
import CFileInfoDialog, { type FileInfoDialogProps } from '@/components/c-file-info-dialog.vue'
import CFileNameDialog, { type FileNameDialogProps } from '@/components/c-file-name-dialog.vue'
import CFilePlaceDialog, { type FilePlaceDialogProps } from '@/components/c-file-place-dialog.vue'
import CFilterGroupDialog from '@/components/c-filter-group-dialog.vue'
import CPlaybackDialog, { type PlaybackDialogProps } from '@/components/c-playback-dialog.vue'
import CReloadDialog from '@/components/c-reload-dialog.vue'
import CUserInviteDialog from '@/components/c-user-invite-dialog.vue'
import CUserResetDialog from '@/components/c-user-reset-dialog.vue'
import CWorkspaceDialog from '@/components/c-workspace-dialog.vue'
import CWorkspaceMoveDialog, {
  type WorkspaceMove,
  type WorkspaceMoveDialogProps,
} from '@/components/c-workspace-move-dialog.vue'
import CWorkspaceTransferDialog from '@/components/c-workspace-transfer-dialog.vue'
import type { Workspace, WorkspaceData } from '@/workspace'

export type Dialogs = ReturnType<typeof useDialogs>

/** Follow-up hooks for an opened dialog. A close payload of `false` counts as a cancel, and
anything else lands in `onOk`. */
export type DialogHandle<TPayload = boolean> = {
  onOk(handler: (payload: Exclude<TPayload, false>) => unknown): DialogHandle<TPayload>
  onCancel(handler: () => unknown): DialogHandle<TPayload>
}

/** The payload `handle` closes with, `false` for a cancel. */
export function answer<TPayload>(handle: DialogHandle<TPayload>): Promise<TPayload | false> {
  return new Promise((resolve) => handle.onOk(resolve).onCancel(() => resolve(false)))
}

export const useDialogs = defineStore('dialogs', () => {
  const overlay = useOverlay()
  const confirmDialog = overlay.create(CConfirmDialog)
  const workspaceDialog = overlay.create(CWorkspaceDialog)
  const workspaceTransferDialog = overlay.create(CWorkspaceTransferDialog)
  const workspaceMoveDialog = overlay.create(CWorkspaceMoveDialog)
  const changePasswordDialog = overlay.create(CChangePasswordDialog)
  const filterGroupDialog = overlay.create(CFilterGroupDialog)
  const fileNameDialog = overlay.create(CFileNameDialog)
  const fileInfoDialog = overlay.create(CFileInfoDialog)
  const filePlaceDialog = overlay.create(CFilePlaceDialog)
  const exportRunDialog = overlay.create(CExportRunDialog)
  const playbackDialog = overlay.create(CPlaybackDialog)
  const reloadDialog = overlay.create(CReloadDialog)
  const addToWorkspaceDialog = overlay.create(CAddToWorkspaceDialog)
  const userInviteDialog = overlay.create(CUserInviteDialog)
  const userResetDialog = overlay.create(CUserResetDialog)

  function handleOf<TPayload>(result: Promise<TPayload>): DialogHandle<TPayload> {
    const handle: DialogHandle<TPayload> = {
      onOk(handler) {
        void result.then((payload) => {
          if (payload !== false) {
            handler(payload as Exclude<TPayload, false>)
          }
        })
        return handle
      },
      onCancel(handler) {
        void result.then((payload) => {
          if (payload === false) {
            handler()
          }
        })
        return handle
      },
    }
    return handle
  }

  function show(options: ConfirmDialogProps): DialogHandle<boolean> {
    return handleOf(confirmDialog.open(options).result)
  }

  return {
    show,
    confirm: (options: ConfirmDialogProps) => show({ title: 'Confirm', ...options }),
    delete: (options: ConfirmDialogProps) =>
      show({
        title: 'Confirm Deletion',
        okLabel: 'Delete',
        okColor: 'error',
        ...options,
      }),
    /** Ask for a range and start a run of an exporter over it. Resolves with the run's ID. */
    runExporter: (props: ExportRunDialogProps) =>
      handleOf(exportRunDialog.open(props).result) as DialogHandle<string | false>,
    /** Ask for a range and level and start a playback of a component. Resolves with its ID. */
    playBack: (props: PlaybackDialogProps) =>
      handleOf(playbackDialog.open(props).result) as DialogHandle<string | false>,
    /** Preview a reload of the configuration file, apply it on confirmation and show what it
    did. Resolves with the applied plan. */
    reload: () => handleOf(reloadDialog.open().result) as DialogHandle<ReloadPlan | false>,
    changePassword: (userId: string) => handleOf(changePasswordDialog.open({ userId }).result),
    /** Invite a new user and show their link, or show the link of an invite already issued.
    Resolves once a user was invited. */
    inviteUser: (issued?: IssuedUserInvite) => handleOf(userInviteDialog.open({ issued }).result),
    /** Show the link of a password reset just issued. */
    showPasswordReset: (issued: IssuedUserPasswordReset) =>
      handleOf(userResetDialog.open({ issued }).result),
    /** Ask how two filter chips dropped onto each other should be joined. Resolves with the
    operator.
    */
    groupFilters: (labels: [string, string]) => handleOf(filterGroupDialog.open({ labels }).result),
    /** Ask for the name of a file browser entry. Resolves with the trimmed text. */
    fileName: (props: FileNameDialogProps) =>
      handleOf(fileNameDialog.open(props).result) as DialogHandle<string | false>,
    /** Ask for a folder and move or copy file browser entries into it. Resolves with where each
    entry went, by name. */
    placeFiles: (props: FilePlaceDialogProps) =>
      handleOf(filePlaceDialog.open(props).result) as DialogHandle<
        ReadonlyMap<string, string[]> | false
      >,
    /** Describe a file browser entry. */
    fileInfo: (props: FileInfoDialogProps) => handleOf(fileInfoDialog.open(props).result),
    /** Create a workspace on `scope`. `isPrivate` presets the choice for a caller that already
    knows which kind is wanted, such as one adding to a named group.
    */
    createWorkspace: (scope?: string, isPrivate?: boolean) =>
      handleOf(workspaceDialog.open({ action: 'create', scope, isPrivate }).result) as DialogHandle<
        Workspace | false
      >,
    /** Ask whether to move or copy a workspace between shared and private. Resolves with the
    chosen mode.
    */
    transferWorkspace: (workspace: Workspace, to: 'shared' | 'private', canMove: boolean) =>
      handleOf(workspaceTransferDialog.open({ workspace, to, canMove }).result),
    /** Ask where a workspace goes and whether it moves there or is copied. */
    moveWorkspace: (props: WorkspaceMoveDialogProps) =>
      handleOf(workspaceMoveDialog.open(props).result) as DialogHandle<WorkspaceMove | false>,
    /** Ask which workspace the given widgets go into. Resolves with it. */
    addToWorkspace: (widgets: AddToWorkspaceDialogProps['widgets']) =>
      handleOf(addToWorkspaceDialog.open({ widgets }).result) as DialogHandle<Workspace | false>,
    workspaceSettings: (workspaceId: string) =>
      handleOf(workspaceDialog.open({ workspaceId, action: 'view' }).result),
    duplicateWorkspace: (workspaceId: string, data?: WorkspaceData) =>
      handleOf(
        workspaceDialog.open({ workspaceId, action: 'duplicate', data }).result,
      ) as DialogHandle<Workspace | false>,
  }
})
