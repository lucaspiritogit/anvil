const CONTEXT = 2
const MAX_CELLS = 4_000_000

export interface DesignHandoffBaseline {
  projectId: string
  taskId: string
  at: number
  library: string
  frames: Record<string, { name: string; html: string }>
  before: Record<string, string>
}

export function lineDiff(before: string, after: string): string {
  const a = before.split('\n')
  const b = after.split('\n')
  let start = 0
  while (start < a.length && start < b.length && a[start] === b[start]) start++
  let end = 0
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++
  const left = a.slice(start, a.length - end)
  const right = b.slice(start, b.length - end)
  const ops: Array<[' ' | '-' | '+', string]> = a.slice(0, start).map((line) => [' ', line])
  if (left.length * right.length > MAX_CELLS) {
    for (const line of left) ops.push(['-', line])
    for (const line of right) ops.push(['+', line])
  } else {
    const width = right.length + 1
    const table = new Uint32Array((left.length + 1) * width)
    for (let i = left.length - 1; i >= 0; i--) {
      for (let j = right.length - 1; j >= 0; j--) {
        table[i * width + j] = left[i] === right[j] ? table[(i + 1) * width + j + 1] + 1 : Math.max(table[(i + 1) * width + j], table[i * width + j + 1])
      }
    }
    let i = 0
    let j = 0
    while (i < left.length && j < right.length) {
      if (left[i] === right[j]) {
        ops.push([' ', left[i]])
        i++
        j++
      } else if (table[(i + 1) * width + j] >= table[i * width + j + 1]) ops.push(['-', left[i++]])
      else ops.push(['+', right[j++]])
    }
    while (i < left.length) ops.push(['-', left[i++]])
    while (j < right.length) ops.push(['+', right[j++]])
  }
  for (const line of a.slice(a.length - end)) ops.push([' ', line])
  const keep = new Uint8Array(ops.length)
  ops.forEach(([kind], index) => {
    if (kind !== ' ') keep.fill(1, Math.max(0, index - CONTEXT), Math.min(ops.length, index + CONTEXT + 1))
  })
  const out: string[] = []
  let line = 1
  ops.forEach(([kind, text], index) => {
    if (keep[index]) {
      if (!keep[index - 1]) out.push(`@@ line ${line} @@`)
      out.push(`${kind}${text}`)
    }
    if (kind !== '-') line++
  })
  return out.join('\n')
}
