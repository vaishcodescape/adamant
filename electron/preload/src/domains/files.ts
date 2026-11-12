import { ipcRenderer } from 'electron'
import {
  IpcChannel,
  type AdamantApi,
  type DirectoryListing,
  type FileSearchResult,
  type WorkspaceDiff,
  type WorkspaceFileContent,
  type WorkspaceFileWriteResult,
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
  revealWorkspaceFile: (folder, path) =>
    ipcRenderer.invoke(IpcChannel.WorkspaceFileReveal, folder, path) as Promise<void>,
  getWorktreeSweep: () => ipcRenderer.invoke(IpcChannel.WorktreeSweepGet) as Promise<WorktreeSweep>,
}
