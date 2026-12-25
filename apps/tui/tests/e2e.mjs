import { execFileSync, spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const root = join(import.meta.dirname, '..')
const binary = join(root, 'target/release/anvil-tui')
const socket = `anvil-tui-e2e-${process.pid}`
const children = []
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const tmux = (...args) => execFileSync('tmux', ['-L', socket, '-f', '/dev/null', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] })
const freePort = () => new Promise((resolve) => {
  const server = createServer().listen(0, '127.0.0.1', () => {
    const { port } = server.address()
    server.close(() => resolve(port))
  })
})

let current = ''
const screen = () => tmux('capture-pane', '-t', 't', '-p')
const key = (...keys) => tmux('send-keys', '-t', 't', ...keys)
const type = (text) => tmux('send-keys', '-t', 't', '-l', '--', text)
const mouse = (code, x, y, end = 'M') => type(`\x1b[<${code};${x};${y}${end}`)
const start = async (server, { env = 'COLORTERM=truecolor', size = [120, 40] } = {}) => {
  try { tmux('kill-session', '-t', 't') } catch { /* first run */ }
  tmux('new-session', '-d', '-s', 't', '-x', String(size[0]), '-y', String(size[1]),
    `stty -a > ${files}/before; env -u NO_COLOR ${env} ${binary} --server ${server} --theme dark; echo "EXIT=$?"; stty -a > ${files}/after; sleep 600`)
  tmux('set-option', '-g', 'set-clipboard', 'on')
}
const until = async (what, check, ms = 6_000) => {
  const deadline = Date.now() + ms
  for (;;) {
    const text = screen()
    if (typeof check === 'string' ? text.includes(check) : await check(text)) return text
    if (Date.now() > deadline) throw new Error(`${current}: ${what}\n${text}`)
    await sleep(25)
  }
}
const test = async (name, run) => {
  current = name
  await run()
  console.log(`ok  ${name}`)
}
const open = async (title) => {
  key('C-p')
  await until('palette', 'Commands')
  type(`open ${title}`)
  await until('match', (text) => text.toLowerCase().includes(`open ${title.toLowerCase()}`))
  await sleep(50)
  key('Enter')
  await until('open', (text) => !text.includes('Commands   '))
}
const restored = async (code) => {
  await until('exit', `EXIT=${code}`)
  await sleep(100)
  const flags = tmux('display-message', '-p', '-t', 't', '#{alternate_on} #{mouse_any_flag} #{cursor_flag}').trim()
  if (flags !== '0 0 1') throw new Error(`${current}: terminal flags ${flags}`)
  execFileSync('cmp', [`${files}/before`, `${files}/after`])
}
const run = (command, args, env, ready) => new Promise((resolve, reject) => {
  const child = spawn(command, args, { env: { ...process.env, ...env }, stdio: ['ignore', 'pipe', 'inherit'] })
  children.push(child)
  child.stdout.on('data', (data) => { if (String(data).includes(ready)) resolve(child) })
  child.on('exit', () => reject(new Error(`${args[0]} stopped early`)))
})

const files = mkdtempSync(join(tmpdir(), 'anvil-tui-'))
try {
  const port = await freePort()
  const url = `http://127.0.0.1:${port}`
  await run(process.execPath, [join(root, 'tests/fake-server.mjs'), String(port)], {}, 'listening')
  const control = (action, extra) => fetch(`${url}/control`, { method: 'POST', body: JSON.stringify({ action, ...extra }) }).then((response) => response.json())
  const called = async (channel, check = () => true) => until(`call ${channel}`, async () => (await control('calls')).some((call) => call.channel === channel && check(call.input)))

  await test('lists and filters tasks', async () => {
    await start(url)
    const text = await until('list', 'Done  2')
    for (const part of ['Needs you  4', 'Running  2', 'Archived  1', '✗ Retry provider', '? Plan the settings', '◆ Review sidebar', '✓ Polish task']) if (!text.includes(part)) throw new Error(`missing ${part}\n${text}`)
    type('/sidebar')
    await until('filter', (now) => now.includes('Review sidebar') && !now.includes('Polish task'))
    key('Escape')
    await until('unfiltered', 'Polish task')
  })
  await test('opens a task and keeps escape sequences out', async () => {
    await open('Review sidebar')
    await until('output', 'The Android list still uses the old order.')
    key('Tab')
    key('E')
    key('g')
    await until('full output', 'PASS 214 tests')
    await until('cleaned', 'done')
    key('C')
    await until('collapsed', (text) => !text.includes('PASS 214'))
  })
  await test('streams a reply to a follow-up', async () => {
    key('Tab')
    type('Also fix the Android list')
    key('Enter')
    await until('running', 'Running')
    await until('streamed', '• then the renderer')
    await called('tasks:steer', (input) => input.message === 'Also fix the Android list')
  })
  await test('steers and queues while a turn runs', async () => {
    await open('Reconnect the event')
    await until('running step', 'npm test -- net/ --reporter=dot')
    type('one')
    key('C-j')
    type('two')
    key('Enter')
    await until('steered', '┃ two')
    await called('tasks:steer', (input) => input.message === 'one\ntwo' && input.mode !== 'queue')
    await until('sent', 'Message this task')
    type('later')
    key('M-Enter')
    await called('tasks:steer', (input) => input.message === 'later' && input.mode === 'queue')
    await until('queue', 'later')
  })
  await test('keeps the text when a message is refused', async () => {
    key('C-u')
    type('reject this')
    key('Enter')
    await until('error', 'The agent refused this message.')
    await until('draft', 'reject this')
    key('C-c')
  })
  await test('stops only after a second press', async () => {
    key('C-x')
    await sleep(300)
    if ((await control('calls')).some((call) => call.channel === 'tasks:cancel')) throw new Error('stopped after one press')
    key('C-x')
    await called('tasks:cancel', (input) => input === 'run')
    await until('stopped', (text) => !text.includes('◌ Running') && /Stopped|Cancelled/.test(text))
  })
  await test('answers a question and an approval', async () => {
    await open('Pick a chart')
    await until('question', 'Answer the question')
    type('Yes')
    key('Enter')
    await called('tasks:steer', (input) => input.taskId === 'question' && input.message === 'Yes')
    await open('Plan the settings')
    await until('gate', '1 Approve')
    key('1')
    await called('tasks:steer', (input) => input.taskId === 'gate' && input.gateDecision === 'approve')
    await until('answered', (text) => !text.includes('1 Approve'))
  })
  await test('creates a task', async () => {
    key('C-n')
    await until('form', 'What should the agent do?')
    await until('models', 'GPT-5.5')
    type('Write a changelog')
    key('Enter')
    await called('tasks:start', (input) => input.prompt === 'Write a changelog' && input.agentId === 'codex' && input.projectId === 'p1')
    await until('opened', 'I will look at the code first.')
  })
  await test('shows changes and asks before shipping', async () => {
    await start(url)
    await until('list', 'Done')
    await control('update', { id: 'review', change: { status: 'succeeded', deliveryStatus: 'reviewable' } })
    await open('Review sidebar')
    await until('ready', 'Ready for review')
    key('Tab')
    key('2')
    await until('diff', 'groupByNeed(tasks)')
    key('S')
    await until('dialog', 'Ship and push')
    key('Enter')
    await until('cancelled', (text) => !text.includes('Ship and push'))
    if ((await control('calls')).some((call) => call.channel === 'tasks:ship')) throw new Error('shipped without confirming')
    key('S')
    await until('dialog', '▸Cancel')
    key('Right')
    await until('focus', '▸Ship and push')
    key('Enter')
    await called('tasks:ship', (input) => input.taskId === 'review' && input.push === true)
  })
  await test('folds, expands, scrolls and holds its place while output arrives', async () => {
    await open('Port the whole')
    await until('tail', 'suite-2678')
    type('long')
    key('Enter')
    await until('streaming', 'explains what changed')
    for (let step = 0; step < 20; step++) mouse(64, 70, 20)
    await until('scrolled', '↓ Latest')
    await sleep(200)
    const before = screen().split('\n').slice(5, 30).map((line) => line.slice(36)).join('\n')
    await sleep(1_500)
    const after = screen().split('\n').slice(5, 30).map((line) => line.slice(36)).join('\n')
    if (before !== after) throw new Error(`moved\n${before}\n---\n${after}`)
    key('Tab')
    key('G')
    await until('latest', 'explains what changed')
  })
  await test('clicks a step and copies a selection', async () => {
    await open('emoji')
    const text = await until('step', '$ Shell')
    const y = text.split('\n').findIndex((line) => line.includes('$ Shell')) + 1
    mouse(0, 60, y)
    mouse(0, 60, y, 'm')
    await until('expanded', '한국어')
    const lines = screen().split('\n')
    const place = lines.findIndex((line) => line.includes('This line mixes both')) + 1
    mouse(0, 40, place)
    mouse(32, 60, place)
    mouse(0, 60, place, 'm')
    await until('copied', 'to the clipboard')
    const buffer = tmux('show-buffer')
    if (!buffer.trim() || buffer.includes('┃')) throw new Error(`copied ${JSON.stringify(buffer)}`)
  })
  await test('resizes', async () => {
    for (const [width, height] of [[200, 50], [80, 24], [30, 8], [5, 3], [120, 40]]) {
      tmux('resize-window', '-t', 't', '-x', String(width), '-y', String(height))
      await sleep(80)
    }
    await until('drawn', 'Needs you')
  })
  await test('reconnects and catches up', async () => {
    await control('drop', { ms: 2_500 })
    await until('offline', 'Not connected')
    await control('update', { id: 'done', change: { title: 'Changed while offline' } })
    await until('online again', 'Changed while', 12_000)
  })
  await test('quits and restores the terminal', async () => {
    key('C-c')
    await sleep(100)
    if (!screen().includes('EXIT=')) key('C-c')
    await restored(0)
  })
  for (const signal of ['TERM', 'INT', 'HUP']) {
    await test(`restores the terminal on SIG${signal}`, async () => {
      await start(url)
      await until('list', 'Needs you')
      const pid = tmux('display-message', '-p', '-t', 't', '#{pane_pid}').trim()
      const child = execFileSync('pgrep', ['-P', pid, 'anvil-tui'], { encoding: 'utf8' }).trim()
      process.kill(Number(child), `SIG${signal}`)
      await restored(0)
    })
  }
  await test('works without colour and with 256 colours', async () => {
    await start(url, { env: 'NO_COLOR=1' })
    await until('list', 'Needs you')
    if (/\x1b\[[\d;]*[34]8[;:]/.test(tmux('capture-pane', '-t', 't', '-p', '-e'))) throw new Error('drew colour')
    await start(url, { env: '-u COLORTERM TERM=xterm-256color TERM_PROGRAM=' })
    await until('list', 'Needs you')
    const colours = tmux('capture-pane', '-t', 't', '-p', '-e')
    if (/8;2;/.test(colours) || !/8;5;/.test(colours)) throw new Error('expected 256 colours')
  })
  await test('says how to start a missing server', async () => {
    await start(`http://127.0.0.1:${await freePort()}`)
    await until('help', 'npm run serve')
    key('C-c')
    await restored(0)
  })
  await test('works with the real server', async () => {
    const real = await freePort()
    await run(process.execPath, [join(root, '../../out/server/index.js'), '--headless'], { ANVIL_DATA_DIR: join(files, 'data'), ANVIL_SERVER_PORT: String(real), ELECTRON_RUN_AS_NODE: '', HOME: files, PATH: '/usr/bin:/bin' }, 'listening')
    await start(`http://127.0.0.1:${real}`)
    await until('connected', `● 127.0.0.1:${real}`)
    key('C-n')
    await until('no project', 'Add a project')
    const project = join(files, 'sample')
    execFileSync('git', ['init', '-q', '-b', 'main', project])
    execFileSync('git', ['-C', project, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init'])
    const added = await fetch(`http://127.0.0.1:${real}/rpc`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ channel: 'projects:add', input: { path: project } }) })
    if (!added.ok) throw new Error(await added.text())
    await sleep(500)
    key('C-n')
    await until('form', 'What should the agent do?')
    key('Escape')
    key('C-c')
    await restored(0)
  })
} finally {
  for (const child of children) { child.removeAllListeners('exit'); child.kill() }
  try { tmux('kill-server') } catch { /* already gone */ }
  rmSync(files, { recursive: true, force: true })
}
