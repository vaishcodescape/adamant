import { isAbsolute } from 'node:path'
import { ipcMain } from 'electron'
import { handle } from './handle'
import {
  IpcChannel,
  WORKSPACE_FILE_WRITE_MAX_BYTES,
  type DiffScope,
  type WorkspaceDiffRequest,
  type GitHunkRequest,
  type WorkspaceFileWrite,
} from '@adamant/desktop-contract'
import {
  getWorkspaceDiff,
  getWorkspaceFolder,
  getWorkspaceStatus,
  getWorktreeSweep,
  listWorkspaceDirectory,
  readWorkspaceFile,
  revealWorkspaceFile,
  searchWorkspaceFiles,
} from '../workspace-files'
import { writeWorkspaceFile } from '../workspace-file-writes'
import {
  createWorkspaceDirectory,
  moveWorkspacePath,
  trashWorkspacePath,
} from '../workspace-file-ops'
import { unwatchWorkspaceFolder, watchWorkspaceFolder } from '../workspace-watcher'
import {
  applyWorkspaceHunk,
  commitWorkspace,
  listWorkspaceBranches,
  stageWorkspacePaths,
  switchWorkspaceBranch,
  unstageWorkspacePaths,
  undoWorkspaceChanges,
} from '../workspace-git'
import { isRevision } from '../workspace-file-write-rules.mjs'

const MAX_PATH_LENGTH = 4096
const MAX_QUERY_LENGTH = 200

// The renderer is untrusted: these only settle the shape. Whether a folder is one main will read
// from, and whether a path stays inside it, is decided in workspace-files.ts against the saved
// folder list, what git reports and where the path really leads.
function folderArgument(value: unknown): string {
  if (
    typeof value !== 'string' ||
    value.length === 0 ||
    value.length > MAX_PATH_LENGTH ||
    value.includes('\0') ||
    !isAbsolute(value)
  ) {
    throw new Error('Invalid folder')
  }
  return value
}

/** A path inside a folder. `allowEmpty` is for a directory, where '' names the folder itself. */
function relativeArgument(value: unknown, allowEmpty: boolean): string {
  if (
    typeof value !== 'string' ||
    (value.length === 0 && !allowEmpty) ||
    value.length > MAX_PATH_LENGTH ||
    value.includes('\0')
  ) {
    throw new Error('Invalid path')
  }
  return value
}

function queryArgument(value: unknown): string {
  if (typeof value !== 'string' || value.length > MAX_QUERY_LENGTH) {
    throw new Error('Invalid search')
  }
  return value
}

function scopeArgument(value: unknown): DiffScope {
  if (value !== 'staged' && value !== 'unstaged') throw new Error('Invalid diff request')
  return value
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

function diffRequest(value: unknown): WorkspaceDiffRequest {
  if (!isObject(value)) throw new Error('Invalid diff request')
  return {
    folder: folderArgument(value.folder),
    scope: scopeArgument(value.scope),
    path: value.path === null ? null : relativeArgument(value.path, false),
  }
}

/** A save: its text is bounded by characters here and by bytes again in main's writer. */
function writeRequest(value: unknown): WorkspaceFileWrite {
  if (!isObject(value)) throw new Error('Invalid save')
  if (typeof value.text !== 'string' || value.text.length > WORKSPACE_FILE_WRITE_MAX_BYTES) {
    throw new Error('Invalid save')
  }
  const expected = value.expectedRevision
  if (expected !== null && !isRevision(expected)) throw new Error('Invalid save')
  return {
    folder: folderArgument(value.folder),
    path: relativeArgument(value.path, false),
    text: value.text,
    expectedRevision: expected,
  }
}

function pathsArgument(value: unknown): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 2000) {
    throw new Error('Invalid paths')
  }
  return value.map((path) => relativeArgument(path, false))
}

const HUNK_KINDS = new Set(['context', 'add', 'del', 'meta'])

function hunkRequest(value: unknown): GitHunkRequest {
  if (!isObject(value) || !isObject(value.hunk) || !Array.isArray(value.hunk.lines)) {
    throw new Error('Invalid change')
  }
  const { hunk } = value
  const lines = (hunk.lines as unknown[]).map((line) => {
    if (!isObject(line) || typeof line.text !== 'string' || !HUNK_KINDS.has(line.kind as string)) {
      throw new Error('Invalid change')
    }
    return { kind: line.kind as GitHunkRequest['hunk']['lines'][number]['kind'], text: line.text }
  })
  if (typeof hunk.oldStart !== 'number' || typeof hunk.newStart !== 'number') {
    throw new Error('Invalid change')
  }
  return {
    folder: folderArgument(value.folder),
    path: relativeArgument(value.path, false),
    scope: scopeArgument(value.scope),
    hunk: { oldStart: hunk.oldStart, newStart: hunk.newStart, lines },
  }
}

function textArgument(value: unknown, max: number): string {
  if (typeof value !== 'string' || value.length > max) throw new Error('Invalid text')
  return value
}

export function registerFilesIpc(): void {
  handle(IpcChannel.WorkspaceFolderGet, (_event, path: unknown) =>
    getWorkspaceFolder(folderArgument(path)),
  )
  handle(IpcChannel.WorkspaceStatusGet, (_event, folder: unknown) =>
    getWorkspaceStatus(folderArgument(folder)),
  )
  handle(IpcChannel.WorkspaceDiffGet, (_event, request: unknown) =>
    getWorkspaceDiff(diffRequest(request)),
  )
  handle(IpcChannel.WorkspaceDirectoryList, (_event, folder: unknown, directory: unknown) =>
    listWorkspaceDirectory(folderArgument(folder), relativeArgument(directory, true)),
  )
  handle(IpcChannel.WorkspaceFilesSearch, (_event, folder: unknown, query: unknown) =>
    searchWorkspaceFiles(folderArgument(folder), queryArgument(query)),
  )
  handle(IpcChannel.WorkspaceFileRead, (_event, folder: unknown, path: unknown) =>
    readWorkspaceFile(folderArgument(folder), relativeArgument(path, false)),
  )
  handle(IpcChannel.WorkspaceFileWrite, (_event, request: unknown) =>
    writeWorkspaceFile(writeRequest(request)),
  )
  handle(IpcChannel.WorkspaceWatch, (event, folder: unknown) =>
    watchWorkspaceFolder(event.sender, folderArgument(folder)),
  )
  // A send, not an invoke: a window going away should not wait on the answer.
  ipcMain.on(IpcChannel.WorkspaceUnwatch, (event, folder: unknown) => {
    try {
      void unwatchWorkspaceFolder(event.sender, folderArgument(folder))
    } catch {
      // A malformed folder was never watched.
    }
  })
  handle(IpcChannel.WorkspaceDirectoryCreate, (_event, folder: unknown, path: unknown) =>
    createWorkspaceDirectory(folderArgument(folder), relativeArgument(path, false)),
  )
  handle(IpcChannel.WorkspacePathMove, (_event, folder: unknown, from: unknown, to: unknown) =>
    moveWorkspacePath(
      folderArgument(folder),
      relativeArgument(from, false),
      relativeArgument(to, false),
    ),
  )
  handle(IpcChannel.WorkspacePathTrash, (_event, folder: unknown, path: unknown) =>
    trashWorkspacePath(folderArgument(folder), relativeArgument(path, false)),
  )
  handle(IpcChannel.GitStage, (_event, folder: unknown, paths: unknown) =>
    stageWorkspacePaths(folderArgument(folder), pathsArgument(paths)),
  )
  handle(IpcChannel.GitUnstage, (_event, folder: unknown, paths: unknown) =>
    unstageWorkspacePaths(folderArgument(folder), pathsArgument(paths)),
  )
  handle(IpcChannel.GitUndoChanges, (_event, folder: unknown, paths: unknown) =>
    undoWorkspaceChanges(folderArgument(folder), pathsArgument(paths)),
  )
  handle(IpcChannel.GitHunk, (_event, request: unknown) => applyWorkspaceHunk(hunkRequest(request)))
  handle(IpcChannel.GitCommit, (_event, folder: unknown, message: unknown) =>
    commitWorkspace(folderArgument(folder), textArgument(message, 64 * 1024)),
  )
  handle(IpcChannel.GitBranches, (_event, folder: unknown) =>
    listWorkspaceBranches(folderArgument(folder)),
  )
  handle(IpcChannel.GitSwitchBranch, (_event, folder: unknown, branch: unknown, create: unknown) =>
    switchWorkspaceBranch(folderArgument(folder), textArgument(branch, 255), create === true),
  )
  handle(IpcChannel.WorkspaceFileReveal, (_event, folder: unknown, path: unknown) =>
    revealWorkspaceFile(folderArgument(folder), relativeArgument(path, false)),
  )
  // No argument: the sweep covers the saved folders, never one the renderer names.
  handle(IpcChannel.WorktreeSweepGet, () => getWorktreeSweep())
}
