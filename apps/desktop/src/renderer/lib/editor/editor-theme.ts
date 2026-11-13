import { HighlightStyle, syntaxHighlighting } from '@codemirror/language'
import { EditorView } from '@codemirror/view'
import { tags } from '@lezer/highlight'
import { type Extension } from '@codemirror/state'

/**
 * The editor drawn from the app's own theme tokens, so every theme (and the theme editor) styles
 * code without a second palette. Syntax colours reuse the terminal's ANSI colours, which each
 * theme already tunes for its background in light and dark, so code reads the same in the
 * editor, a diff and a terminal.
 */

const ansi = (name: string): string => `var(--term-ansi-${name})`

export const editorChrome: Extension = EditorView.theme({
  '&': {
    height: '100%',
    color: 'var(--canvas-foreground)',
    backgroundColor: 'var(--app-background)',
    fontSize: 'var(--text-code-sm)',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': {
    // VS Code's defaults: its platform face, a line 1.5 times the size, no ligatures.
    fontFamily: 'var(--adamant-font-editor)',
    fontVariantLigatures: 'none',
    lineHeight: '1.5',
    overscrollBehavior: 'contain',
  },
  '.cm-content': { caretColor: 'var(--term-cursor, var(--foreground))', paddingBlock: '6px' },
  '.cm-cursor, .cm-dropCursor': { borderLeftColor: 'var(--term-cursor, var(--foreground))' },
  '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection':
    { backgroundColor: 'color-mix(in oklab, var(--primary) 24%, transparent)' },
  '.cm-gutters': {
    backgroundColor: 'var(--app-background)',
    color: 'color-mix(in oklab, var(--muted-foreground) 70%, transparent)',
    border: 'none',
  },
  '.cm-lineNumbers .cm-gutterElement': { paddingInline: '12px 8px', minWidth: '4ch' },
  '.cm-activeLine': { backgroundColor: 'color-mix(in oklab, var(--foreground) 3.5%, transparent)' },
  '.cm-activeLineGutter': { backgroundColor: 'transparent', color: 'var(--foreground)' },
  '.cm-foldGutter .cm-gutterElement': { paddingInline: '2px', cursor: 'pointer' },
  '.cm-foldPlaceholder': {
    backgroundColor: 'var(--muted)',
    border: 'none',
    color: 'var(--muted-foreground)',
    paddingInline: '4px',
  },
  '.cm-matchingBracket, &.cm-focused .cm-matchingBracket': {
    backgroundColor: 'color-mix(in oklab, var(--primary) 18%, transparent)',
    outline: '1px solid color-mix(in oklab, var(--primary) 45%, transparent)',
  },
  '.cm-nonmatchingBracket': { color: 'var(--destructive)' },
  '.cm-selectionMatch': { backgroundColor: 'color-mix(in oklab, var(--info) 16%, transparent)' },
  '.cm-searchMatch': {
    backgroundColor: 'color-mix(in oklab, var(--warning) 22%, transparent)',
    outline: '1px solid color-mix(in oklab, var(--warning) 50%, transparent)',
  },
  '.cm-searchMatch.cm-searchMatch-selected': {
    backgroundColor: 'color-mix(in oklab, var(--warning) 45%, transparent)',
  },
  // The find and go-to-line panels, in the app's own control language.
  '.cm-panels': {
    backgroundColor: 'var(--card)',
    color: 'var(--card-foreground)',
    fontFamily: 'var(--font-sans)',
    fontSize: 'var(--text-ui-xs)',
  },
  '.cm-panels.cm-panels-top': { borderBottom: '1px solid var(--canvas-border)' },
  '.cm-panels.cm-panels-bottom': { borderTop: '1px solid var(--canvas-border)' },
  '.cm-panel.cm-search, .cm-panel.cm-gotoLine': {
    padding: '6px 10px',
    display: 'flex',
    flexWrap: 'wrap',
    gap: '6px',
    alignItems: 'center',
  },
  '.cm-panel input[type=text], .cm-textfield': {
    backgroundColor: 'var(--background)',
    color: 'var(--foreground)',
    border: '1px solid var(--input)',
    borderRadius: 'calc(var(--radius) - 2px)',
    padding: '2px 6px',
    fontSize: 'var(--text-ui-xs)',
  },
  '.cm-panel input[type=text]:focus, .cm-textfield:focus': {
    outline: '2px solid var(--ring)',
    outlineOffset: '-1px',
  },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--secondary)',
    color: 'var(--secondary-foreground)',
    border: '1px solid var(--border)',
    borderRadius: 'calc(var(--radius) - 2px)',
    padding: '2px 8px',
    fontSize: 'var(--text-ui-xs)',
  },
  '.cm-panel label': { display: 'inline-flex', alignItems: 'center', gap: '4px' },
  '.cm-panel button[name=close]': { color: 'var(--muted-foreground)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--popover)',
    color: 'var(--popover-foreground)',
    border: '1px solid var(--border)',
    borderRadius: 'var(--radius)',
  },
  '.cm-tooltip-autocomplete > ul > li[aria-selected]': {
    backgroundColor: 'var(--accent)',
    color: 'var(--accent-foreground)',
  },
  // Inline review: what the proposal adds and what it would take away.
  '.cm-changedLine, .cm-insertedLine': {
    backgroundColor: 'color-mix(in oklab, var(--success) 12%, transparent)',
  },
  '.cm-changedText': { backgroundColor: 'color-mix(in oklab, var(--success) 26%, transparent)' },
  '.cm-deletedChunk': {
    backgroundColor: 'color-mix(in oklab, var(--destructive) 10%, transparent)',
  },
  '.cm-deletedChunk .cm-deletedText, .cm-deletedChunk del': {
    backgroundColor: 'color-mix(in oklab, var(--destructive) 22%, transparent)',
    textDecoration: 'none',
  },
  '.cm-chunkButtons button': {
    fontFamily: 'var(--font-sans)',
    fontSize: 'var(--text-micro)',
    borderRadius: 'calc(var(--radius) - 2px)',
    border: '1px solid var(--border)',
    backgroundColor: 'var(--card)',
    color: 'var(--card-foreground)',
    padding: '0 6px',
    marginInlineStart: '4px',
    cursor: 'pointer',
  },
  '.cm-chunkButtons button[name=accept]': {
    backgroundColor: 'color-mix(in oklab, var(--success) 18%, var(--card))',
  },
})

const syntax = HighlightStyle.define([
  {
    tag: [tags.keyword, tags.operatorKeyword, tags.modifier, tags.controlKeyword],
    color: ansi('magenta'),
  },
  {
    tag: [tags.string, tags.special(tags.string), tags.regexp, tags.character],
    color: ansi('green'),
  },
  { tag: [tags.number, tags.bool, tags.null, tags.atom], color: ansi('yellow') },
  {
    tag: [tags.function(tags.variableName), tags.function(tags.propertyName)],
    color: ansi('blue'),
  },
  { tag: [tags.typeName, tags.className, tags.namespace], color: ansi('cyan') },
  {
    tag: [tags.definition(tags.variableName), tags.definition(tags.propertyName)],
    color: 'var(--canvas-foreground)',
  },
  { tag: [tags.propertyName, tags.attributeName], color: ansi('bright-blue') },
  { tag: [tags.tagName, tags.self], color: ansi('red') },
  {
    tag: [tags.comment, tags.lineComment, tags.blockComment],
    color: 'var(--muted-foreground)',
    fontStyle: 'italic',
  },
  { tag: [tags.meta, tags.processingInstruction, tags.annotation], color: ansi('bright-magenta') },
  { tag: tags.heading, fontWeight: '600', color: ansi('blue') },
  { tag: tags.emphasis, fontStyle: 'italic' },
  { tag: tags.strong, fontWeight: '600' },
  { tag: tags.link, color: ansi('cyan'), textDecoration: 'underline' },
  { tag: tags.invalid, color: 'var(--destructive)' },
])

export const editorTheme: Extension = [editorChrome, syntaxHighlighting(syntax)]
