export type AppMode = 'code' | 'design'

export interface Design {
  id: string
  workspaceId: string
  projectId: string | null
  name: string
  createdAt: number
}

export interface DesignFrame {
  id: string
  name: string
  file: string
  width: number
  height: number
  x: number
  y: number
}

export interface DesignCanvas {
  frames: DesignFrame[]
}

export type DesignFramePhase = 'stream' | 'reveal' | 'final'

export interface DesignFrameHtml {
  designId: string
  frameId: string
  html: string
  phase?: DesignFramePhase
  flash?: boolean
}

export interface DesignActivity {
  taskId: string
  agentLabel: string
  status: string | null
  streamingFrameId: string | null
  ghost: { x: number; y: number; width: number; height: number } | null
}

export interface DesignActivityChanged {
  designId: string
  activity: DesignActivity | null
}

export interface DesignChanged {
  designId: string
  paths: string[]
}
