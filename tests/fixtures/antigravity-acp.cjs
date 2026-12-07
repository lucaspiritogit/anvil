const { createInterface } = require('node:readline')
const { appendFileSync, existsSync, realpathSync, writeFileSync } = require('node:fs')

const [scenario, transcript] = process.argv.slice(2)
const sessionId = 'agy-session'
const MODELS = [
  { value: 'gemini-3-pro', name: 'Gemini 3 Pro', levels: [['low', 'Low'], ['medium', 'Medium'], ['high', 'High'], ['extra', 'Extra'], ['max', 'Max']] },
  { value: 'gemini-3-flash', name: 'Gemini 3 Flash', levels: [['low', 'Low'], ['medium', 'Medium']] }
]
const legacy = scenario.startsWith('legacy')
const withModes = ['plan-mode', 'legacy-plan-mode'].includes(scenario)
let model = MODELS[0].value
let level = 'medium'
let mode = 'agent'
let promptId
let pendingPrompt

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n')
const respond = (id, result) => send({ id, result })
const fail = (id, code, message) => send({ id, error: { code, message } })
const text = (text) => send({ method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } })

function configOptions() {
  if (legacy) return undefined
  const selected = MODELS.find((entry) => entry.value === model)
  return [
    ...(scenario === 'plan-mode' ? [{
      id: 'session_mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode,
      options: [{ value: 'agent', name: 'Agent' }, { value: 'plan', name: 'Plan' }]
    }] : []),
    {
      id: 'agy_model', name: 'Model', category: 'model', type: 'select', currentValue: model,
      options: [{ group: 'google', name: 'Google', options: MODELS.map(({ value, name }) => ({ value, name })) }]
    },
    {
      id: 'agy_thinking', name: 'Thinking level', category: 'thought_level', type: 'select',
      currentValue: selected.levels.some(([value]) => value === level) ? level : selected.levels[0][0],
      options: selected.levels.map(([value, name]) => ({ value, name }))
    }
  ]
}

function session() {
  return {
    sessionId,
    ...(legacy ? { models: { currentModelId: model, availableModels: MODELS.map(({ value, name }) => ({ modelId: value, name })) } } : { configOptions: configOptions() }),
    ...(scenario === 'legacy-plan-mode' ? { modes: { currentModeId: mode, availableModes: [{ id: 'agent', name: 'Agent' }, { id: 'plan', name: 'Plan' }] } } : {})
  }
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  appendFileSync(transcript, JSON.stringify({ ...message, env: message.method === 'initialize' ? process.env : undefined }) + '\n')
  if (message.id === 'permission') {
    text(`permission:${message.result.outcome.outcome}:${message.result.outcome.optionId ?? ''}`)
    return respond(promptId, { stopReason: 'end_turn' })
  }
  if (message.method === 'initialize') {
    return respond(message.id, {
      protocolVersion: 1,
      agentInfo: { name: 'Antigravity ACP Server', version: '1.0.0' },
      authMethods: [{ id: 'oauth', name: 'Sign in with Google' }],
      agentCapabilities: {
        loadSession: true,
        mcpCapabilities: { http: scenario !== 'shared-process' },
        promptCapabilities: { image: true, embeddedContext: true },
        sessionCapabilities: { list: {}, resume: {}, close: {} }
      }
    })
  }
  if (message.method === 'session/new' || message.method === 'session/load') {
    if (scenario === 'unauthenticated') return fail(message.id, -32000, 'Authentication required')
    if (scenario === 'stale-worker') {
      const marker = `${transcript}.restarted`
      if (!existsSync(marker)) {
        writeFileSync(marker, String(process.pid))
        return fail(message.id, -32603, 'Failed to start a Antigravity process for the session: starting worker: fork/exec /home/user/.local/bin/agy.123.old: no such file or directory')
      }
    }
    if (scenario === 'discovery-hang') return
    if (realpathSync(message.params.cwd) !== process.cwd()) process.exit(9)
    if (message.method === 'session/load') text('Replayed history')
    return respond(message.id, session())
  }
  if (message.method === 'session/set_config_option') {
    const { configId, value } = message.params
    if (configId === 'agy_model' && MODELS.some((entry) => entry.value === value)) model = value
    else if (configId === 'agy_thinking' && MODELS.find((entry) => entry.value === model).levels.some(([id]) => id === value)) level = value
    else if (configId === 'session_mode' && withModes) mode = value
    else return fail(message.id, -32602, `Invalid params: ${configId}=${value}`)
    return respond(message.id, { configOptions: configOptions() })
  }
  if (message.method === 'session/set_model') {
    if (!legacy || !MODELS.some((entry) => entry.value === message.params.modelId)) return fail(message.id, -32602, 'Invalid params: model')
    model = message.params.modelId
    return respond(message.id, {})
  }
  if (message.method === 'session/set_mode') {
    mode = message.params.modeId
    return respond(message.id, {})
  }
  if (message.method === 'session/close') return respond(message.id, {})
  if (message.method === 'session/prompt') {
    if (scenario === 'prompt-unauthenticated') return fail(message.id, -32000, 'Authentication required')
    if (scenario === 'steer') {
      if (!pendingPrompt) {
        pendingPrompt = message.id
        return text('Waiting for steering\n')
      }
      text(`Steered: ${message.params.prompt[0].text}\n`)
      respond(message.id, { stopReason: 'end_turn' })
      return respond(pendingPrompt, { stopReason: 'end_turn' })
    }
    promptId = message.id
    const images = message.params.prompt.filter((block) => block.type === 'image').length
    text(`model=${model} level=${level} mode=${mode} images=${images}\n`)
    return send({ id: 'permission', method: 'session/request_permission', params: {
      sessionId, toolCall: { toolCallId: 'edit', title: 'Edit source' },
      options: [{ optionId: 'always', name: 'Always', kind: 'allow_always' }, { optionId: 'once', name: 'Once', kind: 'allow_once' }, { optionId: 'deny', name: 'Deny', kind: 'reject_once' }]
    } })
  }
  if (message.method === 'session/cancel') return
  if (message.id !== undefined) fail(message.id, -32601, `Method not found: ${message.method}`)
})
