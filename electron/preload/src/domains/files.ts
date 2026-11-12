import { ipcRenderer, type IpcRendererEvent } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type DirectoryListing,
  type FileSearchResult,
  type WorkspaceDiff,
  type WorkspaceFileContent,
  type WorkspaceFileWriteResult,
  type WorkspaceFilesChange,
  type WorkspaceWatchResult,
  type WorkspaceFolder,
  type WorkspaceStatus,
  type WorktreeSweep,
} from '@adamant/shared'

export const filesApi: Pick<
  AdamantApi,
  | 'getWorkspaceFolder'
  | 'getWorkspaceStatus'
  | 'getWorkspaceDiff'
  | 'listWorkspaceDirectory'
  | 'searchWorkspaceFiles'
  | 'readWorkspaceFile'
  | 'writeWorkspaceFile'
  | 'watchWorkspaceFolder'
  | 'unwatchWorkspaceFolder'
  | 'onWorkspaceFilesChanged'
  | 'createWorkspaceDirectory'
  | 'moveWorkspacePath'
  | 'trashWorkspacePath'
  | 'revealWorkspaceFile'
  | 'getWorktreeSweep'
> = {
  getWorkspaceFolder: (path) =>
    ipcRenderer.invoke(IpcChannel.WorkspaceFolderGet, path) as Promise<WorkspaceFolder>,
  getWorkspaceStatus: (folder) =>
    ipcRenderer.invoke(IpcChannel.WorkspaceStatusGet, folder) as Promise<WorkspaceStatus>,
  getWorkspaceDiff: (request) =>
    ipcRenderer.invoke(IpcChannel.WorkspaceDiffGet, {
      folder: request.folder,
      scope: request.scope,
      path: request.path,
    }) as Promise<WorkspaceDiff>,
  listWorkspaceDirectory: (folder, directory) =>
    ipcRenderer.invoke(
      IpcChannel.WorkspaceDirectoryList,
      folder,
      directory,
    ) as Promise<DirectoryListing>,
  searchWorkspaceFiles: (folder, query) =>
    ipcRenderer.invoke(IpcChannel.WorkspaceFilesSearch, folder, query) as Promise<FileSearchResult>,
  readWorkspaceFile: (folder, path) =>
    ipcRenderer.invoke(IpcChannel.WorkspaceFileRead, folder, path) as Promise<WorkspaceFileContent>,
  writeWorkspaceFile: (request) =>
    ipcRenderer.invoke(IpcChannel.WorkspaceFileWrite, {
      folder: request.folder,
      path: request.path,
      text: request.text,
      expectedRevision: request.expectedRevision,
    }) as Promise<WorkspaceFileWriteResult>,
  watchWorkspaceFolder: (folder) =>
    ipcRenderer.invoke(IpcChannel.WorkspaceWatch, folder) as Promise<WorkspaceWatchResult>,
  unwatchWorkspaceFolder: (folder) => ipcRenderer.send(IpcChannel.WorkspaceUnwatch, folder),
  onWorkspaceFilesChanged: (callback) => {
    const listener = (_event: IpcRendererEvent, change: WorkspaceFilesChange) => callback(change)
    ipcRenderer.on(IpcChannel.WorkspaceFilesChanged, listener)
    return () => ipcRenderer.removeListener(IpcChannel.WorkspaceFilesChanged, listener)
  },
  createWorkspaceDirectory: (folder, path) =>
    ipcRenderer.invoke(IpcChannel.WorkspaceDirectoryCreate, folder, path) as Promise<void>,
  moveWorkspacePath: (folder, from, to) =>
    ipcRenderer.invoke(IpcChannel.WorkspacePathMove, folder, from, to) as Promise<void>,
  trashWorkspacePath: (folder, path) =>
    ipcRenderer.invoke(IpcChannel.WorkspacePathTrash, folder, path) as Promise<void>,
  revealWorkspaceFile: (folder, path) =>
    ipcRenderer.invoke(IpcChannel.WorkspaceFileReveal, folder, path) as Promise<void>,
  getWorktreeSweep: () => ipcRenderer.invoke(IpcChannel.WorktreeSweepGet) as Promise<WorktreeSweep>,
}
