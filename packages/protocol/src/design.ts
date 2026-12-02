export type AppMode = 'code' | 'design'

export interface Design {
  id: string
  workspaceId: string
  projectId: string | null
  name: string
  createdAt: number
}

export interface DesignPage {
  id: string
  name: string
}

export interface DesignFrame {
  id: string
  name: string
  page: string
  file: string
  width: number
  height: number
  x: number
  y: number
  locked?: boolean
}

export interface DesignCanvas {
  pages: DesignPage[]
  frames: DesignFrame[]
}

export type DesignFramePhase = 'stream' | 'reveal' | 'final'

export interface DesignFrameContent {
  html: string
  revision: string
}

export interface DesignFrameHtml {
  designId: string
  frameId: string
  html: string
  revision?: string
  phase?: DesignFramePhase
  flash?: boolean
}

export interface DesignActivityTarget {
  frameId: string
  selector: string
  box: { x: number; y: number; width: number; height: number }
}

export interface DesignActivity {
  taskId: string
  agentLabel: string
  status: string | null
  streamingFrameId: string | null
  drafts: string[]
  targets: DesignActivityTarget[]
  ghost: { page: string; x: number; y: number; width: number; height: number } | null
}

export interface DesignActivityChanged {
  designId: string
  activity: DesignActivity | null
}

export interface DesignChanged {
  designId: string
  paths: string[]
}

export const DESIGN_TOKEN_TYPES = ['color', 'font', 'font-size', 'font-weight', 'line-height', 'letter-spacing', 'spacing', 'size', 'radius', 'shadow', 'duration', 'other'] as const
export type DesignTokenType = typeof DESIGN_TOKEN_TYPES[number]

export interface DesignToken {
  type: DesignTokenType
  value: string
  description?: string
}

export interface DesignTokens {
  tokens: Record<string, DesignToken>
  themes: Record<string, Record<string, string>>
}

export interface DesignComponentSummary {
  name: string
  description: string
  slots: string[]
}

export interface DesignLibrary {
  tokens: DesignTokens
  components: DesignComponentSummary[]
}

export interface DesignSelection {
  frameId: string
  frameName: string
  selector: string
  tag: string
  text: string
  html: string
  box: { x: number; y: number; width: number; height: number }
  source?: string
  component?: string
  inComponent?: boolean
  textOnly?: boolean
  offset?: boolean
}

export const DESIGN_STAMP_ATTRIBUTE = 'data-anvil-s'
export const DESIGN_EDIT_ATTRIBUTES = ['src', 'alt', 'href', 'placeholder', 'value', 'class'] as const
export type DesignEditAttribute = typeof DESIGN_EDIT_ATTRIBUTES[number]
export const DESIGN_MOVE_POSITIONS = ['before', 'after', 'inside'] as const
export type DesignMovePosition = typeof DESIGN_MOVE_POSITIONS[number]

export type DesignElementEdit =
  | { type: 'setText'; target: string; text: string; child?: number; slot?: string }
  | { type: 'setStyle'; target: string; styles: Record<string, string | null> }
  | { type: 'setAttribute'; target: string; name: DesignEditAttribute; value: string | null }
  | { type: 'move'; target: string; reference: string; position: DesignMovePosition }
  | { type: 'remove'; target: string }
  | { type: 'duplicate'; target: string }

export interface DesignHistoryState {
  undo: number
  redo: number
}

export interface DesignElementEditResult extends DesignFrameContent {
  targets: Array<string | null>
  history: DesignHistoryState
}

export interface DesignFrameEditResult {
  frame: DesignFrame
  history: DesignHistoryState
}

export interface DesignHistoryResult {
  applied: boolean
  history: DesignHistoryState
  message?: string
  frameId?: string
  removed?: boolean
  targets?: string[]
  html?: string
  revision?: string
}

export interface DesignFramePatch {
  name?: string
  x?: number
  y?: number
  width?: number
  height?: number
}

export interface DesignHandoffPlan {
  update: boolean
  added: string[]
  changed: string[]
  removed: string[]
  library: boolean
}

export const DESIGN_BUNDLE_FORMAT = 'anvil-design'
export const DESIGN_BUNDLE_VERSION = 1
export const DESIGN_BUNDLE_EXTENSION = '.anvil-design'
export const DESIGN_BUNDLE_MAX_BYTES = 200 * 1024 * 1024
export const DESIGN_BUNDLE_MAX_ENTRIES = 5_000

export interface DesignBundleManifest {
  format: typeof DESIGN_BUNDLE_FORMAT
  version: number
  name: string
  exportedAt: string
  anvilVersion: string
}

export interface DesignBundleExport {
  filename: string
  bytes: Uint8Array
}

export interface DesignPdfExport {
  filename: string
  pdf: string
  pages: number
}
