const { createInterface } = require('node:readline')
const { appendFileSync } = require('node:fs')
const { spawn } = require('node:child_process')

const [protocol, transcript] = process.argv.slice(2)
const record = (entry) => appendFileSync(transcript, JSON.stringify({ pid: process.pid, ...entry }) + '\n')
record({ event: 'spawn', home: process.env.HOME, codexHome: process.env.CODEX_HOME, dataHome: process.env.XDG_DATA_HOME, inheritedKey: process.env.OPENAI_API_KEY })
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n')
const respond = (id, result) => send({ id, result })
const sessions = new Map()
const permissions = new Map()
let nextSession = 0
let nextTurn = 0

function text(session, value) {
  send({ method: 'item/agentMessage/delta', params: { threadId: session.id, turnId: session.turnId, itemId: 'message', delta: value } })
}
function finish(session, cancelled = false) {
  clearTimeout(session.timer)
  send({ method: 'turn/completed', params: { threadId: session.id, turn: { id: session.turnId, status: cancelled ? 'interrupted' : 'completed', items: [], error: null } } })
}
function complete(session) {
  text(session, session.prompt)
  finish(session)
}

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line)
  record(message)
  const { method, params = {}, id } = message
  if (permissions.has(id) && !method) {
    const session = permissions.get(id)
    permissions.delete(id)
    if (message.result.decision !== 'accept') process.exit(10)
    session.timer = setTimeout(() => complete(session), 60)
    return
  }
  if (method === 'initialize') {
    // Allow overlapping executions and cancellation during the shared handshake.
    return setTimeout(() => respond(id, { userAgent: 'lifecycle-fixture' }), 40)
  }
  if (method === 'initialized') return
  if (method === 'config/read') return respond(id, { config: { cli_auth_credentials_store: 'file' } })
  if (method === 'account/read') return respond(id, { account: { type: 'apiKey' }, requiresOpenaiAuth: true })
  if (method === 'thread/start') {
    const sessionId = `session-${process.pid}-${++nextSession}`
    sessions.set(sessionId, { id: sessionId, cwd: params.cwd })
    return respond(id, { thread: { id: sessionId } })
  }
  if (method === 'thread/resume') {
    const sessionId = params.sessionId ?? params.threadId
    const session = sessions.get(sessionId)
    if (!session) process.exit(11)
    text(session, 'old history')
    return respond(id, { thread: { id: sessionId } })
  }
  if (method === 'turn/start') {
    const session = sessions.get(params.sessionId ?? params.threadId)
    session.requestId = id
    session.turnId = `turn-${++nextTurn}`
    session.prompt = (params.prompt ?? params.input)[0].text
    if (session.prompt === 'crash') return process.exit(3)
    respond(id, { turn: { id: session.turnId, status: 'inProgress', items: [], error: null } })
    if (['cancel-me', 'hang'].includes(session.prompt)) {
      text(session, 'Waiting\n')
      return
    }
    if (['child', 'detached-child'].includes(session.prompt)) {
      process.on('SIGTERM', () => {})
      // A tool can create its own process group and ignore termination.
      const child = spawn(process.execPath, ['-e', 'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000)'], { detached: session.prompt === 'detached-child' && process.platform !== 'win32', stdio: ['ignore', 'pipe', 'ignore'] })
      child.stdout.once('data', () => {
        record({ event: 'child', childPid: child.pid })
        complete(session)
      })
      return
    }
    const permissionId = `permission-${session.id}`
    permissions.set(permissionId, session)
    send({ id: permissionId, method: 'item/commandExecution/requestApproval', params: { threadId: session.id, turnId: session.turnId, itemId: 'tool' } })
    return
  }
  if (method === 'turn/interrupt') {
    const session = sessions.get(params.sessionId ?? params.threadId)
    if (session.prompt === 'hang') return
    respond(id, {})
    finish(session, true)
  }
})
