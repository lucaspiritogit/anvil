import type { AgentDefinition } from '@anvil/protocol/types'

const PROVIDER_WORDS = [
  'Anthropic', 'Claude', 'Opus', 'Sonnet', 'Haiku', 'Fable', 'OpenAI', 'ChatGPT', 'GPT', 'Codex', 'Google', 'Gemini', 'DeepMind', 'Antigravity',
  'OpenCode', 'Mistral', 'Llama', 'Meta', 'DeepSeek', 'Qwen', 'Grok', 'xAI', 'Nemotron', 'NVIDIA', 'Kimi', 'GLM'
]

function escape(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** Removes model, provider and agent names, and self-introductions, so jurors judge the proposal and not its author. */
export function anonymizeText(text: string, agents: Pick<AgentDefinition, 'id' | 'label'>[] = [], models: string[] = []): string {
  const names = [...new Set([...PROVIDER_WORDS, ...agents.flatMap((agent) => [agent.label, agent.id]), ...models.flatMap((model) => [model, model.split('/').at(-1) ?? model])])]
    .filter((name) => name.trim().length >= 2)
    .sort((a, b) => b.length - a.length)
  let result = text
    .replace(/^\s*(?:as|i am|i'm)\s+(?:an?\s+)?(?:ai|language model|assistant)[^\n.]*[.\n]/gim, '')
    .replace(/\b(?:as|i am|i'm)\s+(?:an?\s+)?(?:ai|large language model|language model)\b[^\n.,]*/gi, '')
  for (const name of names) {
    result = result.replace(new RegExp(`(?<![\\w-])${escape(name)}(?:[-\\s.]?[\\w.]*\\d[\\w.]*)?(?![\\w-])`, 'gi'), '[model]')
  }
  return result.replace(/\[model\](?:\s*\[model\])+/g, '[model]').trim()
}

/** A stable random order, so labels reveal nothing about who proposed first. */
export function shuffled<T>(items: T[], random: () => number = Math.random): T[] {
  const copy = [...items]
  for (let index = copy.length - 1; index > 0; index--) {
    const swap = Math.floor(random() * (index + 1))
    ;[copy[index], copy[swap]] = [copy[swap], copy[index]]
  }
  return copy
}

export function proposalLabel(index: number): string {
  return String.fromCharCode(65 + index)
}
