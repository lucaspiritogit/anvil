import { createServer } from 'vite'
import { recordings } from '../tests/e2e/fixture/replay.ts'

const scenario = process.argv[2] ?? 'approval'
if (scenario !== 'captured' && !Object.hasOwn(recordings, scenario)) {
  console.error('Choose one of ' + [...Object.keys(recordings), 'captured'].join(', '))
  process.exitCode = 1
} else {
  const path = '/tests/e2e/fixture/?replay=' + scenario
  const server = await createServer({
    configFile: 'tests/e2e/vite.config.mts',
    server: { host: '127.0.0.1', port: 4175, strictPort: false, open: process.env.BROWSER === 'none' ? false : path }
  })
  await server.listen()
  console.log('Replay ' + server.resolvedUrls.local[0].replace(/\/$/, '') + path)
}
