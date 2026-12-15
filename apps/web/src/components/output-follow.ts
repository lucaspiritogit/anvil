export const FOLLOW_THRESHOLD = 40

export interface FollowState {
  following: boolean
  baseline: number
  newLines: number
}

export interface ScrollMetrics {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
}

export const initialFollow = (total = 0): FollowState => ({ following: true, baseline: total, newLines: 0 })

export function distanceFromBottom(metrics: ScrollMetrics): number {
  return Math.max(0, metrics.scrollHeight - metrics.scrollTop - metrics.clientHeight)
}

export function atBottom(metrics: ScrollMetrics, threshold = FOLLOW_THRESHOLD): boolean {
  return distanceFromBottom(metrics) < threshold
}

export function followScrolled(state: FollowState, metrics: ScrollMetrics, total: number, threshold = FOLLOW_THRESHOLD): FollowState {
  if (atBottom(metrics, threshold)) return state.following && state.newLines === 0 ? state : resumeFollow(total)
  if (!state.following) return state
  return { following: false, baseline: total, newLines: 0 }
}

export function followReceived(state: FollowState, total: number): FollowState {
  if (state.following) return state.baseline === total && state.newLines === 0 ? state : { ...state, baseline: total, newLines: 0 }
  const newLines = Math.max(0, total - state.baseline)
  return newLines === state.newLines ? state : { ...state, newLines }
}

export function pauseFollow(state: FollowState, total: number): FollowState {
  return state.following ? { following: false, baseline: total, newLines: 0 } : state
}

export function resumeFollow(total: number): FollowState {
  return initialFollow(total)
}

export function jumpLabel(newLines: number, live: boolean): string {
  const target = live ? 'Jump to live' : 'Jump to latest'
  return newLines > 0 ? `${target} · ${newLines} new line${newLines === 1 ? '' : 's'}` : target
}

export function progressLabel(steps: number, partial: boolean, plan?: { done: number; total: number } | null): string {
  return [
    `Step ${Math.max(1, steps)}${partial ? '+' : ''}`,
    plan && plan.total > 0 && `Plan ${plan.done}/${plan.total}`
  ].filter(Boolean).join(' · ')
}
