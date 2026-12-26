import { parseDocument } from 'yaml'
import type { FactoryEdit, FactoryFiles, FactoryModel, ModelStrategy } from '@anvil/protocol/factories'

function render(source: string, document: ReturnType<typeof parseDocument>) {
  const yaml = document.toString({ lineWidth: 0 })
  return source.includes('\r\n') ? yaml.replaceAll('\n', '\r\n') : yaml
}

export function setFactoryDescription(source: string, description: string) {
  const document = parseDocument(source)
  if (description.trim()) document.set('description', description)
  else document.delete('description')
  return render(source, document)
}

export function setStageModel(source: string, stage: string, selection?: FactoryModel) {
  const document = parseDocument(source)
  const path = ['blueprint', 'stages', stage, 'x-anvil-model']
  if (selection) document.setIn(path, selection)
  else document.deleteIn(path)
  return render(source, document)
}

export function setWorkerModel(source: string, selection?: FactoryModel) {
  const header = /^---\r?\n([\s\S]*?)^---(?:\r?\n|$)/m.exec(source)
  if (!header || header.index !== 0) throw Error('Missing worker frontmatter')
  const document = parseDocument(header[1])
  document.delete('model')
  if (document.get('harness') === null) document.delete('harness')
  if (selection) {
    const harness = selection.agentId === 'claude' ? 'claude-code' : selection.agentId
    document.setIn(['harness', 'type'], harness)
    document.setIn(['harness', 'model'], selection.model)
    document.deleteIn(['harness', 'reasoningLevel'])
  } else if (document.has('harness')) {
    for (const key of ['type', 'model', 'reasoningLevel']) document.deleteIn(['harness', key])
    const remaining = document.toJS({ maxAliasCount: 0 }).harness
    if (!Object.keys(remaining).length) document.delete('harness')
  }
  const newline = source.startsWith('---\r\n') ? '\r\n' : '\n'
  return '---' + newline + render(source, document) + '---' + newline + source.slice(header[0].length)
}

export function setModelStrategy(source: string, strategy: ModelStrategy) {
  const document = parseDocument(source)
  document.setIn(['blueprint', 'x-anvil-strategy'], strategy)
  return render(source, document)
}

export function setStageTier(source: string, stage: string, tier?: string) {
  const document = parseDocument(source)
  const path = ['blueprint', 'stages', stage, 'x-anvil-tier']
  if (tier) document.setIn(path, tier)
  else document.deleteIn(path)
  return render(source, document)
}

export function editFactory(files: FactoryFiles, changes: FactoryEdit[]): FactoryFiles {
  const next = { ...files }
  const source = (path: string): string => {
    if (!Object.hasOwn(next, path)) throw Error('Missing file · ' + path)
    return next[path]
  }
  for (const change of changes) {
    if (change.kind === 'worker-model') {
      const path = 'workers/' + change.worker + '/worker.md'
      next[path] = setWorkerModel(source(path), change.model)
      continue
    }
    const yaml = source('factory.yaml')
    if ('stage' in change && !parseDocument(yaml).hasIn(['blueprint', 'stages', change.stage])) throw Error('Unknown stage · ' + change.stage)
    next['factory.yaml'] = change.kind === 'description' ? setFactoryDescription(yaml, change.description)
      : change.kind === 'strategy' ? setModelStrategy(yaml, change.strategy)
        : change.kind === 'stage-model' ? setStageModel(yaml, change.stage, change.model)
          : setStageTier(yaml, change.stage, change.tier)
  }
  return next
}
