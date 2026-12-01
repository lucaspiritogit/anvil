export type AppMode = 'code' | 'design'

export interface Design {
  id: string
  workspaceId: string
  projectId: string | null
  name: string
  createdAt: number
}

export interface DesignFrame {
  file: string
  width: number
  height: number
  x: number
  y: number
}

export interface DesignCanvas {
  frames: DesignFrame[]
}

export interface DesignChanged {
  designId: string
  paths: string[]
}
