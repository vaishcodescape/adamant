import {
  autocompletion,
  closeBrackets,
  closeBracketsKeymap,
  completionKeymap,
} from '@codemirror/autocomplete'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import {
  bracketMatching,
  foldGutter,
  foldKeymap,
  indentOnInput,
  indentUnit,
} from '@codemirror/language'
import { unifiedMergeView } from '@codemirror/merge'
import { highlightSelectionMatches, search, searchKeymap } from '@codemirror/search'
import {
  Compartment,
  EditorState,
  Transaction,
  Text,
  type Extension,
  type StateEffect,
  type TransactionSpec,
} from '@codemirror/state'
import {
  EditorView,
  crosshairCursor,
  drawSelection,
  dropCursor,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
} from '@codemirror/view'
import { toast } from 'sonner'
import { type WorkspaceFileContent } from '@adamant/desktop-contract'
import { bridgeMessage, desktopBridge } from '@/lib/api/data-client'
import { editorTheme } from '@/lib/editor/editor-theme'
import { languageLoaderFor } from '@/lib/editor/languages'
import { mergeText, type MergeResult } from '@/lib/editor/text-merge'
import { queryClient } from '@/lib/query-client'
import { filesQueryKeys } from '@/lib/query-keys/files'
import {
  bufferKey,
  useEditorBuffers,
  type BufferKey,
  type BufferMeta,
} from '@/stores/editor/editor-buffers'

/**
 * The editor's buffers, one per open file, kept outside React so a buffer outlives its tab:
 * switching away and back keeps the text, the undo history, the selection and the scroll.
 *
 * Every way text reaches a buffer goes through here, and each respects one rule: unsaved edits
 * are never replaced without the person choosing it.
 *  - A newer version on disk replaces a buffer only while it has no unsaved edits. Otherwise it
 *    is held as a `diskChange` until the person merges, compares, keeps theirs or takes it.
 *  - A save names the revision it was edited from; main writes only while the disk still has it.
 *  - An agent's proposal enters as one undoable change with an inline review over it.
 */

interface Session {
  /** Where the buffer is filed; it changes when the file is renamed or moved. */
  key: BufferKey
  folder: string
  path: string
  state: EditorState
  /** The text as it is on disk at the buffer's revision, in the buffer's own line form. */
  base: Text
  view: EditorView | null
  /** Where the view was scrolled when it was put away, to restore when it comes back. */
  scroll: StateEffect<unknown> | null
  readonly language: Compartment
  readonly review: Compartment
  readonly editable: Compartment
}

const sessions = new Map<BufferKey, Session>()

type AskHandler = (prompt: string) => void
let askHandler: AskHandler | null = null

/** Who receives "Ask Adamant" from an editor: the workspace's agent prompt. */
export function setEditorAskHandler(handler: AskHandler | null): void {
  askHandler = handler
}

function meta(key: BufferKey): BufferMeta | undefined {
  return useEditorBuffers.getState().buffers[key]
}

function patch(key: BufferKey, fields: Partial<BufferMeta>): void {
  useEditorBuffers.getState().patch(key, fields)
}

/** CRLF when most lines end in it. The buffer keeps that form so a save writes it back. */
function lineSeparatorOf(text: string): '\n' | '\r\n' {
  let lf = 0
  let crlf = 0
  for (let index = text.indexOf('\n'); index !== -1; index = text.indexOf('\n', index + 1)) {
    if (text[index - 1] === '\r') crlf += 1
    else lf += 1
  }
  return crlf > lf ? '\r\n' : '\n'
}

/** Tabs or the commonest small run of spaces that starts the file's indented lines. */
function indentOf(text: string): string {
  let tabs = 0
  const widths = new Map<number, number>()
  const lines = text.split('\n', 400)
  for (const line of lines) {
    if (line.startsWith('\t')) tabs += 1
    const spaces = /^( +)\S/.exec(line)?.[1]?.length ?? 0
    if (spaces === 2 || spaces === 4) widths.set(spaces, (widths.get(spaces) ?? 0) + 1)
  }
  const spaced = (widths.get(2) ?? 0) + (widths.get(4) ?? 0)
  if (tabs > spaced) return '\t'
  return (widths.get(4) ?? 0) > (widths.get(2) ?? 0) * 2 ? '    ' : '  '
}

function reviewExtension(original: string | null): Extension {
  if (original === null) return []
  return unifiedMergeView({
    original,
    mergeControls: true,
    highlightChanges: true,
    syntaxHighlightDeletions: true,
    collapseUnchanged: { margin: 3, minSize: 8 },
  })
}

function editableExtension(editable: boolean): Extension {
  return [EditorState.readOnly.of(!editable), EditorView.editable.of(editable)]
}

function extensionsFor(session: Session, text: string, editable: boolean): Extension {
  return [
    EditorState.lineSeparator.of(lineSeparatorOf(text)),
    indentUnit.of(indentOf(text)),
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    indentOnInput(),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    search({ top: true }),
    keymap.of([
      { key: 'Mod-s', preventDefault: true, run: () => (void saveBuffer(session.key), true) },
      { key: 'Mod-l', preventDefault: true, run: () => askAboutSelection(session.key) },
      ...closeBracketsKeymap,
      ...defaultKeymap,
      ...searchKeymap,
      ...historyKeymap,
      ...foldKeymap,
      ...completionKeymap,
      indentWithTab,
    ]),
    editorTheme,
    session.language.of([]),
    session.review.of([]),
    session.editable.of(editableExtension(editable)),
    EditorView.updateListener.of((update) => {
      // The listener belongs to this buffer; a view of one that was discarded is ignored.
      if (sessions.get(session.key) !== session) return
      session.state = update.state
      if (update.docChanged) refreshDirty(session.key, session)
    }),
  ]
}

function refreshDirty(key: BufferKey, session: Session): void {
  patch(key, { dirty: !session.state.doc.eq(session.base) })
}

/** Applies a change to the buffer, through its view when one is on screen. */
function dispatch(key: BufferKey, session: Session, spec: TransactionSpec): void {
  if (session.view !== null) {
    session.view.dispatch(spec)
  } else {
    session.state = session.state.update(spec).state
  }
  refreshDirty(key, session)
}

function replaceAll(session: Session, text: string, undoable: boolean): TransactionSpec {
  return {
    changes: { from: 0, to: session.state.doc.length, insert: text },
    annotations: undoable ? [] : [Transaction.addToHistory.of(false)],
  }
}

async function loadLanguage(key: BufferKey, session: Session): Promise<void> {
  const loader = languageLoaderFor(session.path)
  if (loader === null) return
  try {
    const support = await loader()
    if (sessions.get(key) !== session) return
    dispatch(key, session, { effects: session.language.reconfigure(support) })
  } catch {
    // A grammar that fails to load leaves the file as plain text, which is still editable.
  }
}

/**
 * The buffer for a file just read, created on first sight. A buffer that already exists takes
 * the read as news from disk (see `takeDiskVersion`).
 */
export function openBuffer(
  folder: string,
  path: string,
  content: Extract<WorkspaceFileContent, { state: 'text' }>,
): BufferKey {
  const key = bufferKey(folder, path)
  if (sessions.has(key)) {
    takeDiskVersion(key, content.revision, content.text)
    return key
  }
  const session: Session = {
    key,
    folder,
    path,
    // Replaced just below: the extensions need the session they belong to.
    state: EditorState.create(),
    base: Text.empty,
    view: null,
    scroll: null,
    language: new Compartment(),
    review: new Compartment(),
    editable: new Compartment(),
  }
  session.state = EditorState.create({
    doc: content.text,
    extensions: extensionsFor(session, content.text, content.editable),
  })
  session.base = session.state.doc
  sessions.set(key, session)
  useEditorBuffers.getState().put(key, {
    revision: content.revision,
    dirty: false,
    saving: false,
    readOnly: !content.editable,
    diskChange: null,
    review: null,
  })
  void loadLanguage(key, session)
  return key
}

/**
 * News that the disk holds `revision` (null: the file is gone). A buffer without unsaved edits
 * follows it; one with edits keeps them and holds the disk's version for the person to settle.
 */
export function takeDiskVersion(
  key: BufferKey,
  revision: string | null,
  text: string | null,
): void {
  const session = sessions.get(key)
  const current = meta(key)
  if (session === undefined || current === undefined) return
  if (revision === current.revision) {
    if (current.diskChange !== null) patch(key, { diskChange: null })
    return
  }
  if (text !== null && session.state.sliceDoc() === text) {
    // The disk caught up with the buffer: an agent or another editor wrote the same text.
    session.base = session.state.toText(text)
    patch(key, { revision, diskChange: null })
    refreshDirty(key, session)
    return
  }
  if (!current.dirty && text !== null && current.review === null) {
    session.base = session.state.toText(text)
    dispatch(key, session, replaceAll(session, text, false))
    patch(key, { revision, diskChange: null })
    return
  }
  patch(key, { diskChange: { revision, text } })
}

/** Puts a buffer on screen in `parent`, restoring its scroll. The caller destroys nothing. */
export function attachView(key: BufferKey, parent: HTMLElement): EditorView | null {
  const session = sessions.get(key)
  if (session === undefined) return null
  session.view?.destroy()
  const view = new EditorView({ state: session.state, parent })
  session.view = view
  if (session.scroll !== null) view.dispatch({ effects: session.scroll })
  const line = pendingLines.get(key)
  if (line !== undefined) {
    pendingLines.delete(key)
    goToLine(view, line)
  }
  return view
}

/** Lines asked for before their file's view was shown; taken when it attaches. */
const pendingLines = new Map<BufferKey, number>()

function goToLine(view: EditorView, line: number): void {
  const { doc } = view.state
  const at = doc.line(Math.min(Math.max(1, line), doc.lines)).from
  view.dispatch({
    selection: { anchor: at },
    effects: EditorView.scrollIntoView(at, { y: 'center' }),
  })
}

/** Puts the cursor on a 1-based line, now when the file is shown, or when it next is. */
export function revealLine(key: BufferKey, line: number): void {
  const view = sessions.get(key)?.view ?? null
  if (view === null) pendingLines.set(key, line)
  else goToLine(view, line)
}

export function detachView(key: BufferKey, view: EditorView): void {
  const session = sessions.get(key)
  if (session !== undefined && session.view === view) {
    session.scroll = view.scrollSnapshot()
    session.state = view.state
    session.view = null
  }
  view.destroy()
}

export function bufferText(key: BufferKey): string | null {
  return sessions.get(key)?.state.sliceDoc() ?? null
}

/** The line ending the buffer reads and writes. */
export function bufferLineBreak(key: BufferKey): string {
  return sessions.get(key)?.state.lineBreak ?? '\n'
}

/** Forgets a buffer and its unsaved edits. */
/**
 * Files the buffers of a renamed or moved file, or of everything under a moved directory, under
 * their new paths, keeping their text, history and unsaved edits. Returns the paths that moved.
 */
export function moveBuffers(folder: string, from: string, to: string): Array<[string, string]> {
  const moved: Array<[string, string]> = []
  for (const [key, session] of [...sessions]) {
    if (session.folder !== folder) continue
    if (session.path !== from && !session.path.startsWith(`${from}/`)) continue
    const previous = session.path
    const path = previous === from ? to : `${to}${previous.slice(from.length)}`
    const next = bufferKey(folder, path)
    const meta = useEditorBuffers.getState().buffers[key]
    sessions.delete(key)
    session.key = next
    session.path = path
    sessions.set(next, session)
    useEditorBuffers.getState().drop(key)
    if (meta !== undefined) useEditorBuffers.getState().put(next, meta)
    void loadLanguage(next, session)
    moved.push([previous, path])
  }
  return moved
}

/** The paths at or under `path` whose buffers hold unsaved edits. */
export function dirtyPathsUnder(folder: string, path: string): string[] {
  const dirty: string[] = []
  for (const session of sessions.values()) {
    if (session.folder !== folder) continue
    if (session.path !== path && !session.path.startsWith(`${path}/`)) continue
    if (useEditorBuffers.getState().buffers[session.key]?.dirty === true) dirty.push(session.path)
  }
  return dirty
}

/** Forgets every buffer at or under `path`: what a delete leaves nothing to show for. */
export function discardBuffersUnder(folder: string, path: string): void {
  for (const session of [...sessions.values()]) {
    if (session.folder !== folder) continue
    if (session.path === path || session.path.startsWith(`${path}/`)) discardBuffer(session.key)
  }
}

export function discardBuffer(key: BufferKey): void {
  const session = sessions.get(key)
  session?.view?.destroy()
  sessions.delete(key)
  useEditorBuffers.getState().drop(key)
}

/**
 * Saves the buffer. `overwrite` names the disk revision the person chose to replace (Keep mine);
 * otherwise the save expects the revision the buffer was edited from.
 */
export async function saveBuffer(key: BufferKey, overwrite?: string | null): Promise<boolean> {
  const session = sessions.get(key)
  const current = meta(key)
  const bridge = desktopBridge()
  if (session === undefined || current === undefined || bridge === null) return false
  if (current.saving || current.readOnly) return false
  if (!current.dirty && overwrite === undefined) return true
  const saved = session.state.doc
  const text = session.state.sliceDoc()
  patch(key, { saving: true })
  try {
    const result = await bridge.writeWorkspaceFile({
      folder: session.folder,
      path: session.path,
      text,
      expectedRevision: overwrite === undefined ? current.revision : overwrite,
    })
    if (result.status === 'conflict') {
      patch(key, { diskChange: { revision: result.currentRevision, text: null } })
      toast.error(`${baseName(session.path)} was not saved`, {
        description:
          'It changed on disk since you opened it. Choose how to bring the two together.',
      })
      // Read the disk's version, so the choice can show it.
      void queryClient.invalidateQueries({
        queryKey: filesQueryKeys.file(session.folder, session.path),
      })
      return false
    }
    session.base = saved
    patch(key, { revision: result.revision, diskChange: null })
    refreshDirty(key, session)
    queryClient.setQueryData<WorkspaceFileContent>(
      filesQueryKeys.file(session.folder, session.path),
      (previous) =>
        previous?.state === 'text'
          ? { ...previous, text, size: result.size, revision: result.revision }
          : previous,
    )
    void queryClient.invalidateQueries({ queryKey: filesQueryKeys.status(session.folder) })
    return true
  } catch (err) {
    toast.error(`${baseName(session.path)} was not saved`, {
      description: bridgeMessage(err, 'Could not write the file.'),
    })
    return false
  } finally {
    patch(key, { saving: false })
  }
}

/** Replaces the unsaved edits with the disk's version, as one change Undo can take back. */
export function takeDiskChange(key: BufferKey): void {
  const session = sessions.get(key)
  const change = meta(key)?.diskChange
  if (session === undefined || change === undefined || change === null || change.text === null) {
    return
  }
  session.base = session.state.toText(change.text)
  dispatch(key, session, replaceAll(session, change.text, true))
  endReview(key)
  patch(key, { revision: change.revision, diskChange: null })
}

/**
 * Merges the unsaved edits with the disk's version when they touch separate lines. The result is
 * left unsaved, as one undoable change, for the person to read and save. A merge that clashes
 * changes nothing and says how many places clash.
 */
export function mergeDiskChange(key: BufferKey): MergeResult | null {
  const session = sessions.get(key)
  const change = meta(key)?.diskChange
  if (session === undefined || change === undefined || change === null || change.text === null) {
    return null
  }
  const separator = session.state.lineBreak
  const result = mergeText(
    session.base.sliceString(0, session.base.length, separator),
    session.state.sliceDoc(),
    change.text,
  )
  if (!result.clean) return result
  session.base = session.state.toText(change.text)
  dispatch(key, session, replaceAll(session, result.text, true))
  patch(key, { revision: change.revision, diskChange: null })
  return result
}

/** Shows the buffer against the disk's version, chunk by chunk, without changing either. */
export function compareWithDisk(key: BufferKey): void {
  const change = meta(key)?.diskChange
  if (change === undefined || change === null || change.text === null) return
  startReview(key, 'disk', change.text)
}

/** Puts proposed text into a buffer as one undoable change and opens the inline review. */
export function proposeIntoBuffer(key: BufferKey, text: string): boolean {
  const session = sessions.get(key)
  if (session === undefined || meta(key)?.readOnly === true) return false
  const original = session.state.sliceDoc()
  if (original === text) return true
  dispatch(key, session, { ...replaceAll(session, text, true), userEvent: 'input.agent' })
  startReview(key, 'agent', original)
  return true
}

function startReview(key: BufferKey, kind: 'agent' | 'disk', original: string): void {
  const session = sessions.get(key)
  if (session === undefined) return
  dispatch(key, session, { effects: session.review.reconfigure(reviewExtension(original)) })
  patch(key, { review: { kind, original } })
}

/** Closes the inline review. The buffer keeps whatever was accepted or rejected in it. */
export function endReview(key: BufferKey): void {
  const session = sessions.get(key)
  if (session === undefined || meta(key)?.review === null) return
  dispatch(key, session, { effects: session.review.reconfigure([]) })
  patch(key, { review: null })
}

export function hasBuffer(key: BufferKey): boolean {
  return sessions.has(key)
}

function baseName(path: string): string {
  return path.slice(path.lastIndexOf('/') + 1)
}

const FENCES: Readonly<Record<string, string>> = {
  ts: 'ts',
  tsx: 'tsx',
  js: 'js',
  jsx: 'jsx',
  mjs: 'js',
  mts: 'ts',
  py: 'python',
  rs: 'rust',
  go: 'go',
  json: 'json',
  css: 'css',
  html: 'html',
  md: 'markdown',
  yml: 'yaml',
  yaml: 'yaml',
  sql: 'sql',
}

/**
 * The selection as a reference the agent can act on: the file, the lines and the text exactly
 * as the buffer holds it, unsaved edits included. The agent works from a snapshot of HEAD, so
 * this is how it learns what the person is looking at right now. Null without a selection.
 */
export function selectionPrompt(key: BufferKey): string | null {
  const session = sessions.get(key)
  if (session === undefined) return null
  const { state } = session
  const range = state.selection.main
  if (range.empty) return null
  const from = state.doc.lineAt(range.from)
  const to = state.doc.lineAt(range.to)
  const lines =
    from.number === to.number
      ? `line ${String(from.number)}`
      : `lines ${String(from.number)}–${String(to.number)}`
  const extension = session.path.slice(session.path.lastIndexOf('.') + 1)
  const fence = FENCES[extension] ?? ''
  const unsaved = meta(key)?.dirty === true ? ' (with my unsaved edits)' : ''
  return `In \`${session.path}\` ${lines}${unsaved}:\n\`\`\`${fence}\n${state.sliceDoc(range.from, range.to)}\n\`\`\`\n\n`
}

function askAboutSelection(key: BufferKey): boolean {
  const prompt = selectionPrompt(key)
  if (prompt === null || askHandler === null) return false
  askHandler(prompt)
  return true
}

/** For the pane's own button: ask about the selection in the buffer on screen. */
export function askAboutBuffer(key: BufferKey): boolean {
  return askAboutSelection(key)
}
