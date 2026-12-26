import { chmod, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, test } from 'vitest'
import { SERVER_CONNECTION_SETTINGS_FILENAME, ServerConnectionSettings } from '../apps/desktop/src/main/server-connection-settings'
import { serverAddress } from '@anvil/protocol/server-address'

const directories: string[] = []

async function fixture(): Promise<{ directory: string; path: string; settings: ServerConnectionSettings }> {
  const directory = await mkdtemp(join(tmpdir(), 'anvil-server-connection-'))
  directories.push(directory)
  return {
    directory,
    path: join(directory, SERVER_CONNECTION_SETTINGS_FILENAME),
    settings: new ServerConnectionSettings(directory)
  }
}

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
})

describe('Anvil server address normalization', () => {
  test('canonicalizes HTTP and HTTPS origins', () => {
    expect(serverAddress('https://Anvil.Example:443/')).toBe('https://anvil.example')
    expect(serverAddress('http://192.168.1.20:4780/')).toBe('http://192.168.1.20:4780')
  })

  test.each([
    ['not a url', 'valid HTTP or HTTPS URL'],
    ['ftp://anvil.example', 'must use HTTP or HTTPS'],
    ['https://user:secret@anvil.example', 'cannot include credentials'],
    ['https://anvil.example/rpc', 'cannot include a path'],
    ['https://anvil.example/?workspace=one', 'cannot include a query string'],
    ['https://anvil.example/?', 'cannot include a query string'],
    ['https://anvil.example/#status', 'cannot include a fragment'],
    ['https://anvil.example/#', 'cannot include a fragment']
  ])('rejects %s', (value, message) => {
    expect(() => serverAddress(value)).toThrow(message)
  })
})

describe('desktop machine settings', () => {
  const saved = async (path: string): Promise<unknown> => JSON.parse(await readFile(path, 'utf8'))

  test('a saved remote target becomes an added machine and the app goes back to local', async () => {
    const { directory, path, settings } = await fixture()
    await writeFile(path, JSON.stringify({
      version: 1, target: { mode: 'remote', url: 'https://debian.example' }, remotes: ['https://other.example', 'https://debian.example']
    }))
    await settings.migrate({ ANVIL_SERVER_URL: 'https://ignored.example' })
    const migrated = { version: 1, target: { mode: 'local' }, remotes: ['https://debian.example', 'https://other.example'] }
    expect(await saved(path)).toEqual(migrated)
    await settings.migrate({})
    expect(await saved(path)).toEqual(migrated)
    await expect(settings.remotes()).resolves.toEqual(migrated.remotes)
    expect(await readdir(directory)).toEqual([SERVER_CONNECTION_SETTINGS_FILENAME])
  })

  test('a target saved before machines existed is kept', async () => {
    const { path, settings } = await fixture()
    await writeFile(path, JSON.stringify({ version: 1, target: { mode: 'remote', url: 'http://192.168.1.20:4780/' } }))
    await settings.migrate({})
    expect(await saved(path)).toEqual({ version: 1, target: { mode: 'local' }, remotes: ['http://192.168.1.20:4780'] })
  })

  test.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('the machine is still listed when the migration cannot be written', async () => {
    const { directory, path, settings } = await fixture()
    await writeFile(path, JSON.stringify({ version: 1, target: { mode: 'remote', url: 'https://debian.example' } }))
    await chmod(directory, 0o500)
    try {
      await expect(settings.migrate({})).rejects.toThrow()
      await expect(settings.remotes()).resolves.toEqual(['https://debian.example'])
    } finally {
      await chmod(directory, 0o700)
    }
    await settings.removeRemote('https://debian.example')
    expect(await saved(path)).toEqual({ version: 1, target: { mode: 'local' } })
  })

  test('ANVIL_SERVER_URL is added once, only when nothing was saved', async () => {
    const { path, settings } = await fixture()
    const environment = { ANVIL_SERVER_URL: 'https://bootstrap.example/' }
    await settings.migrate(environment)
    await expect(settings.remotes()).resolves.toEqual(['https://bootstrap.example'])
    await settings.removeRemote('https://bootstrap.example')
    await settings.migrate(environment)
    await expect(settings.remotes()).resolves.toEqual([])
    expect(await saved(path)).toEqual({ version: 1, target: { mode: 'local' } })
  })

  test('adds and removes machines and rejects an invalid address', async () => {
    const { settings } = await fixture()
    await expect(settings.remotes()).resolves.toEqual([])
    await settings.addRemote('https://Anvil.Example:443/')
    await settings.addRemote('https://anvil.example')
    await expect(settings.addRemote('http://192.168.1.20:4780/')).resolves.toEqual(['https://anvil.example', 'http://192.168.1.20:4780'])
    await expect(settings.addRemote('https://anvil.example/workspace')).rejects.toThrow('cannot include a path')
    await settings.removeRemote('https://anvil.example')
    await expect(settings.remotes()).resolves.toEqual(['http://192.168.1.20:4780'])
  })

  test('tolerates malformed data', async () => {
    const { path, settings } = await fixture()
    for (const contents of ['{', 'null', '{"target":null}', JSON.stringify({ version: 1, target: { mode: 'remote', url: 'file:///tmp/anvil' } })]) {
      await writeFile(path, contents)
      await settings.migrate({})
      await expect(settings.remotes()).resolves.toEqual([])
    }
  })
})
