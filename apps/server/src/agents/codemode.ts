import variant from '@jitl/quickjs-singlefile-cjs-release-sync'
import { newQuickJSWASMModuleFromVariant } from 'quickjs-emscripten-core'
import type { AgentTool, ToolImage, ToolResult } from './openrouter-tools'

const bootstrap = `
(catalog => {
  const pending = new Map()
  const queue = []
  const output = []
  let sequence = 0
  let done = false
  let failed = false
  globalThis.ALL_TOOLS = catalog.map(({name, description}) => ({name, description}))
  globalThis.describeTool = name => catalog.find(tool => tool.name === name)
  globalThis.text = value => {
    if (value !== undefined) output.push(typeof value === 'string' ? value : JSON.stringify(value))
  }
  globalThis.tools = Object.fromEntries(catalog.map(({name}) => [name, (args = {}) =>
    new Promise((resolve, reject) => {
      const id = ++sequence
      if (id > 32) throw Error('Maximum 32 calls per script')
      queue.push({id, name, args: JSON.stringify(args)})
      pending.set(id, {resolve, reject})
    })
  ]))
  globalThis.finish = promise => promise.then(value => {
    text(value)
    done = true
  }).catch(error => {
    failed = true
    text(String(error))
    done = true
  })
  return reply => {
    if (reply) {
      const {id, result} = JSON.parse(reply)
      const call = pending.get(id)
      pending.delete(id)
      if (result.failed) call.reject(Error(result.text))
      else call.resolve(result)
    }
    return JSON.stringify(done ? {done, failed, text: output.join('\\n')} : {queue: queue.splice(0)})
  }
})
`

interface Request {
  id: number
  name: string
  args: string
}

type Dispatch = (name: string, args: string, signal: AbortSignal) => Promise<ToolResult>

export function codemodeTool(available: AgentTool[], dispatch: Dispatch): AgentTool {
  return {
    name: 'codemode',
    label: 'Codemode',
    description: 'Run an async JavaScript body in QuickJS. Use for MCP tools and to filter or batch calls with Promise.all. Discover with return ALL_TOOLS (name, description) and return describeTool(name) for parameters. Example: const r = await tools.read_file({path:"README.md"}); return r.text.split("\\n").length. Calls reject on failure. Only text(value), return values and tool images reach you. No Node, network or timers. Await all calls. Max 32 calls, 12000 output characters.',
    parameters: { type: 'object', properties: { code: { type: 'string' } }, required: ['code'], additionalProperties: false },
    async run({ code }, signal) {
      if (typeof code !== 'string' || !code.trim()) throw new Error('Expected JavaScript code')
      const engine = await newQuickJSWASMModuleFromVariant(variant)
      const vm = engine.newContext()
      const controller = new AbortController()
      const deadline = AbortSignal.any([controller.signal, signal, AbortSignal.timeout(120_000)])
      const pending = new Map<number, Promise<{ id: number; result: ToolResult }>>()
      const cancelled = new Promise<never>((_, reject) => {
        deadline.addEventListener('abort', () => reject(deadline.reason), { once: true })
      })
      void cancelled.catch(() => {})
      const images: ToolImage[] = []
      const catalog = available.map(({ name, description, parameters }) => ({ name, description, parameters }))
      let budget = 1000
      let started = performance.now()
      vm.runtime.setMemoryLimit(32 * 1024 * 1024)
      vm.runtime.setMaxStackSize(512 * 1024)
      vm.runtime.setInterruptHandler(() => deadline.aborted || performance.now() - started > budget)
      try {
        deadline.throwIfAborted()
        const poll = vm.unwrapResult(vm.evalCode(`${bootstrap}(${JSON.stringify(catalog)})`))
        try {
          vm.unwrapResult(vm.evalCode(`finish((async () => {\n${code}\n})())`)).dispose()
          let reply = ''
          let count = 0
          while (true) {
            deadline.throwIfAborted()
            if (performance.now() - started > budget) throw new Error('Script execution timed out')
            vm.unwrapResult(vm.runtime.executePendingJobs(128))
            const state = vm.newString(reply).consume(arg =>
              vm.unwrapResult(vm.callFunction(poll, vm.undefined, arg)).consume(value => JSON.parse(vm.getString(value)))
            )
            reply = ''
            if (state.done) {
              const output = String(state.text)
              return { text: output.length > 12000 ? output.slice(0, 12000) + '\n[Output truncated]' : output || 'Done.', failed: !!state.failed, images }
            }
            for (const { id, name, args } of state.queue as Request[]) {
              if (++count > 32 || !catalog.some(tool => tool.name === name) || typeof args !== 'string') throw new Error('Invalid tool call or call limit exceeded')
              pending.set(id, dispatch(name, args, deadline).then(result => ({ id, result })))
            }
            if (vm.runtime.hasPendingJob()) continue
            if (!pending.size) throw new Error('Script stalled with no pending tool calls')
            budget -= performance.now() - started
            const { id, result } = await Promise.race([cancelled, ...pending.values()])
            pending.delete(id)
            images.push(...result.images ?? [])
            reply = JSON.stringify({ id, result: { text: result.text, failed: result.failed, structuredContent: result.structuredContent } })
            started = performance.now()
          }
        } finally {
          poll.dispose()
        }
      } finally {
        controller.abort()
        vm.dispose()
      }
    }
  }
}
