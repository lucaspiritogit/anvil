import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

export const root = join(import.meta.dirname, '..')
export const files = mkdtempSync(join(realpathSync(tmpdir()), 'anvil-tui-'))
const socket = `anvil-tui-e2e-${process.pid}`
const children = []
export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
export const tmux = (...args) => execFileSync('tmux', ['-L', socket, '-f', '/dev/null', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
export const freePort = () => new Promise((resolve) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
})

let current = ''
export const screen = () => tmux('capture-pane', '-t', 't', '-p')
export const key = (...keys) => tmux('send-keys', '-t', 't', ...keys)
export const type = (text) => tmux('send-keys', '-t', 't', '-l', '--', text)
export const launch = (command, size = [120, 40]) => {
  try { tmux('kill-session', '-t', 't') } catch { /* first run */ }
  tmux('new-session', '-d', '-s', 't', '-x', String(size[0]), '-y', String(size[1]), `trap : INT; stty -a > ${files}/before; ${command}; echo "EXIT=$?"; stty -a > ${files}/after; sleep 600`)
  tmux('set-option', '-g', 'set-clipboard', 'on')
}
export const until = async (what, check, ms = 6_000) => {
  const deadline = Date.now() + ms
  for (;;) {
    const text = screen()
    if (typeof check === 'string' ? text.includes(check) : await check(text)) return text
    if (Date.now() > deadline) throw new Error(`${current}: ${what}\n${text}`)
    await sleep(25)
  }
}
export const test = async (name, run) => {
  current = name
  await run()
  console.log(`ok  ${name}`)
}
export const restored = async (code) => {
  await until('exit', `EXIT=${code}`)
  await sleep(100)
  const flags = tmux('display-message', '-p', '-t', 't', '#{alternate_on} #{mouse_any_flag} #{cursor_flag}').trim()
  if (flags !== '0 0 1') throw new Error(`${current}: terminal flags ${flags}`)
  execFileSync('cmp', [`${files}/before`, `${files}/after`])
}
export const run = (command, args, env, ready) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] })
  children.push(child)
  child.stdout.on('data', (data) => { if (String(data).includes(ready)) resolve(child) })
  child.on('exit', () => reject(new Error(`${args[0]} stopped early`)))
})
export const finish = () => {
  for (const child of children) { child.removeAllListeners('exit'); child.kill() }
  try { tmux('kill-server') } catch { /* already gone */ }
  rmSync(files, { recursive: true, force: true })
}
