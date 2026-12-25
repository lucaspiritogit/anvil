import { memo, useEffect, useRef, useState, type CSSProperties, type JSX } from 'react'
import type { DiffsHighlighter, SupportedLanguages, ThemedToken } from '@pierre/diffs'
import { DEFAULT_DIFF_THEMES, type DiffThemes } from '@anvil/protocol/diff-themes'
import { Icon } from '../../icons'
import { useStore } from '../../state/store'
import { cn } from '../../ui'

type Token = { content: string; style?: CSSProperties }
type Tokenizer = (code: string, state: unknown) => { lines: Token[][]; state: unknown }
type Progress = { key: string; code: string; lines: Token[][]; state: unknown }

const MAX_HIGHLIGHT_CHARS = 60_000
const LINES_PER_STEP = 60
const CACHE_SIZE = 80
const finished = new Map<string, Progress>()

function mergeTokens(line: ThemedToken[]): Token[] {
  const merged: (Token & { look: string })[] = []
  for (const { content, htmlStyle } of line) {
    const look = JSON.stringify(htmlStyle)
    const last = merged.at(-1)
    if (last && (last.look === look || !content.trim())) last.content += content
    else merged.push({ content, look, style: htmlStyle as CSSProperties })
  }
  return merged
}

async function loadTokenizer(language: string, themes: DiffThemes): Promise<Tokenizer> {
  const { getSharedHighlighter } = await import('@pierre/diffs')
  const lang = language as SupportedLanguages
  const highlighter: DiffsHighlighter = await getSharedHighlighter({ themes: [themes.dark, themes.light], langs: [lang] })
  return (code, state) => {
    const result = highlighter.codeToTokens(code, {
      lang, themes: { dark: themes.dark, light: themes.light }, defaultColor: false, cssVariablePrefix: '--code-',
      grammarState: state as never
    })
    return {
      lines: result.tokens.map(mergeTokens),
      state: result.grammarState
    }
  }
}

function remember(progress: Progress): void {
  const id = progress.key + '\0' + progress.code
  finished.delete(id)
  finished.set(id, progress)
  if (finished.size > CACHE_SIZE) finished.delete(finished.keys().next().value!)
}

function useHighlightedLines(code: string, language: string, open: boolean): Pick<Progress, 'code' | 'lines'> | null {
  const themes = useStore((state) => state.settings?.diffThemes) ?? DEFAULT_DIFF_THEMES
  const key = `${language}\0${themes.dark}\0${themes.light}`
  const [tokenizer, setTokenizer] = useState<{ key: string; run: Tokenizer } | null>(null)
  const [progress, setProgress] = useState<Progress>(() => finished.get(key + '\0' + code) ?? { key, code: '', lines: [], state: undefined })
  const skip = !language || code.length > MAX_HIGHLIGHT_CHARS
  const current = !skip && progress.key === key && code.startsWith(progress.code) ? progress : null
  const complete = open ? code.lastIndexOf('\n') + 1 : code.length
  const done = (current?.code.length ?? 0) >= complete

  useEffect(() => {
    if (skip || done) return
    let active = true
    if (tokenizer?.key !== key) {
      loadTokenizer(language, themes).then((run) => { if (active) setTokenizer({ key, run }) }).catch(() => {})
      return () => { active = false }
    }
    const base = current ?? { key, code: '', lines: [], state: undefined }
    let end = base.code.length
    for (let line = 0; line < LINES_PER_STEP && end < complete; line++) {
      const next = code.indexOf('\n', end)
      end = next < 0 || next >= complete ? complete : next + 1
    }
    const chunk = code.slice(base.code.length, end)
    const step = window.setTimeout(() => {
      const { lines, state } = tokenizer.run(chunk.endsWith('\n') ? chunk.slice(0, -1) : chunk, base.state)
      const next = { key, code: code.slice(0, end), lines: [...base.lines, ...lines], state }
      if (!open && end === code.length) remember(next)
      setProgress(next)
    }, 0)
    return () => window.clearTimeout(step)
  }, [skip, done, tokenizer, key, language, themes, current, code, complete, open])

  return current
}

const CodeLine = memo(function CodeLine({ tokens }: { tokens: Token[] }): JSX.Element {
  return <>{tokens.map((token, index) => <span key={index} style={token.style}>{token.content}</span>)}{'\n'}</>
})

export function CodeBlock({ code, language, open }: { code: string; language: string; open: boolean }): JSX.Element {
  const highlighted = useHighlightedLines(code, language.toLowerCase(), open)
  const [copied, setCopied] = useState(false)
  const timer = useRef(0)
  useEffect(() => () => window.clearTimeout(timer.current), [])

  const copy = (): void => {
    navigator.clipboard?.writeText(code).then(() => {
      setCopied(true)
      window.clearTimeout(timer.current)
      timer.current = window.setTimeout(() => setCopied(false), 1200)
    }).catch(() => {})
  }

  return (
    <div className="md-code group/code" data-no-toggle>
      <div className="md-code-bar">
        <span>{language || 'text'}</span>
        <button type="button" aria-label={copied ? 'Copied code' : 'Copy code'} title="Copy code" onClick={copy}
          className={cn('flex size-6 items-center justify-center rounded-ui-sm transition-opacity hover:bg-hover hover:text-fg focus-visible:opacity-100 focus-visible:outline focus-visible:outline-accent [@media(hover:hover)]:opacity-0 group-hover/code:opacity-100', copied && 'text-ok-text !opacity-100')}>
          <Icon icon={copied ? 'check' : 'copy'} size={13} aria-hidden="true" />
        </button>
      </div>
      <pre><code data-language={language || undefined}>
        {highlighted?.lines.map((tokens, index) => <CodeLine key={index} tokens={tokens} />)}
        {code.slice(highlighted?.code.length ?? 0)}
      </code></pre>
    </div>
  )
}
