export const BOARD_CARD_STATUSES = ['backlog', 'todo', 'in-review', 'done', 'canceled'] as const
export const BOARD_CARD_PRIORITIES = ['none', 'urgent', 'high', 'medium', 'low'] as const

export type BoardCardStatus = typeof BOARD_CARD_STATUSES[number]
export type BoardCardPriority = typeof BOARD_CARD_PRIORITIES[number]

export interface BoardCard {
  id: string
  workspaceId: string
  projectId?: string
  title: string
  description: string
  status: BoardCardStatus
  priority: BoardCardPriority
  createdAt: number
}

export interface BoardCardChange {
  workspaceId: string
  id: string
  card?: BoardCard
}
