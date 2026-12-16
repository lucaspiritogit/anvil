import { useLayoutEffect, useRef } from 'react'
import { EditorView, lineNumbers, keymap, highlightActiveLine } from '@codemirror/view'
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands'
import { markdown } from '@codemirror/lang-markdown'
import { yaml } from '@codemirror/lang-yaml'
import { syntaxHighlighting, HighlightStyle } from '@codemirror/language'
import { tags } from '@lezer/highlight'
import type { FactoryFiles as Files } from '@anvil/protocol/factories'
import { Icon } from '../icons'
import { btn, cn } from '../ui'

const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '13px', backgroundColor: 'var(--color-canvas)' },
  '&.cm-focused': { outline: 'none' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', overflow: 'auto', lineHeight: '1.6' },
  '.cm-content': { padding: '10px 0', caretColor: 'var(--color-accent)' },
  '.cm-line': { padding: '0 10px' },
  '.cm-activeLine': { backgroundColor: 'var(--color-overlay)' },
  '.cm-gutters': { color: 'var(--color-faint)', backgroundColor: 'var(--color-canvas)', border: 'none' },
  '.cm-lineNumbers .cm-gutterElement': { minWidth: '36px' }
}, { dark: true })

const syntax = HighlightStyle.define([
  { tag: [tags.propertyName, tags.definition(tags.propertyName), tags.attributeName], color: 'var(--color-ember-300)' },
  { tag: [tags.string, tags.content], color: 'var(--color-cyan)' },
  { tag: tags.heading, color: 'var(--color-ember-400)', fontWeight: 'bold' },
  { tag: tags.comment, color: 'var(--color-dim)' },
  { tag: [tags.number, tags.bool, tags.atom], color: 'var(--color-run)' }
])

function Editor({ path, text, stage, change }: {
  path: string
  text: string
  stage?: string
  change: (text: string) => void
}) {
  const host = useRef<HTMLDivElement>(null)
  const update = useRef(change)
  useLayoutEffect(() => { update.current = change })
  useLayoutEffect(() => {
    const view = new EditorView({
      parent: host.current!,
      doc: text,
      extensions: [
        theme, lineNumbers(), highlightActiveLine(), history(), EditorView.lineWrapping,
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        /\.md$/i.test(path) ? markdown() : yaml(), syntaxHighlighting(syntax),
        EditorView.contentAttributes.of({ 'aria-label': path, spellcheck: 'false' }),
        EditorView.updateListener.of(event => {
          if (event.docChanged) update.current(event.state.doc.toString())
        })
      ]
    })
    if (stage) {
      const lines = view.state.doc.toString().split('\n')
      const line = lines.findIndex(raw => raw.trimStart().startsWith(stage + ':'))
      if (line >= 0) {
        const anchor = view.state.doc.line(line + 1).from
        view.dispatch({ selection: { anchor }, effects: EditorView.scrollIntoView(anchor, { y: 'start' }) })
      }
      view.focus()
    }
    return () => view.destroy()
  }, [path, stage])
  return <div ref={host} className="min-h-0 flex-1 overflow-hidden" />
}

export function FactoryFiles({ files, edits, path, stage, change, open, add }: {
  files: Files
  edits: Files
  path: string
  stage?: string
  change: (text: string) => void
  open: (path: string) => void
  add: () => void
}) {
  const folders = new Set<string>()
  const paths = Object.keys(files).sort((a, b) => a === 'factory.yaml' ? -1 : b === 'factory.yaml' ? 1 : a.localeCompare(b))
  return <div className="grid grid-cols-[180px_minmax(0,1fr)] max-[760px]:grid-cols-1">
    <nav aria-label="Factory files" className="h-[clamp(310px,44vh,470px)] overflow-auto border-r border-line max-[760px]:h-auto max-[760px]:max-h-36 max-[760px]:border-b max-[760px]:border-r-0">
      <div className="sticky top-0 flex h-9 items-center justify-between border-b border-line bg-raised px-3 text-xs font-medium">
        Source files
        <button className={cn(btn.icon, 'grid place-items-center')} title="Add file" aria-label="Add file" onClick={add}><Icon icon="plus" size={15} /></button>
      </div>
      <div className="py-1 text-xs">
        {paths.map(file => {
          const parts = file.split('/')
          const name = parts.pop()
          return <div key={file}>
            {parts.map((part, depth) => {
              const prefix = parts.slice(0, depth + 1).join('/')
              if (folders.has(prefix)) return null
              folders.add(prefix)
              return <div key={prefix} className="flex h-7 items-center gap-1.5 text-dim" style={{ paddingLeft: 10 + depth * 14 }}>
                <Icon icon="folder" size={14} className="shrink-0" />{part}
              </div>
            })}
            <button aria-current={file === path} className={cn('flex h-7 w-full items-center gap-1.5 whitespace-nowrap pr-2 focus-visible:-outline-offset-2 focus-visible:outline-accent',
              file === path ? 'row-selected text-fg' : 'text-soft hover:bg-hover')} title={file} onClick={() => open(file)} style={{ paddingLeft: 10 + parts.length * 14 }}>
              <Icon icon={/\.md$/i.test(file) ? 'file-text' : 'file-code'} size={14} className="shrink-0 text-dim" />
              {name}{Object.hasOwn(edits, file) && <span className="ml-auto text-accent">●</span>}
            </button>
          </div>
        })}
      </div>
    </nav>
    <div className="flex h-[clamp(310px,44vh,470px)] min-w-0 flex-col">
      <div className="flex h-9 items-center gap-2 border-b border-line px-3 font-mono text-xs">
        <Icon icon="file-code" size={14} className="shrink-0 text-dim" /><span title={path} className="truncate">{path}</span>
      </div>
      <Editor key={path} path={path} stage={stage} text={files[path] ?? ''} change={change} />
    </div>
  </div>
}
