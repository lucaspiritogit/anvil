import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import ts from 'typescript'
import { expect, test } from 'vitest'
import type { IpcChannel } from '@anvil/protocol/ipc-requests'
import { validateIpcRequest } from '../apps/server/src/handlers/validation'

const samples = <T>(name: string): T[] =>
  JSON.parse(readFileSync(resolve('apps/android/app/src/test/resources/contract', `${name}.json`), 'utf8')) as T[]

const requests = samples<{ name: string; channel: IpcChannel; input?: unknown }>('requests')
const responses = samples<{ name: string; channel: string; value: unknown }>('responses')
const events = samples<{ channel: string; payload: unknown }>('events')

const RESPONSE_TYPES: Record<string, string> = {
  'workspaces:snapshot': `Omit<Result<AnvilApi['workspaces']['snapshot']>, 'settings'>`,
  'tasks:events-page': `Result<AnvilApi['tasks']['eventsPage']>`,
  'agents:list': `Result<AnvilApi['agents']['list']>`,
  'agents:models': `Result<AnvilApi['agents']['models']>`,
  'projects:git-status': `Result<AnvilApi['projects']['gitStatus']>`,
  'projects:branches': `Result<AnvilApi['projects']['branches']>`,
  'tasks:start': `Result<AnvilApi['tasks']['start']>`,
  'tasks:diff': `Result<AnvilApi['tasks']['diff']>`
}

const EVENT_TYPES: Record<string, string> = {
  'task:updated': `Payload<AnvilApi['tasks']['onUpdated']>`,
  'task:event': `Payload<AnvilApi['tasks']['onEvent']>`,
  'task:rewound': `Payload<AnvilApi['tasks']['onRewound']>`,
  'task:deleted': `Payload<AnvilApi['tasks']['onDeleted']>`,
  'workspaces:changed': `Payload<AnvilApi['workspaces']['onChanged']>`,
  'workspaces:preferences:changed': `Payload<AnvilApi['workspaces']['onPreferencesChanged']>`
}

function typeErrors(checks: { type: string; value: unknown }[]): string[] {
  const file = resolve('tests/android-contract.generated.ts')
  const source = [
    `import type { AnvilApi } from '@anvil/client-api'`,
    `import type { IpcRequests } from '@anvil/protocol/ipc-requests'`,
    `type Result<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>`,
    `type Payload<F extends (handler: never) => unknown> = Parameters<F>[0] extends (payload: infer P) => void ? P : never`,
    `export type Used = [AnvilApi, IpcRequests, Result<() => void>, Payload<(handler: () => void) => void>]`,
    ...checks.map(({ type, value }, index) => `export const sample${index}: ${type} = ${JSON.stringify(value)}`)
  ].join('\n')
  const config = ts.getParsedCommandLineOfConfigFile(resolve('tsconfig.test.json'), {}, {
    ...ts.sys, onUnRecoverableConfigFileDiagnostic: (diagnostic) => { throw new Error(String(diagnostic.messageText)) }
  })!
  const host = ts.createCompilerHost(config.options)
  const { fileExists, readFile, getSourceFile } = host
  host.fileExists = (path) => path === file || fileExists(path)
  host.readFile = (path) => path === file ? source : readFile(path)
  host.getSourceFile = (path, target, ...rest) =>
    path === file ? ts.createSourceFile(path, source, target) : getSourceFile(path, target, ...rest)
  const program = ts.createProgram([file], config.options, host)
  const generated = program.getSourceFile(file)!
  return [...program.getSyntacticDiagnostics(generated), ...program.getSemanticDiagnostics(generated)]
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
}

test('the server accepts every request the Android app sends', () => {
  for (const { name, channel, input } of requests) {
    expect(() => validateIpcRequest(channel, [input]), name).not.toThrow()
    if (input !== undefined) expect(validateIpcRequest(channel, [input]), name).toEqual(input)
  }
})

test('the Android app always says whether to push', () => {
  const ships = requests.filter(({ channel }) => channel === 'tasks:ship')
  expect(ships.map(({ input }) => (input as { push?: boolean }).push)).toEqual([true, false])
})

test('the Android samples match the shared TypeScript types', () => {
  expect(responses.map(({ channel }) => channel).filter((channel) => !RESPONSE_TYPES[channel])).toEqual([])
  expect(events.map(({ channel }) => channel).filter((channel) => !EVENT_TYPES[channel])).toEqual([])
  const broken = { type: EVENT_TYPES['task:deleted'], value: 1 }
  expect(typeErrors([
    ...requests.map(({ channel, input }) => ({ type: `IpcRequests['${channel}']`, value: input })),
    ...responses.map(({ channel, value }) => ({ type: RESPONSE_TYPES[channel], value })),
    ...events.map(({ channel, payload }) => ({ type: EVENT_TYPES[channel], value: payload })),
    broken
  ])).toEqual([`Type 'number' is not assignable to type 'string'.`])
})
