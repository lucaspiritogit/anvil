import { describe, expect, test } from 'vitest'
import { advanceMarkdown, closeOpenInline, emptyMarkdownStream, parseBlocks, type Block } from '../apps/web/src/components/transcript/markdown-blocks'
import { receivePace, revealBoundary, startPace, tickPace, type Pace } from '../apps/web/src/components/transcript/stream-pace'

const DOCUMENT = `# Title with **bold**

A paragraph with \`code\`
over two lines.
> quote directly after
> - list in quote

> second quote

- one
- two
  - nested
    - deeper

    paragraph in item

- loose
1. first
2. second
   \`\`\`sh
   npm test

   echo "- not a list"
   \`\`\`
3. third

- [x] done
- [ ] todo
***
| a | b \\| c |
| --- | :-: |
| 1 | 2 |
| 3 | 4 |
text right after

\`\`\`\`md
\`\`\`ts
const a = 1

# not a heading
\`\`\`
\`\`\`\`
~~~
| not | a table |
~~~

![shot](/tmp/shot.png)
<b>raw</b> html

- list then blank


\ttab indented
## Closing ##
\`\`\`ts
unclosed`

const joined = (stream: { settled: Block[]; tail: Block[] }): Block[] => [...stream.settled, ...stream.tail]

describe('settled markdown prefix', () => {
  for (const [name, source] of [['LF', DOCUMENT], ['CRLF', DOCUMENT.replace(/\n/g, '\r\n')]]) {
    test(`splitting at any prefix ends in the whole parse (${name})`, () => {
      const whole = parseBlocks(source)
      for (let cut = 0; cut <= source.length; cut++) {
        const partial = advanceMarkdown(emptyMarkdownStream, source.slice(0, cut))
        expect(joined(partial), `prefix ${cut}`).toEqual(parseBlocks(source.slice(0, cut)))
        expect(joined(advanceMarkdown(partial, source)), `resumed at ${cut}`).toEqual(whole)
      }
    })
  }

  test('growing one character at a time never changes or recreates a settled block', () => {
    let stream = emptyMarkdownStream
    for (let cut = 1; cut <= DOCUMENT.length; cut++) {
      const next = advanceMarkdown(stream, DOCUMENT.slice(0, cut))
      stream.settled.forEach((block, index) => expect(next.settled[index]).toBe(block))
      stream = next
    }
    expect(joined(stream)).toEqual(parseBlocks(DOCUMENT))
    expect(stream.settled.length).toBeGreaterThan(10)
  })

  test('an open fence stays in the tail, and rewritten text starts over', () => {
    const open = advanceMarkdown(emptyMarkdownStream, 'Intro\n\n```ts\nconst a = 1\n\nconst b = 2\n\n')
    expect(open.settled).toEqual([{ kind: 'paragraph', text: 'Intro' }])
    expect(open.tail).toMatchObject([{ kind: 'code', open: true }])
    expect(joined(advanceMarkdown(open, 'Other\n\ntext'))).toEqual(parseBlocks('Other\n\ntext'))
  })

  test('lists keep their nesting, loose items and tasks', () => {
    expect(parseBlocks('- a\n  - b\n    - c\n\n- [x] d')).toMatchObject([{ kind: 'list', items: [
      { blocks: [{ kind: 'paragraph', text: 'a' }, { kind: 'list', items: [{ blocks: [{ text: 'b' }, { kind: 'list', items: [{ blocks: [{ text: 'c' }] }] }] }] }] },
      { checked: true, blocks: [{ text: 'd' }] }
    ] }])
    expect(parseBlocks('1. a\n\n2. b')).toHaveLength(1)
  })

  test('unfinished inline marks close while streaming', () => {
    const close = (text: string) => (closeOpenInline([{ kind: 'paragraph', text }])[0] as { text: string }).text
    expect(close('a **bold wor')).toBe('a **bold wor**')
    expect(close('run `npm te')).toBe('run `npm te`')
    expect(close('see [the docs](https://exa')).toBe('see the docs')
    expect(close('an *emph')).toBe('an *emph*')
    expect(close('done **bold** and `code`.')).toBe('done **bold** and `code`.')
    expect(close('2 * 3 is 6')).toBe('2 * 3 is 6')
  })
})

describe('streaming pace', () => {
  const text = 'word '.repeat(4000)
  const run = (batch: number, interval: number, seconds: number): { shown: number[]; pace: Pace } => {
    let pace = startPace(text.slice(0, batch), 0, 0)
    const shown: number[] = []
    let arrived = batch
    for (let frame = 1; frame <= seconds * 60; frame++) {
      const now = frame / 60
      const due = Math.min(text.length, batch * (1 + Math.floor(now / interval)))
      if (due > arrived) pace = receivePace(pace, arrived = due, now)
      pace = tickPace(pace, text.slice(0, arrived), now)
      shown.push(pace.shown)
    }
    return { shown, pace }
  }

  test('bursts are spread over the frames between them', () => {
    const { shown, pace } = run(100, 0.25, 6)
    const steps = shown.slice(120).map((value, index) => value - shown[119 + index])
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(0)
    expect(Math.max(...steps)).toBeLessThan(50)
    expect(steps.filter((step) => step === 0).length).toBeLessThan(steps.length * 0.9)
    expect(pace.length - pace.shown).toBeLessThan(200)
  })

  test('a large backlog is caught up quickly', () => {
    let pace = receivePace(startPace('start ', 0, 0), 6000, 0.1)
    let now = 0.1
    while (pace.shown < 6000 && now < 5) pace = tickPace(pace, text.slice(0, 6000), now += 1 / 60)
    expect(now).toBeLessThan(1.5)
  })

  test('text that was readable before stays readable, and a long first snapshot is not replayed', () => {
    expect(startPace(text.slice(0, 1000), 0, 0).shown).toBe(1000)
    expect(startPace('already here', 0, 12).shown).toBe(12)
    expect(startPace('Hello there', 0, 0).shown).toBe(5)
    expect(receivePace(startPace('longer text', 0, 11), 4, 1).shown).toBe(4)
  })

  test('words, table rows and surrogate pairs are revealed whole', () => {
    expect(revealBoundary('hello world again', 8, 0)).toBe(6)
    expect(revealBoundary('hello world again', 8, 6)).toBe(6)
    expect(revealBoundary('row\n| a | b |', 13, 0)).toBe(4)
    expect(revealBoundary('row\n| a | b |\n', 14, 4)).toBe(14)
    const long = 'x'.repeat(40) + '😀' + 'x'.repeat(40)
    expect(revealBoundary(long, 41, 0)).toBe(40)
  })

  test('an unfinished table row is released after a pause', () => {
    const table = 'intro text\n| a | b |'
    let pace = receivePace(startPace('intro text\n', 0, 11), table.length, 0.05)
    for (let now = 0.05; now < 0.2; now += 1 / 60) pace = tickPace(pace, table, now)
    expect(pace.shown).toBe(11)
    for (let now = 0.2; now < 0.8; now += 1 / 60) pace = tickPace(pace, table, now)
    expect(pace.shown).toBe(table.length)
  })
})
