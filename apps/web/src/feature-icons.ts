import type { CrewPatternChoice } from '@anvil/protocol/crews'
import type { IconName } from './icons'

export const CREW_PATTERN_ICON = {
  auto: 'wand-sparkles',
  single: 'user-round',
  'builder-verifier': 'clipboard-check',
  lanes: 'columns-3',
  'best-of-n': 'trophy',
  council: 'messages-square',
  'super-team': 'network'
} as const satisfies Record<CrewPatternChoice, IconName>

export const FEATURE_ICON = {
  newTask: 'square-pen',
  newSession: 'p-session',
  board: 'square-kanban',
  factories: 'factory',
  analytics: 'chart-no-axes-combined',
  shipQueue: 'upload',
  settings: 'settings',
  general: 'sliders-horizontal',
  providers: 'cpu',
  crews: 'users',
  sourceControl: 'git-pull-request',
  shortcuts: 'keyboard',
  connections: 'waypoints',
  display: 'palette',
  model: 'brain-circuit',
  thinking: 'gauge',
  generate: 'sparkles',
  project: 'folder',
  cloneRepository: 'folder-git-2',
  machine: 'pc-case',
  localCheckout: 'laptop',
  worktree: 'folder-tree',
  branch: 'git-branch',
  terminal: 'terminal',
  browser: 'globe',
  ports: 'plug',
  caffeine: 'coffee',
  sessionOverview: 'layers',
  sessionMemory: 'notebook-text',
  blueprint: 'layout-template',
  factoryWorkflow: 'workflow',
  factoryRoutes: 'split',
  humanGate: 'hand',
  worker: 'bot'
} as const satisfies Record<string, IconName>
