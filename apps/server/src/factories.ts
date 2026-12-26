import { createHash, randomUUID } from 'node:crypto'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { validateWorkspaceFolderName } from '@anvil/app-data'
import type { FactoryChanged, FactoryDocument, FactoryDraft, FactoryFiles, FactoryLibrary, FactoryProposal, FactoryVersion } from '@anvil/protocol/factories'
import { parseDocument } from 'yaml'
import { draftFactory } from './agents/factory-draft'
import type { AgentProcessManager } from './agents/process-manager'
import type { WorkspaceExecutionContext } from './agents/workspace-execution'
import { editFactory } from './factory-edits'
import { inspectFactory } from './factory-inspection'
import type { HandlerRegistry } from './handler-registry'

const limit = 4 * 1024 * 1024
const editable = /\.(?:ya?ml|md)$/i
const stat = (path: string) => lstatSync(path, { throwIfNoEntry: false })
const canonical = (path: string) => path.normalize('NFC').toLowerCase()

function checkPart(part: string): void {
  if (part.startsWith('.')) throw Error('Hidden paths and traversal are unsupported')
  try {
    validateWorkspaceFolderName(part)
  } catch {
    throw Error('Invalid factory folder or file name · ' + part)
  }
}

function directory(path: string, create = false): string {
  if (create && !stat(path)) mkdirSync(path, { mode: 0o700 })
  if (!stat(path)?.isDirectory()) throw Error('Expected a directory without symlinks · ' + path)
  return path
}

function readText(path: string, remaining: number): string {
  const info = lstatSync(path)
  if (!info.isFile() || info.nlink !== 1) throw Error('Expected a regular file without links · ' + path)
  if (info.size > remaining) throw Error('Factory exceeds the 4 MB limit')
  const bytes = readFileSync(path)
  const text = bytes.toString('utf8')
  if (!bytes.equals(Buffer.from(text))) throw Error('Expected UTF-8 text · ' + path)
  return text
}

function readTree(root: string): FactoryFiles {
  const files: FactoryFiles = {}
  let remaining = limit
  let count = 0
  function visit(prefix: string): void {
    const here = directory(join(root, prefix))
    for (const name of readdirSync(here).sort()) {
      const path = prefix + name
      const target = join(here, name)
      const info = lstatSync(target)
      if (info.isSymbolicLink()) throw Error('Symlinks are unsupported · ' + path)
      if (name.startsWith('.')) continue
      if (++count > 5000) throw Error('Too many files in this factory')
      checkPart(name)
      if (info.isDirectory()) visit(path + '/')
      else if (editable.test(name)) {
        files[path] = readText(target, remaining)
        remaining -= Buffer.byteLength(files[path])
      }
    }
  }
  visit('')
  return files
}

function writeFiles(root: string, files: FactoryFiles, beforeCommit?: () => void): void {
  const pending = new Map<string, string>()
  try {
    for (const [path, contents] of Object.entries(files)) {
      const parts = path.split('/')
      const name = parts.pop()!
      let folder = directory(root)
      for (const part of parts) folder = directory(join(folder, part), true)
      const temp = join(folder, '.' + randomUUID())
      pending.set(temp, join(folder, name))
      writeFileSync(temp, contents, { mode: 0o600, flag: 'wx', flush: true })
    }
    beforeCommit?.()
    for (const [temp, target] of pending) renameSync(temp, target)
  } finally {
    for (const temp of pending.keys()) rmSync(temp, { force: true })
  }
}

function install(root: string, id: string, files: FactoryFiles): void {
  checkPart(id)
  const staging = mkdtempSync(join(root, '.new-'))
  try {
    writeFiles(staging, files)
    readTree(staging)
    const target = join(root, id)
    if (stat(target)) throw Error('Folder already exists · ' + id)
    renameSync(staging, target)
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

function library(dataDirectory: string): string {
  const root = directory(join(directory(dataDirectory), 'factories'), true)
  const marker = join(root, '.installed')
  if (!stat(marker)) {
    for (const id of ['builder', 'factory']) {
      if (!stat(join(root, id))) install(root, id, readTree(join(__dirname, 'ofs', 'examples', id)))
    }
    writeFileSync(marker, '', { flag: 'wx', mode: 0o600 })
  }
  return root
}

function readVersion(root: string, id: string, expected?: string) {
  checkPart(id)
  const files = readTree(join(root, id))
  const revision = createHash('sha256').update(JSON.stringify(files)).digest('hex')
  if (expected && revision !== expected) throw Error('Files changed on disk. Copy your edits before reloading.')
  return { id, files, revision }
}

function get(root: string, id: string, expected?: string): FactoryDocument {
  const version = readVersion(root, id, expected)
  return { ...version, ...inspectFactory(version.files) }
}

function list(root: string, selection: string): FactoryLibrary {
  const active = stat(selection) ? readText(selection, 1024) : null
  const items: FactoryLibrary['items'] = []
  for (const id of readdirSync(root).sort()) {
    if (id.startsWith('.')) continue
    try {
      const folder = join(root, id)
      if (stat(folder)?.isSymbolicLink()) throw Error('Symlinks are unsupported · ' + id)
      if (!stat(folder)?.isDirectory() || !stat(join(folder, 'factory.yaml'))) continue
      const item = get(root, id)
      items.push({ id, name: item.name || id, description: item.description, stages: Object.keys(item.blueprint?.stages ?? {}).length, error: item.errors[0] })
    } catch (error) {
      items.push({ id, name: id, stages: 0, error: (error as Error).message })
    }
  }
  return { root, active, items }
}

function folderName(name: string): string {
  const id = name.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-|-$/g, '')
  if (!id) throw Error('Include a letter or number in the factory name')
  return id
}

function create(root: string, name: string, source?: FactoryVersion): FactoryDocument {
  const id = folderName(name)
  let files: FactoryFiles
  if (source) {
    const original = get(root, source.id, source.revision)
    if (original.errors.length) throw Error(original.errors[0])
    files = original.files
    const doc = parseDocument(files['factory.yaml'])
    doc.set('name', name)
    files['factory.yaml'] = String(doc)
  } else {
    files = {
      'factory.yaml': [
        'schemaVersion: "0.2.0"', 'name: ' + JSON.stringify(name), 'repositories: []',
        'workerDefaults:', '  harness: { type: codex, model: "" }', 'blueprint:',
        '  worker: lead', '  start: { to: work }', '  stages:', '    work:',
        '      worker: lead', '      prompt: Answer the request.', '      to: end', ''
      ].join('\n'),
      'workers/lead/worker.md': '---\nworkerRole: foreman\n---\nFollow the user request and report your findings.\n'
    }
  }
  install(root, id, files)
  return get(root, id)
}

function checkFiles(files: FactoryFiles): Set<string> {
  const paths = new Set<string>()
  let size = 0
  for (const [path, contents] of Object.entries(files)) {
    if (!editable.test(path)) throw Error('Expected YAML or Markdown')
    path.split('/').forEach(checkPart)
    const key = canonical(path)
    if (paths.has(key)) throw Error('Conflicting filenames · ' + path)
    paths.add(key)
    size += Buffer.byteLength(contents)
  }
  if (size > limit) throw Error('Factory exceeds the 4 MB limit')
  return paths
}

function inspect(files: FactoryFiles) {
  checkFiles(files)
  return inspectFactory(files)
}

function installFiles(root: string, files: FactoryFiles): FactoryDocument {
  const { name, errors } = inspect(files)
  if (errors.length || !name) throw Error(errors.join('\n') || 'Name this factory in factory.yaml')
  const id = folderName(name)
  install(root, id, files)
  return get(root, id)
}

function edit(root: string, { id, revision, edits }: FactoryDraft, save: boolean) {
  const item = readVersion(root, id, revision)
  const files = { ...item.files, ...edits }
  const paths = checkFiles(files)
  const folder = join(root, id)
  for (const path of Object.keys(edits)) {
    const parts = path.split('/')
    const file = parts.pop()!
    let prefix = ''
    for (const part of parts) {
      prefix += part
      const info = stat(join(folder, prefix))
      if (paths.has(canonical(prefix)) || (info && !info.isDirectory())) throw Error('Invalid directory · ' + prefix)
      prefix += '/'
    }
    if (!Object.hasOwn(item.files, path) && stat(join(folder, prefix, file))) throw Error('Path already in use · ' + path)
  }
  const result = inspectFactory(files)
  if (!save) return result
  if (result.errors.length) throw Error(result.errors.join('\n'))
  writeFiles(folder, edits, () => readVersion(root, id, revision))
  return get(root, id)
}

export interface FactoryGenerator {
  agentProcesses: Pick<AgentProcessManager, 'generateText'>
  workspace: (id: string) => WorkspaceExecutionContext
}

export interface FactoryLibraryEvents {
  workspaces: () => string[]
  changed: (change: FactoryChanged) => void
}

export function registerFactoryHandlers(ipc: HandlerRegistry, dataDirectory: string, workspaceDirectory: (id: string) => string, generator?: FactoryGenerator, events?: FactoryLibraryEvents): void {
  const root = () => library(dataDirectory)
  const selection = (workspaceId: string): string => {
    const folder = workspaceDirectory(workspaceId)
    directory(dirname(folder))
    return join(directory(folder), '.active-factory')
  }
  const changed = (document: FactoryDocument): FactoryDocument => {
    events?.changed({ id: document.id })
    return document
  }
  ipc.handle('factories:list', workspaceId => list(root(), selection(workspaceId)))
  ipc.handle('factories:get', ({ id }) => get(root(), id))
  ipc.handle('factories:create', ({ name, source }) => changed(create(root(), name.trim(), source)))
  ipc.handle('factories:select', ({ workspaceId, id, revision }) => {
    const item = get(root(), id, revision)
    if (item.errors.length) throw Error(item.errors[0])
    const path = selection(workspaceId)
    if (stat(path)) readText(path, 1024)
    writeFiles(dirname(path), { '.active-factory': id })
    events?.changed({ id, workspaceId })
  })
  ipc.handle('factories:preview', input => edit(root(), input, false))
  ipc.handle('factories:save', input => changed(edit(root(), input, true) as FactoryDocument))
  ipc.handle('factories:inspect', ({ files }) => inspect(files))
  ipc.handle('factories:install', ({ files }) => changed(installFiles(root(), files)))
  ipc.handle('factories:edit', ({ files, changes }): FactoryProposal => {
    checkFiles(files)
    const next = editFactory(files, changes)
    return { files: next, ...inspect(next) }
  })
  ipc.handle('factories:delete', ({ id, revision }) => {
    readVersion(root(), id, revision)
    const target = join(root(), '.deleted-' + randomUUID())
    renameSync(join(root(), id), target)
    for (const workspaceId of events?.workspaces() ?? []) {
      const path = selection(workspaceId)
      if (stat(path) && readText(path, 1024) === id) rmSync(path)
    }
    rmSync(target, { recursive: true, force: true })
    events?.changed({ id })
  })
  ipc.handle('factories:generate', async ({ workspaceId, ...input }): Promise<FactoryProposal> => {
    if (!generator) throw Error('Factory generation is unavailable')
    const taken = list(root(), selection(workspaceId)).items.flatMap(item => [item.id, item.name])
    if (input.files) checkFiles(input.files)
    const draft = await draftFactory(generator.agentProcesses, generator.workspace(workspaceId), input, taken, files => inspect(files).errors)
    return { ...draft, ...inspectFactory(draft.files) }
  })
}

export function sessionFactories(store: Pick<import('./store').Store, 'dataDirectory' | 'getWorkspaceDirectory'>, workspaceId: string, mode?: string): FactoryLibrary | undefined {
  if (mode && mode !== 'auto') return undefined
  try {
    return list(library(store.dataDirectory), join(store.getWorkspaceDirectory(workspaceId), '.active-factory'))
  } catch {
    return undefined
  }
}

export function resolveTaskFactory(store: Pick<import('./store').Store, 'dataDirectory' | 'getWorkspaceDirectory'>, workspaceId: string, id?: string): FactoryDocument | undefined {
  if (id === undefined) {
    const selection = join(store.getWorkspaceDirectory(workspaceId), '.active-factory')
    if (!stat(selection)) return undefined
    id = readText(selection, 1024)
  }
  const document = get(library(store.dataDirectory), id)
  if (document.errors.length) throw Error(document.errors[0])
  return document
}
