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

export interface DesignFrameHtml {
  designId: string
  frameId: string
  html: string
}

export interface DesignChanged {
  designId: string
  paths: string[]
}
