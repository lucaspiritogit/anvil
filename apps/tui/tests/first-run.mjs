import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { spawn } from 'node-pty'

const program = resolve(process.argv[2])
const files = mkdtempSync(join(realpathSync.native(tmpdir()), 'anvil-tui-first-'))
const demo = join(files, 'demo')
mkdirSync(demo)
execFileSync('git', ['init', '--quiet', demo])
const port = await new Promise((done) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => done(port))
  })
})
const env = { ...process.env, ANVIL_DATA_DIR: join(files, 'data'), ANVIL_SERVER_PORT: String(port), TERM: 'xterm-256color' }
delete env.ANVIL_SERVER_URL
const run = (command) => execFileSync(program, [command], { env, encoding: 'utf8', timeout: 60_000 })

let output = ''
let exited = false
const plain = () => output.replace(/\x1b\][^\x07\x1b]*(\x07|\x1b\\)/g, '').replace(/\x1b\[[0-9;?<>=]*[ -/]*[@-~]/g, '').replace(/\s/g, '')
const until = async (what, check, seconds = 20) => {
  const deadline = Date.now() + seconds * 1000
  while (!check()) {
    if (Date.now() > deadline) throw new Error(`Waited for: ${what}\n${plain().slice(-1500)}`)
    await new Promise((done) => setTimeout(done, 50))
  }
  console.log(`ok  ${what}`)
}
const shows = (text) => () => plain().includes(text.replace(/\s/g, ''))
const expect = (what, text, part) => {
  if (!text.includes(part)) throw new Error(`${what}: ${text}`)
  console.log(`ok  ${what}`)
}

const terminal = spawn(program, [], { cwd: demo, env, cols: 110, rows: 32 })
terminal.onData((data) => { output += data })
terminal.onExit(() => { exited = true })
try {
  await until('asks before the download', shows('Download and start it?'), 40)
  terminal.write('y\r')
  await until('installs and starts the server, then offers the folder', shows('Add this folder as a project?'), 180)
  await new Promise((done) => setTimeout(done, 1000))
  terminal.write('\r')
  await until('adds the project', shows('What should the agent do?'))
  if (process.platform === 'win32') {
    terminal.write('first line\rsecond line')
    await until('keeps pasted lines together', shows('second line'))
  }
  output = ''
  for (let presses = 0; presses < 5 && !exited; presses++) {
    terminal.write('\x03')
    await new Promise((done) => setTimeout(done, 700))
  }
  await until('quits', () => exited)
  expect('leaves the server running', run('status'), 'started by anvil-tui')
  expect('stops the server', run('stop'), 'The Anvil server stopped.')
  expect('reports it as stopped', run('status'), 'not running')
} finally {
  try { terminal.kill() } catch { /* already closed */ }
  try { run('stop') } catch { /* already stopped */ }
  rmSync(files, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 })
}
process.exit(0)
